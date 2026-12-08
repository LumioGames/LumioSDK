import { embeddedHints, } from '../contract.js';
import { fail, mapError, ok } from '../result.js';
export const miniErrors = {
    '1004': 'ad.no_fill',
    '21101': 'user.guest',
    '10601': 'user.guest',
    '1005': 'platform.not_granted',
    '1006': 'platform.not_granted',
    '1007': 'platform.not_granted',
    '1008': 'platform.not_granted',
};
/** Access vendor methods with their receiver. Register cleanup for every callback subscription. */
export class MiniRuntime {
    ns;
    ctx;
    options;
    launch;
    cold;
    identity = { signedIn: false, playerId: null };
    constructor(ns, ctx, options) {
        this.ns = ns;
        this.ctx = ctx;
        this.options = options;
        this.cold = this.launch = this.has('getLaunchOptionsSync') ? this.invoke('getLaunchOptionsSync') : {};
        const locale = () => {
            const base = this.has('getAppBaseInfo')
                ? this.invoke('getAppBaseInfo')
                : undefined;
            ctx.setLocale(base?.language ||
                base?.host?.language ||
                (this.has('getSystemInfoSync')
                    ? this.invoke('getSystemInfoSync').language
                    : undefined));
        };
        locale();
        if (this.has('onShow')) {
            const show = (info) => {
                if (!ctx.signal.aborted) {
                    this.launch = info;
                    locale();
                }
            };
            this.invoke('onShow', show);
            ctx.onCleanup(() => {
                if (this.has('offShow'))
                    this.invoke('offShow', show);
            });
        }
    }
    has(name) {
        return typeof Reflect.get(this.ns, name) === 'function';
    }
    invoke(name, ...args) {
        const method = Reflect.get(this.ns, name);
        if (typeof method !== 'function')
            throw new Error('platform.not_wired');
        return method.apply(this.ns, args);
    }
    call(name, args = {}) {
        if (!this.has(name))
            return Promise.resolve(fail('platform.not_wired', name));
        return this.wait((done, reject) => this.invoke(name, { ...args, success: (value) => done(ok(value)), fail: reject }));
    }
    wait(start) {
        const signal = this.ctx.signal;
        if (signal.aborted)
            return Promise.resolve(fail('session.disposed'));
        return new Promise((resolve) => {
            const abort = () => done(fail('session.disposed'));
            const done = (r) => {
                signal.removeEventListener('abort', abort);
                resolve(r);
            };
            const reject = (e) => done(mapError(e, miniErrors));
            signal.addEventListener('abort', abort, { once: true });
            try {
                start(done, reject);
            }
            catch (e) {
                reject(e);
            }
        });
    }
    async login() {
        if (!this.has('login'))
            return;
        const r = await this.call('login', { force: false });
        if (r.ok) {
            this.setIdentity((await this.options.resolveLogin?.(r.value)) ?? {
                signedIn: r.value.isLogin !== false && (!!r.value.code || r.value.isLogin === true),
                playerId: null,
            });
        }
    }
    setIdentity(identity) {
        this.identity = identity;
        this.ctx.setSession(identity);
    }
}
export function nativeButton(rt, method, extra = {}) {
    return rt.wait((done) => {
        const button = rt.invoke(method, {
            type: 'text',
            text: rt.options.button?.text ?? 'Continue',
            style: rt.options.button?.style ?? { left: 20, top: 40, width: 160, height: 44 },
            ...extra,
        });
        const cleanup = () => button.destroy();
        rt.ctx.signal.addEventListener('abort', cleanup, { once: true });
        button.onTap((info) => {
            rt.ctx.signal.removeEventListener('abort', cleanup);
            cleanup();
            done(ok(info));
        });
        button.show?.();
    });
}
export function profileHandler(rt, button) {
    const method = button ? 'createUserInfoButton' : 'getUserInfo';
    if (!rt.has(method))
        return {};
    return {
        async profile() {
            const opts = { withCredentials: false };
            const r = button ? await nativeButton(rt, method, opts) : await rt.call(method, opts);
            if (!r.ok)
                return r;
            if (!r.value?.userInfo?.nickName)
                return fail('platform.not_granted', r.value?.errMsg);
            const profile = {
                nickname: r.value.userInfo.nickName,
                avatarUrl: r.value.userInfo.avatarUrl || null,
            };
            rt.setIdentity({ ...rt.identity, profile });
            return ok(profile);
        },
    };
}
export function miniDriver(id, namespace, options, bind, hints = {}) {
    return {
        id,
        uiHints: { ...embeddedHints, ...hints, ...options.uiHints },
        async connect(ctx) {
            const ns = options.namespace ?? Reflect.get(globalThis, namespace);
            if (!ns)
                throw new Error('platform.not_wired');
            const rt = new MiniRuntime(ns, ctx, options);
            await rt.login();
            if (ctx.signal.aborted)
                throw new Error('platform.bridge_disposed');
            const { handlers, community = {} } = bind(rt);
            if (rt.has('setClipboardData'))
                community.copyUrl = (l) => completed(rt.call('setClipboardData', { data: l.url }));
            if (rt.has('previewImage'))
                community.showQr = (l) => l.qrImage
                    ? completed(rt.call('previewImage', { urls: [l.qrImage] }))
                    : fail('input.invalid', 'Missing QR image');
            handlers['share.invite'] ??= () => ok(rt.cold.query?.inv || null);
            if (options.analyticsEndpoint && rt.has('request'))
                handlers['analytics.track'] = async (event) => {
                    const r = await rt.call('request', {
                        url: options.analyticsEndpoint,
                        method: 'POST',
                        data: event,
                    });
                    if (!r.ok)
                        return r;
                    return r.value.statusCode >= 200 && r.value.statusCode < 300
                        ? ok('delivered')
                        : mapError({ status: r.value.statusCode });
                };
            return {
                handlers,
                community,
                describe: (f) => f === 'profile' && handlers.profile && !rt.identity.profile ? { state: 'need_consent' } : undefined,
            };
        },
    };
}
export async function completed(pending) {
    const r = await pending;
    return r.ok ? ok(undefined) : r;
}
