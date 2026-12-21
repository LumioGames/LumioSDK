import { embeddedHints } from '../contract.js';
import { browserRuntime, listen } from '../internal/browser-runtime.js';
import { noPrivacyGate } from '../internal/privacy.js';
import { localHandlers } from '../internal/local.js';
import { storageHandlers } from '../internal/storage.js';
import { fail, mapError, ok } from '../result.js';
const errors = {
    1001: 'input.invalid',
    10001: 'input.invalid',
    1003: 'save.too_large',
    1004: 'input.invalid',
    1005: 'platform.not_granted',
    1006: 'platform.not_granted',
    10003: 'platform.not_granted',
    15501: 'input.invalid',
    15502: 'platform.not_wired',
    2002: 'feature.pending',
    2005: 'account.conflict',
    2009: 'rate.limited',
    15503: 'rate.limited',
};
export function createXiaohongshuDriver(options = {}) {
    return {
        id: 'xiaohongshu',
        privacyPolicy: noPrivacyGate,
        uiHints: embeddedHints,
        exclusive: true,
        nativeCommunityOnly: true,
        externalAnalytics: false,
        async connect(ctx) {
            const win = options.window ?? globalThis.window;
            const xhs = win && Reflect.get(win, 'xhs');
            const sdk = options.miniTool ?? xhs?.miniTool;
            if (!sdk)
                throw new Error('platform.not_wired');
            let launch = xhs?.launchOptions;
            if (!launch?.miniToolEnv?.buildVersion && sdk.getLaunchOptions)
                launch = await sdk.getLaunchOptions().catch(() => launch);
            const version = Math.floor(Number(options.buildVersion ?? launch?.miniToolEnv?.buildVersion) / 1000);
            let resize = 0;
            let nativeViewport = false;
            async function refresh() {
                if (version < 9490 || !Number.isFinite(version) || !sdk?.getWindowInfo)
                    return;
                const tick = ++resize;
                const info = await sdk.getWindowInfo().catch(() => null);
                if (!info || tick !== resize || ctx.signal.aborted)
                    return;
                const { windowWidth: width, windowHeight: height, safeArea: area } = info;
                if (!(width > 0 && height > 0))
                    return;
                nativeViewport = true;
                const buttons = info.menuButtons ?? {};
                const bottom = (r) => r && r.width > 0 && r.height > 0 ? r.bottom : 0;
                const controls = bottom(buttons.capsule) || Math.max(bottom(buttons.back), bottom(buttons.me), bottom(buttons.share));
                ctx.setViewport({
                    width,
                    height,
                    dpr: info.pixelRatio || 1,
                    insets: {
                        top: Math.max(56, area?.top ?? 0, controls),
                        left: area?.left ?? 0,
                        right: width - (area?.right ?? width),
                        bottom: height - (area?.bottom ?? height),
                    },
                });
            }
            const handlers = browserRuntime(ctx, {
                window: win,
                insets: { top: 56 },
                fullscreen: false,
                locale: () => xhs?.launchOptions?.language || launch?.language,
                nativeViewport: () => nativeViewport,
                onResize: () => {
                    void refresh();
                },
            });
            let languageRead = 0;
            const language = async () => {
                const seq = ++languageRead;
                const latest = await sdk.getLaunchOptions?.().catch(() => undefined);
                if (seq !== languageRead || ctx.signal.aborted)
                    return;
                if (latest)
                    launch = latest;
                const value = latest?.language || xhs?.launchOptions?.language || win?.navigator.language;
                if (value) {
                    ctx.setLocale(value);
                    if (win?.document?.documentElement)
                        win.document.documentElement.lang = value.replace(/_/g, '-');
                }
            };
            listen(ctx, win, 'languagechange', () => {
                void language();
            });
            listen(ctx, win, 'pageshow', () => {
                void language();
                void refresh();
            });
            await refresh();
            const local = version >= 9460 && !!sdk.getStorage && !!sdk.setStorage;
            if (local)
                Object.assign(handlers, localHandlers({
                    get: async (key) => {
                        const { data } = await sdk.getStorage({ key });
                        if (data === '' || data === null)
                            return null;
                        try {
                            const decoded = JSON.parse(data);
                            return typeof decoded === 'string' ? decoded : data;
                        }
                        catch {
                            throw fail('input.invalid', 'Malformed miniTool storage JSON');
                        }
                    },
                    set: (key, value) => sdk.setStorage({ key, data: JSON.stringify(value) }),
                    remove: sdk.removeStorage ? (key) => sdk.removeStorage({ key }) : undefined,
                }));
            async function file(image, preferTemp = true) {
                if (image?.dataUrl && /^data:image\/[^;,]+;base64,/i.test(image.dataUrl)) {
                    if (!preferTemp || !sdk.writeTempFile)
                        return image.dataUrl;
                    const { filePath } = await sdk.writeTempFile({ data: image.dataUrl });
                    if (filePath)
                        return filePath;
                    throw new Error('Missing temporary image');
                }
                if (image?.path && !/^(?:https?:|\/\/|blob:|javascript:|data:)/i.test(image.path.trim()))
                    return image.path;
                throw new Error('input.invalid');
            }
            if (version >= 9420 && sdk.saveImageToPhotosAlbum)
                handlers['media.saveImage'] = async (image) => {
                    try {
                        const filePath = await file(image);
                        if (ctx.signal.aborted)
                            return fail('session.disposed');
                        await sdk.saveImageToPhotosAlbum({ filePath });
                        return ok('saved');
                    }
                    catch (e) {
                        const r = mapError(e, errors);
                        return r.code === 'user.cancel' ? ok('cancelled') : r;
                    }
                };
            if (sdk.postNote)
                handlers['share.post'] = async (post) => {
                    const path = await file(post.image);
                    if (ctx.signal.aborted)
                        return fail('session.disposed');
                    await sdk.postNote({
                        title: post.title,
                        content: post.text,
                        mediaInfo: { image_resources: [{ url: path }] },
                    });
                    return ok('opened');
                };
            if (version >= 9530 && sdk.share) {
                handlers['share.link'] = async () => {
                    try {
                        await sdk.share({ type: 'card' });
                        return ok('requested');
                    }
                    catch (e) {
                        return mapError(e, errors);
                    }
                };
                handlers['share.image'] = async (image) => {
                    const path = await file(image, false);
                    if (ctx.signal.aborted)
                        return fail('session.disposed');
                    try {
                        await sdk.share({ type: 'image', image_resource: path });
                        return ok('requested');
                    }
                    catch (e) {
                        return mapError(e, errors);
                    }
                };
            }
            if (version >= 9500 && sdk.vibrateShort)
                handlers['haptics.impact'] = async (type) => {
                    await sdk.vibrateShort({ type });
                    return ok(undefined);
                };
            const community = {};
            if (version >= 9533 && options.appreciationEnabled && sdk.rewardAuthor)
                community.appreciation = async () => {
                    await sdk.rewardAuthor();
                    return ok(undefined);
                };
            const denied = new Set();
            function nativeError(error) {
                const r = mapError(error, errors);
                const domain = r.nativeCode === '1005' ? 'leaderboard' : r.nativeCode === '1006' ? 'cloudSave' : undefined;
                if (domain) {
                    denied.add(domain);
                    ctx.changed();
                }
                return r;
            }
            if (version >= 9510 && sdk.queryCloudStorage) {
                const ids = new Map();
                const slots = storageHandlers(ctx, {
                    async get(collection) {
                        try {
                            // One collection per slot. Multiple records indicate competing creates.
                            const { items } = await sdk.queryCloudStorage({ collection, limit: 2 });
                            if (items.length > 1)
                                throw fail('account.conflict', 'Multiple records for the slot');
                            if (!items.length) {
                                ids.delete(collection);
                                return null;
                            }
                            ids.set(collection, items[0].id);
                            return JSON.stringify(items[0].content);
                        }
                        catch (e) {
                            throw nativeError(e);
                        }
                    },
                    async set(collection, raw) {
                        const content = JSON.parse(raw), id = ids.get(collection);
                        try {
                            const result = id
                                ? await sdk.updateCloudStorage({ collection, items: [{ id, content }] })
                                : await sdk.addCloudStorage({ collection, items: [{ content }] });
                            const entry = result.data[0];
                            if (entry?.status !== 'SUCCESS' || !entry.id)
                                throw fail('platform.error', 'Unconfirmed cloud write; read before retry');
                            ids.set(collection, entry.id);
                        }
                        catch (e) {
                            throw nativeError(e);
                        }
                    },
                }, 65536);
                handlers['cloudSave.read'] = slots['cloudSave.read'];
                if (sdk.addCloudStorage && sdk.updateCloudStorage)
                    handlers['cloudSave.write'] = slots['cloudSave.write'];
            }
            if (version >= 9510 && sdk.submitScore)
                handlers['leaderboard.submit'] = async (board, score) => {
                    if (!/^[1-5]$/.test(board) || Math.abs(score) > 1000000)
                        return fail('input.invalid');
                    try {
                        const r = await sdk.submitScore({ board: Number(board), score });
                        return ok({ stored: r.score });
                    }
                    catch (e) {
                        return nativeError(e);
                    }
                };
            if (version >= 9510 && sdk.getRankList)
                handlers['leaderboard.query'] = async (q) => {
                    if (q.kind !== 'top' || q.scope === 'friends' || q.cursor)
                        return fail('platform.not_wired');
                    if (!/^[1-5]$/.test(q.board))
                        return fail('input.invalid');
                    try {
                        const r = await sdk.getRankList({ board: Number(q.board), period: q.period ?? 'all' });
                        return ok({ entries: r.data.slice(0, q.limit) });
                    }
                    catch (e) {
                        return nativeError(e);
                    }
                };
            return {
                handlers,
                community,
                studio: {
                    platformKeys: ['xiaohongshu'],
                    catalogMode: 'bundled-only',
                    defaultGrowthTasks: ['share_challenge', 'support_author'],
                    allowRemoteCatalog: false,
                },
                storageKind: local ? 'local' : 'unavailable',
                describe: (f, q) => f === 'leaderboard.query' && q && (q.kind !== 'top' || q.scope === 'friends' || q.cursor)
                    ? { state: 'not_wired' }
                    : denied.has(f.split('.')[0])
                        ? { state: 'off', code: 'platform.not_granted' }
                        : undefined,
            };
        },
    };
}
