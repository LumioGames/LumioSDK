import { embeddedHints, } from '../contract.js';
import { localHandlers, memoryStorage } from '../internal/local.js';
import { emptyViewport } from '../internal/runtime-state.js';
import { createRegionalAnalytics } from '../analytics.js';
import { inviteQuery, album, inviteFromLaunch } from './share.js';
import { fail, mapError, ok } from '../result.js';
export const miniErrors = {
    '1004': 'ad.no_fill',
    '21112': 'platform.not_wired',
    '21500': 'platform.not_granted',
    '21105': 'platform.error',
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
    metrics = emptyViewport;
    beforeLogin;
    loginSuccess;
    #loggingIn;
    constructor(ns, ctx, options) {
        this.ns = ns;
        this.ctx = ctx;
        this.options = options;
        this.cold = this.launch = this.read('getLaunchOptionsSync') ?? {};
        const locale = () => {
            const base = this.read('getAppBaseInfo');
            ctx.setLocale(base?.language || base?.host?.language || this.read('getSystemInfoSync')?.language);
        };
        locale();
        this.updateViewport();
        this.on('Show', (info = {}) => {
            this.launch = info;
            locale();
            this.updateViewport();
            ctx.setVisibility(true);
            ctx.setFocus(true);
            ctx.changed();
        });
        this.on('Hide', () => {
            ctx.setVisibility(false);
            ctx.setFocus(false);
        });
        this.on('WindowResize', (event) => this.updateViewport(event?.size ?? event));
        this.on('DeviceOrientationChange', () => this.updateViewport());
        this.on('AudioInterruptionBegin', () => ctx.audioInterruption('begin'));
        this.on('AudioInterruptionEnd', () => ctx.audioInterruption('end'));
        this.on('LanguageChange', (event) => event?.language ? ctx.setLocale(event.language) : locale());
        if (this.has('showShareMenu'))
            void this.call('showShareMenu', { withShareTicket: true });
        this.on('ShareAppMessage', () => {
            const { title, text, inviteCode, imageUrl } = options.passiveShare?.() ?? {};
            return { title: title ?? text, imageUrl, query: inviteQuery(inviteCode, options.inviteParam) };
        });
    }
    read(name) {
        try {
            return this.has(name) ? this.invoke(name) : undefined;
        }
        catch {
            return undefined;
        }
    }
    updateViewport(resize) {
        const windowInfo = this.read('getWindowInfo');
        const info = windowInfo?.windowWidth ? windowInfo : this.read('getSystemInfoSync');
        const width = resize?.windowWidth ?? info?.windowWidth, height = resize?.windowHeight ?? info?.windowHeight;
        if (!width || !height)
            return;
        const safe = info?.safeArea;
        const capsule = this.read('getMenuButtonBoundingClientRect');
        this.metrics = {
            width,
            height,
            dpr: info?.pixelRatio || 1,
            insets: {
                top: Math.max(safe?.top || 0, capsule?.bottom || 0),
                bottom: safe ? height - safe.bottom : 0,
                left: safe?.left || 0,
                right: safe ? width - safe.right : 0,
            },
        };
        this.ctx.setViewport(this.metrics);
    }
    on(event, callback) {
        if (!this.has('on' + event))
            return () => { };
        let active = true;
        const listener = (...args) => (active && !this.ctx.signal.aborted ? callback(...args) : undefined);
        const off = () => {
            if (!active)
                return;
            active = false;
            this.ctx.signal.removeEventListener('abort', off);
            if (this.has('off' + event))
                this.invoke('off' + event, listener);
        };
        this.invoke('on' + event, listener);
        this.ctx.onCleanup(off);
        return off;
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
    login() {
        if (this.identity.signedIn)
            return Promise.resolve(ok(undefined));
        return (this.#loggingIn ??= this.#login()
            .catch(mapError)
            .finally(() => {
            this.#loggingIn = undefined;
        }));
    }
    async #login() {
        if (!this.has('login'))
            return fail('platform.not_wired', 'Missing login');
        if (this.beforeLogin) {
            const ready = await this.beforeLogin();
            if (!ready.ok)
                return ready;
        }
        const r = await this.call('login', { force: false });
        if (!r.ok)
            return r;
        const signedIn = this.loginSuccess?.(r.value) ?? (r.value.isLogin !== false && (!!r.value.code || r.value.isLogin === true));
        const identity = (await this.options.resolveLogin?.(r.value)) ?? { signedIn, playerId: null };
        if (this.ctx.signal.aborted)
            return fail('session.disposed');
        this.setIdentity(identity);
        return identity.signedIn ? ok(undefined) : fail('user.guest');
    }
    setIdentity(identity) {
        this.identity = identity;
        this.ctx.setSession(identity);
    }
}
const activeButton = new WeakMap();
export function nativeButton(rt, method, extra = {}) {
    activeButton.get(rt)?.();
    return rt.wait((done) => {
        const custom = rt.options.button?.style;
        const width = Number(custom?.width ?? 160), height = Number(custom?.height ?? 44);
        const left = Number(custom?.left ?? Math.max(0, (rt.metrics.width - width) / 2));
        const top = Number(custom?.top ?? Math.max(0, (rt.metrics.height - height) / 2));
        const button = rt.invoke(method, {
            type: 'text',
            text: rt.options.button?.text ?? 'Continue',
            style: { ...custom, width, height, left, top },
            ...extra,
        });
        let closed = false;
        const finish = (result) => {
            if (closed)
                return;
            closed = true;
            activeButton.delete(rt);
            rt.ctx.signal.removeEventListener('abort', cancel);
            offHide();
            offTouch();
            try {
                try {
                    button.offTap?.(tap);
                }
                finally {
                    button.destroy();
                }
                done(result);
            }
            catch (err) {
                done(mapError(err));
            }
        };
        const cancel = () => finish(fail('user.cancel'));
        const tap = (info) => finish(ok(info));
        const offHide = rt.on('Hide', cancel);
        const offTouch = rt.on('TouchStart', (e) => {
            const p = e.touches?.[0];
            if (p && (p.clientX < left || p.clientX > left + width || p.clientY < top || p.clientY > top + height))
                cancel();
        });
        activeButton.set(rt, cancel);
        rt.ctx.onCleanup(cancel);
        try {
            button.onTap(tap);
            if (!closed)
                button.show?.();
        }
        catch (err) {
            finish(mapError(err));
        }
    });
}
export function profileHandler(rt, button, method = button ? 'createUserInfoButton' : 'getUserInfo', args = {}) {
    if (!rt.has(method))
        return {};
    return {
        async profile() {
            const opts = { withCredentials: false, ...args };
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
    const host = options.namespace ?? Reflect.get(globalThis, namespace);
    const nativePrivacy = host && typeof Reflect.get(host, 'requirePrivacyAuthorize') === 'function';
    return {
        id,
        uiHints: {
            ...embeddedHints,
            ...hints,
            ...options.uiHints,
            ...(nativePrivacy && { privacy: 'platform' }),
        },
        async connect(ctx) {
            const ns = options.namespace ?? Reflect.get(globalThis, namespace);
            if (!ns)
                throw new Error('platform.not_wired');
            const rt = new MiniRuntime(ns, ctx, options);
            const { handlers, community = {}, resolveCommunity, describe, gated = [] } = bind(rt);
            if (rt.has('requirePrivacyAuthorize'))
                handlers['compliance.privacy'] ??= async () => {
                    const r = await completed(rt.call('requirePrivacyAuthorize'));
                    return !r.ok &&
                        (r.code === 'user.cancel' ||
                            r.code === 'platform.not_granted' ||
                            /disagree|denied/i.test(r.detail ?? ''))
                        ? { ...r, code: 'user.denied_privacy' }
                        : r;
                };
            if (rt.has('login'))
                void rt.login();
            const sync = rt.has('getStorageSync') && rt.has('setStorageSync');
            const marker = '\u001erhi:';
            Object.assign(handlers, localHandlers(sync
                ? {
                    get: (key) => {
                        const raw = rt.invoke('getStorageSync', key);
                        if (raw == null || raw === '')
                            return null;
                        if (typeof raw !== 'string')
                            throw new Error('input.invalid');
                        return raw.startsWith(marker) ? raw.slice(marker.length) : raw;
                    },
                    set: (key, value) => rt.invoke('setStorageSync', key, !value || value.startsWith(marker) ? marker + value : value),
                    remove: rt.has('removeStorageSync') ? (key) => rt.invoke('removeStorageSync', key) : undefined,
                }
                : memoryStorage()), album(rt));
            if (rt.has('setDeviceOrientation'))
                handlers['orientation.request'] = (direction) => completed(rt.call('setDeviceOrientation', { value: direction }));
            if (rt.has('setClipboardData'))
                community.copyUrl = (l) => completed(rt.call('setClipboardData', { data: l.url }));
            if (rt.has('previewImage'))
                community.showQr = (l) => l.qrImage
                    ? completed(rt.call('previewImage', { urls: [l.qrImage] }))
                    : fail('input.invalid', 'Missing QR image');
            handlers['share.invite'] ??= () => ok(inviteFromLaunch(rt.cold.query, options.inviteParam));
            if (options.analyticsEndpoint && rt.has('request')) {
                const transport = createRegionalAnalytics({
                    endpoints: options.analyticsEndpoint,
                    headers: options.analyticsHeaders,
                    encode: options.encodeAnalytics,
                    send: async ({ url, headers, data }) => {
                        const r = await rt.call('request', {
                            url,
                            method: 'POST',
                            header: headers,
                            data,
                        });
                        if (!r.ok)
                            throw r;
                        return { status: r.value.statusCode, cache: r.value.data?.cache };
                    },
                });
                handlers['analytics.track'] = (event) => transport(event, ctx.region);
            }
            return {
                handlers,
                community,
                resolveCommunity,
                storageKind: sync ? 'local' : 'memory',
                prepare: (f) => (gated.includes(f) && !rt.identity.signedIn ? rt.login() : undefined),
                describe: (f, q) => describe?.(f, q) ??
                    (f === 'profile' && handlers.profile && !rt.identity.profile ? { state: 'need_consent' } : undefined),
            };
        },
    };
}
export async function completed(pending) {
    const r = await pending;
    return r.ok ? ok(undefined) : r;
}
