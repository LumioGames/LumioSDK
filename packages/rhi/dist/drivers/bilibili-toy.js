import { embeddedHints, } from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { browserStorage, browserStorageKind } from '../internal/local.js';
import { clipboard, inviteFrom } from '../internal/share.js';
import { storageHandlers } from '../internal/storage.js';
import { fail, mapError, ok } from '../result.js';
const errors = {
    '307044': 'rate.limited',
    '307001': 'user.guest',
    '307029': 'user.guest',
    '1102': 'user.cancel',
    unauthorized: 'user.guest',
    invalid_param: 'input.invalid',
    user_cancelled: 'user.cancel',
    '-101': 'user.guest',
    not_logged_in: 'user.guest',
    unsupported: 'platform.not_wired',
    toy_context_unavailable: 'platform.not_wired',
    user_denied: 'user.cancel',
};
async function toyCall(call) {
    try {
        return ok(await call());
    }
    catch (e) {
        return mapError(e, errors);
    }
}
export function createBilibiliToyDriver(options = {}) {
    const win = options.window ?? globalThis.window;
    const topLevel = !!win && win.top === win;
    return {
        id: 'bilibili-toy',
        uiHints: { ...embeddedHints, allowsPopups: topLevel },
        async connect(ctx) {
            const sdk = options.sdk ?? Reflect.get(globalThis, 'toy');
            if (!sdk)
                throw new Error('platform.not_wired');
            const names = [
                'getCloudStorage',
                'setCloudStorage',
                'getUserProfile',
                'getRankList',
                'submitScore',
                'share',
                'sharePicture',
                'saveImageToAlbum',
                'getMyRank',
                'getContainerState',
                'onContainerChange',
                'setContainerMode',
                'navigate',
                'getQrCode',
            ];
            const supported = new Set(await Promise.all(names.map(async (n) => typeof sdk[n] === 'function' &&
                (await Promise.resolve()
                    .then(() => sdk.isSupport(n))
                    .catch(() => false))
                ? n
                : undefined)));
            const win = options.window ?? globalThis.window;
            let containerVersion = 0;
            const runtime = browserRuntime(ctx, {
                window: win,
                nativeViewport: () => containerVersion > 0,
                fullscreen: false,
            });
            const mine = new Map();
            async function retry(call) {
                const current = ctx.captureSession();
                for (let attempt = 0;; attempt++) {
                    if (!current())
                        throw fail('session.changed');
                    try {
                        return await call();
                    }
                    catch (e) {
                        if (mapError(e, errors).nativeCode !== '307044' || attempt >= 2)
                            throw e;
                        await new Promise((resolve) => {
                            const done = () => {
                                clearTimeout(timer);
                                ctx.signal.removeEventListener('abort', done);
                                resolve();
                            };
                            const timer = setTimeout(done, (options.retryDelayMs ?? 800) * 2 ** attempt);
                            ctx.signal.addEventListener('abort', done, { once: true });
                            if (ctx.signal.aborted)
                                done();
                        });
                    }
                }
            }
            const rank = async (board, period) => {
                const key = board + '/' + period;
                const cached = mine.get(key) ?? {};
                if (cached.value && cached.fetchedAt !== undefined && Date.now() - cached.fetchedAt < 30000)
                    return cached.value;
                mine.set(key, cached);
                return (cached.pending ??= retry(() => sdk.getMyRank({ board, period }))
                    .then((rank) => {
                    cached.value = rank;
                    cached.fetchedAt = Date.now();
                    return rank;
                })
                    .finally(() => {
                    cached.pending = undefined;
                }));
            };
            let identity = options.identity;
            if (!identity && supported.has('getMyRank')) {
                const r = await toyCall(() => rank(options.accountProbeBoard ?? 1, 'all'));
                if (r.ok || r.code === 'user.guest')
                    identity = { signedIn: r.ok, playerId: null };
            }
            if (identity)
                ctx.setSession(identity);
            if (sdk.onPageClose)
                await toyCall(async () => {
                    const off = sdk.onPageClose(ctx.disconnected);
                    if (typeof off === 'function')
                        ctx.onCleanup(off);
                });
            const handlers = { ...runtime, ...browserStorage(win) };
            const safeInset = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
            const update = (state) => {
                if (!state || typeof state !== 'object')
                    return;
                containerVersion++;
                const vp = state.viewport ?? { width: 0, height: 0 };
                const sa = state.safeArea ?? { top: 0, right: 0, bottom: 0, left: 0 };
                const width = vp.width > 0 ? vp.width : win?.innerWidth || 0;
                const height = vp.height > 0 ? vp.height : win?.innerHeight || 0;
                ctx.setViewport({
                    width,
                    height,
                    dpr: win?.devicePixelRatio || 1,
                    insets: {
                        top: safeInset(sa.top),
                        right: safeInset(sa.right),
                        bottom: safeInset(sa.bottom),
                        left: safeInset(sa.left),
                    },
                }, state.orientation);
                ctx.setFullscreen(state.immersive === true);
            };
            const refresh = async () => {
                const version = containerVersion;
                if (supported.has('getContainerState')) {
                    const state = await sdk.getContainerState();
                    if (version === containerVersion && !ctx.signal.aborted)
                        update(state);
                }
            };
            if (supported.has('onContainerChange'))
                await toyCall(async () => {
                    const off = sdk.onContainerChange(update);
                    if (typeof off === 'function')
                        ctx.onCleanup(off);
                });
            await toyCall(refresh);
            // B站 Toy 官方安全区指南（#safe-area）：方向和尺寸变化时，除 onContainerChange 外，
            // 还需在 resize / orientationchange 后主动重读 getContainerState() 以兼容不推送变化的旧端。
            if (supported.has('getContainerState') && win?.addEventListener) {
                let refreshTimer;
                const scheduleRefresh = () => {
                    if (ctx.signal.aborted)
                        return;
                    if (refreshTimer !== undefined)
                        clearTimeout(refreshTimer);
                    refreshTimer = setTimeout(() => {
                        refreshTimer = undefined;
                        if (!ctx.signal.aborted)
                            void toyCall(refresh);
                    }, 80);
                };
                win.addEventListener('resize', scheduleRefresh);
                win.addEventListener('orientationchange', scheduleRefresh);
                win.visualViewport?.addEventListener?.('resize', scheduleRefresh);
                ctx.onCleanup(() => {
                    if (refreshTimer !== undefined)
                        clearTimeout(refreshTimer);
                    win.removeEventListener('resize', scheduleRefresh);
                    win.removeEventListener('orientationchange', scheduleRefresh);
                    win.visualViewport?.removeEventListener?.('resize', scheduleRefresh);
                });
            }
            if (supported.has('setContainerMode')) {
                const mode = async (value) => toyCall(async () => {
                    await sdk.setContainerMode(value);
                    await refresh();
                });
                handlers['orientation.request'] = (orientation) => mode(orientation === 'landscape' ? { orientation, immersive: true } : { orientation });
                handlers['fullscreen.toggle'] = (immersive) => mode({ immersive });
            }
            if (supported.has('getQrCode'))
                handlers['community.qrCode'] = async () => {
                    const r = await toyCall(() => sdk.getQrCode({ path: options.pagePath ?? 'index.html' }));
                    if (!r.ok)
                        return r;
                    const image = r.value.base64 || r.value.url;
                    return image ? ok(image) : fail('platform.error', 'Missing QR image');
                };
            if (supported.has('getCloudStorage')) {
                const storage = storageHandlers(ctx, {
                    get: async (k) => (await retry(() => sdk.getCloudStorage([k])))[k],
                    set: (k, v) => retry(() => sdk.setCloudStorage({ [k]: v })).then(() => { }),
                }, undefined, errors, options.decodeLegacyEnvelope);
                handlers['cloudSave.read'] = storage['cloudSave.read'];
                if (supported.has('setCloudStorage'))
                    handlers['cloudSave.write'] = storage['cloudSave.write'];
            }
            if (supported.has('getUserProfile'))
                handlers.profile = async () => {
                    const r = await toyCall(() => sdk.getUserProfile());
                    if (!r.ok)
                        return r;
                    if (!r.value.nickname)
                        return fail('platform.not_granted');
                    const profile = { nickname: r.value.nickname, avatarUrl: r.value.avatar || null };
                    identity = { signedIn: true, playerId: identity?.playerId ?? null, profile };
                    ctx.setSession(identity);
                    return ok(profile);
                };
            if (supported.has('getRankList'))
                handlers['leaderboard.query'] = async (q) => {
                    if ((q.scope ?? 'global') !== 'global' || q.kind === 'around' || q.cursor)
                        return fail('platform.not_wired');
                    if (!/^\d+$/.test(q.board))
                        return fail('input.invalid', 'Numeric board ID required');
                    const r = await toyCall(() => retry(() => sdk.getRankList({ board: Number(q.board), period: q.period ?? 'all', limit: q.limit })));
                    const period = q.period ?? 'all';
                    let self = mine.get(Number(q.board) + '/' + period)?.value;
                    if (r.ok && identity?.signedIn && supported.has('getMyRank')) {
                        const fresh = await toyCall(() => rank(Number(q.board), period));
                        if (fresh.ok)
                            self = fresh.value;
                    }
                    return r.ok
                        ? ok({
                            entries: r.value.map((row) => ({
                                rank: row.rank,
                                nickname: row.nickname,
                                score: row.score,
                                avatarUrl: row.avatar,
                                isSelf: self?.ranked === true && self.rank === row.rank && self.score === row.score,
                            })),
                        })
                        : r;
                };
            if (supported.has('submitScore'))
                handlers['leaderboard.submit'] = async (board, score) => {
                    if (!/^\d+$/.test(board) || !Number.isInteger(score) || score < 0 || score > 16777215)
                        return fail('input.invalid');
                    const key = Number(board) + '/all', prev = mine.get(key)?.value;
                    if (prev?.ranked && prev.score !== undefined && prev.score >= score)
                        return ok({ stored: prev.score, improved: false });
                    const r = await toyCall(() => retry(() => sdk.submitScore({ board: Number(board), score })));
                    if (!r.ok)
                        return r;
                    // Submits can change the rank. Only the next native rank read can establish it.
                    for (const cached of mine.keys())
                        if (cached.startsWith(Number(board) + '/'))
                            mine.delete(cached);
                    mine.set(key, { value: { ranked: true, score: r.value.score } });
                    return ok({
                        stored: r.value.score,
                        ...(prev?.score !== undefined && { improved: r.value.score > prev.score }),
                    });
                };
            if (supported.has('share'))
                handlers['share.link'] = async (p) => {
                    const path = options.pagePath ?? 'index.html';
                    const query = p.inviteCode
                        ? (path.includes('?') ? '&' : '?') +
                            encodeURIComponent(options.inviteParam ?? 'inv') +
                            '=' +
                            encodeURIComponent(p.inviteCode)
                        : '';
                    const r = await toyCall(() => sdk.share({ path: path + query }));
                    return r.ok ? ok('opened') : r;
                };
            handlers['share.invite'] = () => ok(inviteFrom((k) => new URLSearchParams(win?.location.search).get(k), options.inviteParam));
            if (supported.has('sharePicture'))
                handlers['share.image'] = async (image) => {
                    if (!image.dataUrl && !image.path)
                        return fail('input.invalid', 'Missing image data');
                    const args = image.dataUrl ? { base64Data: image.dataUrl } : { url: image.path };
                    const r = await toyCall(() => sdk.sharePicture(args));
                    return r.ok ? ok('opened') : r;
                };
            if (supported.has('saveImageToAlbum'))
                handlers['media.saveImage'] = async (image) => {
                    if (!image.dataUrl && !image.path)
                        return fail('input.invalid');
                    const r = await toyCall(() => sdk.saveImageToAlbum(image.dataUrl ? { base64Data: image.dataUrl } : { url: image.path }));
                    return !r.ok
                        ? r.code === 'user.cancel'
                            ? ok('cancelled')
                            : r
                        : r.value.localPath
                            ? ok('saved')
                            : fail('platform.error', 'Missing saved path');
                };
            const copy = clipboard(win?.navigator, win?.document, options.manualCopy);
            const community = {};
            if (supported.has('navigate') && options.authorId) {
                community.followAccount = () => toyCall(() => sdk.navigate({ type: 'space', id: options.authorId }));
            }
            if (copy) {
                community.copyUrl = async (l) => {
                    await copy(l.url);
                    return ok(undefined);
                };
            }
            if (win?.open && topLevel) {
                community.openUrl = (l) => {
                    const popup = win.open('about:blank', '_blank');
                    if (!popup)
                        return fail('platform.not_granted', 'Popup blocked');
                    popup.opener = null;
                    popup.location.replace(l.url);
                    return ok(undefined);
                };
            }
            return {
                handlers,
                storageKind: browserStorageKind(win),
                community: Object.keys(community).length ? community : undefined,
                describe(f, q) {
                    if (f === 'leaderboard.query' && q && (q.scope === 'friends' || q.kind === 'around' || q.cursor))
                        return { state: 'not_wired' };
                    if (handlers[f] &&
                        (f === 'profile' || f.startsWith('cloudSave.') || f === 'leaderboard.submit') &&
                        identity?.signedIn === false)
                        return { state: 'guest_restricted' };
                    if (f === 'profile' && handlers.profile && !identity?.profile)
                        return { state: 'need_consent' };
                },
            };
        },
    };
}
