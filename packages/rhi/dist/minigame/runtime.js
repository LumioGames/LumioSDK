import { embeddedHints, } from '../contract.js';
import { localHandlers, memoryStorage } from '../internal/local.js';
import { autoPromptPrivacy } from '../internal/privacy.js';
import { emptyViewport } from '../internal/runtime-state.js';
import { createRegionalAnalytics } from '../analytics.js';
import { inviteQuery, album, inviteFromLaunch, launchParamsFrom } from './share.js';
import { appendQueryToPath } from '../internal/studio.js';
import { fail, mapError, ok } from '../result.js';
import { normalizeMinigameCapsuleBottom, normalizeMinigameSafeArea } from '../viewport.js';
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
        if (this.has('showShareMenu')) {
            const shareMenuArgs = this.has('onShareTimeline')
                ? { withShareTicket: true, menus: ['shareAppMessage', 'shareTimeline'] }
                : { withShareTicket: true };
            void this.call('showShareMenu', shareMenuArgs);
        }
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
    currentLaunch() {
        const ext = this.options.latestLaunch?.();
        return ext && Object.keys(ext).length > 0 ? { ...this.launch, ...ext } : this.launch;
    }
    updateViewport(resize) {
        const windowInfo = this.read('getWindowInfo');
        const info = windowInfo?.windowWidth ? windowInfo : this.read('getSystemInfoSync');
        const width = resize?.windowWidth ?? info?.windowWidth, height = resize?.windowHeight ?? info?.windowHeight;
        if (!width || !height)
            return;
        const safe = info?.safeArea;
        const dpr = info?.pixelRatio || 1;
        const capsule = this.read('getMenuButtonBoundingClientRect');
        const normSafe = normalizeMinigameSafeArea(safe, width, height, dpr);
        const capsuleBottom = normalizeMinigameCapsuleBottom(capsule, width, height, dpr, normSafe.top);
        this.metrics = {
            width,
            height,
            dpr,
            insets: {
                top: Math.max(normSafe.top, capsuleBottom),
                bottom: normSafe.bottom,
                left: normSafe.left,
                right: normSafe.right,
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
        // A profile gesture can finish while the deferred, code-only login is still in flight.
        const identity = (await this.options.resolveLogin?.(r.value)) ?? {
            signedIn,
            playerId: null,
            ...(signedIn && this.identity.profile && { profile: this.identity.profile }),
        };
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
export function nativeButton(rt, method, extra = {}, behavior = {}) {
    activeButton.get(rt)?.();
    return rt.wait((done) => {
        const custom = rt.options.button?.style;
        const anchor = rt.options.button?.anchor ?? 'center';
        const rawWidth = Number(custom?.width ?? 160);
        const width = anchor === 'bottom' && rt.metrics.width > 0
            ? Math.min(rawWidth, Math.max(120, Math.floor(rt.metrics.width - 32)))
            : rawWidth;
        const height = Number(custom?.height ?? 44);
        const left = Number(custom?.left ?? Math.max(0, anchor === 'bottom' ? Math.round((rt.metrics.width - width) / 2) : (rt.metrics.width - width) / 2));
        const defaultTop = anchor === 'bottom'
            ? Math.max(Math.round((rt.metrics.insets.top || 0) + 12), Math.round(rt.metrics.height - (rt.metrics.insets.bottom || 0) - height - 20))
            : Math.max(0, (rt.metrics.height - height) / 2);
        const top = Number(custom?.top ?? defaultTop);
        const button = rt.invoke(method, {
            type: 'text',
            text: rt.options.button?.text ?? 'Continue',
            style: { ...custom, width, height, left, top },
            ...extra,
        });
        let closed = false;
        let destroyed = false;
        const destroyOnce = () => {
            if (destroyed)
                return;
            destroyed = true;
            try {
                button.destroy();
            }
            catch {
                // Ignore destruction errors after host page transitions reclaim native overlays.
            }
        };
        const finish = (result) => {
            if (closed)
                return;
            closed = true;
            activeButton.delete(rt);
            rt.ctx.signal.removeEventListener('abort', cancel);
            offHide();
            offTouch();
            const deferMs = result.ok ? (behavior.deferDestroyMs ?? 0) : 0;
            if (deferMs > 0) {
                try {
                    button.offTap?.(tap);
                }
                catch {
                    // Ignore unbind errors on already-transitioning buttons.
                }
                try {
                    button.hide?.();
                }
                catch {
                    // Ignore hosts that omit hide().
                }
                let timer = null;
                let offAfterHide = () => { };
                const cleanup = () => {
                    if (timer !== null) {
                        clearTimeout(timer);
                        timer = null;
                    }
                    offAfterHide();
                    rt.ctx.signal.removeEventListener('abort', cleanup);
                    destroyOnce();
                };
                offAfterHide = rt.on('Hide', cleanup);
                rt.ctx.onCleanup(cleanup);
                timer = setTimeout(cleanup, deferMs);
                timer.unref?.();
                done(result);
                return;
            }
            try {
                try {
                    button.offTap?.(tap);
                }
                finally {
                    if (!destroyed) {
                        destroyed = true;
                        button.destroy();
                    }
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
    const finishProfile = (r) => {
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
    };
    return {
        async profile() {
            const opts = { withCredentials: false, ...args };
            if (button) {
                if (rt.has('requirePrivacyAuthorize')) {
                    const privacy = autoPromptPrivacy(rt.ctx, 'personal');
                    const priv = await (privacy ? privacy.request() : rt.call('requirePrivacyAuthorize'));
                    if (!priv.ok) {
                        const denied = priv.code === 'user.cancel' ||
                            priv.code === 'platform.not_granted' ||
                            /deny|denied|disagree|not authorized|refus|拒绝/i.test(priv.detail ?? '');
                        return denied ? { ...priv, code: 'user.denied_privacy' } : priv;
                    }
                }
                if (rt.has('getSetting') && rt.has('getUserInfo')) {
                    const setting = await rt.call('getSetting');
                    if (setting.ok && setting.value?.authSetting?.['scope.userInfo'] === true) {
                        const info = await rt.call('getUserInfo', opts);
                        if (info.ok && info.value?.userInfo?.nickName)
                            return finishProfile(info);
                    }
                }
                return finishProfile(await nativeButton(rt, method, opts));
            }
            return finishProfile(await rt.call(method, opts));
        },
    };
}
export function miniDriver(id, namespace, options, bind, { privacyPolicy, ...hints } = {}) {
    const host = options.namespace ?? Reflect.get(globalThis, namespace);
    const nativePrivacy = host && typeof Reflect.get(host, 'requirePrivacyAuthorize') === 'function';
    const uiHints = {
        ...embeddedHints,
        ...(privacyPolicy?.mode && { privacy: privacyPolicy.mode }),
        ...hints,
        ...options.uiHints,
        // A shared host shim may expose this method even on a driver with its own policy.
        ...(nativePrivacy && { privacy: privacyPolicy?.mode ?? 'platform' }),
    };
    return {
        id,
        privacyPolicy: privacyPolicy && { ...privacyPolicy, mode: uiHints.privacy },
        uiHints,
        async connect(ctx) {
            const ns = options.namespace ?? Reflect.get(globalThis, namespace);
            if (!ns)
                throw new Error('platform.not_wired');
            const rt = new MiniRuntime(ns, ctx, options);
            const { handlers, community = {}, resolveCommunity, studio, describe, gated = [] } = bind(rt);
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
            // Protected operations still enter the existing login flight on demand.
            if (rt.has('login')) {
                if (ctx.privacy)
                    ctx.privacy.whenAccountProbeAllowed(() => void rt.login());
                else if (privacyPolicy?.allowAccountProbeBeforeConsent !== false)
                    void rt.login();
            }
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
            handlers['share.invite'] ??= () => ok(inviteFromLaunch(rt.currentLaunch().query, options.inviteParam) ?? inviteFromLaunch(rt.cold.query, options.inviteParam));
            handlers['share.launchParams'] ??= () => ok(launchParamsFrom({ ...(rt.cold.query ?? {}), ...(rt.currentLaunch().query ?? {}) }));
            if (!handlers['studio.openGame'] && rt.has('navigateToMiniProgram')) {
                handlers['studio.openGame'] = async (req) => {
                    const appId = req.target.appId?.trim();
                    if (!appId)
                        return fail('input.invalid', 'Missing mini-program appId');
                    const path = req.target.path
                        ? appendQueryToPath(req.target.path, undefined, options.inviteParam ?? 'inv', req.query)
                        : undefined;
                    const extraData = {
                        ...(req.target.extraData ?? {}),
                        ...(req.fromGameId ? { fromGame: req.fromGameId } : {}),
                        ...(req.campaign ? { campaign: req.campaign } : {}),
                    };
                    const r = await rt.call('navigateToMiniProgram', {
                        appId,
                        ...(path ? { path } : {}),
                        ...(Object.keys(extraData).length > 0 ? { extraData } : {}),
                    });
                    return r.ok ? ok({ gameId: req.gameId, method: 'nativeMiniProgram' }) : r;
                };
            }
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
                studio: studio ?? {
                    platformKeys: [id],
                    catalogMode: 'bundled-only',
                    allowRemoteCatalog: false,
                },
                storageKind: sync ? 'local' : 'memory',
                prepare: (feature) => {
                    if (!gated.includes(feature))
                        return;
                    // Hosts that require login before reading a profile can prompt on this gesture.
                    if (feature === 'profile' && handlers['compliance.privacy']) {
                        const privacy = autoPromptPrivacy(ctx, 'personal');
                        if (privacy && (privacy.status !== 'granted' || !rt.identity.signedIn))
                            return privacy.request().then((result) => (result.ok ? rt.login() : result));
                    }
                    return rt.identity.signedIn ? undefined : rt.login();
                },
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
