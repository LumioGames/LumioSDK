import { embeddedHints, } from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { browserStorage, browserStorageKind } from '../internal/local.js';
import { createRegionalAnalytics } from '../analytics.js';
import { storageHandlers } from '../internal/storage.js';
import { sanitizeLaunchParams } from '../internal/studio.js';
import { fail, mapError, ok } from '../result.js';
function isFollowedStatus(raw) {
    if (typeof raw === 'string') {
        const v = raw.trim().toLowerCase();
        return v === 'following' || v === 'mutual' || v === 'self' || v === 'followed';
    }
    if (raw && typeof raw === 'object') {
        const rec = raw;
        if (rec.followed === true || rec.isFollowing === true)
            return true;
        return isFollowedStatus(rec.status);
    }
    return false;
}
const errors = {
    UNAUTHORIZED: 'user.guest',
    HEYBOX_APP_LOGIN_REQUIRED: 'user.guest',
    PERMISSION_DENIED: 'platform.not_granted',
    PERMISSION_NOT_DECLARED: 'platform.not_granted',
    PERMISSION_NOT_IN_SNAPSHOT: 'platform.not_granted',
    RATE_LIMITED: 'rate.limited',
    RATE_LIMITED_BY_RUNTIME: 'rate.limited',
    FOLLOW_GUIDANCE_LIMIT_REACHED: 'rate.limited',
    METHOD_FORBIDDEN: 'platform.not_wired',
    METHOD_NOT_FOUND: 'platform.not_wired',
    REQUEST_UNSUPPORTED: 'platform.not_wired',
};
async function hb(fn) {
    try {
        return ok(await fn());
    }
    catch (e) {
        const code = String(e?.code);
        if (code.endsWith('_CANCELLED'))
            return fail('user.cancel', code);
        return mapError(e, errors);
    }
}
export function createHeyboxDriver(sdk, options = {}) {
    return {
        id: 'heybox',
        exclusive: true,
        nativeCommunityOnly: true,
        externalAnalytics: options.mode === 'server',
        uiHints: embeddedHints,
        async connect(ctx) {
            if (!sdk)
                throw new Error('platform.not_wired');
            let info;
            function apply(next) {
                info = next;
                const p = next.authorization?.profile === 'granted' ? next.userInfo?.profile : null;
                ctx.setSession({
                    signedIn: next.isHeyboxAppLoggedIn,
                    playerId: next.userInfo?.app_user_id ?? null,
                    profile: p ? { nickname: p.nickname, avatarUrl: p.avatar || null } : null,
                });
            }
            const win = options.window ?? globalThis.window;
            const base = browserRuntime(ctx, { window: win, fullscreen: false, insets: { bottom: 57 } });
            if (options.mode !== 'server') {
                const initial = await hb(() => sdk.user.getInfo());
                if (initial.ok)
                    apply(initial.value);
            }
            const store = sdk.cloud?.storage, board = sdk.cloud?.leaderboard, share = sdk.share;
            const handlers = store
                ? storageHandlers(ctx, { get: (k) => store.getStorage(k), set: (k, v) => store.setStorage(k, v) }, 16384, errors, options.decodeLegacyEnvelope)
                : {};
            Object.assign(handlers, base, browserStorage(win));
            handlers.profile = async () => {
                const current = await hb(async () => {
                    if (options.mode !== 'server')
                        return sdk.user.getInfo();
                    if (!sdk.auth || !options.exchangeProfile)
                        throw new Error('platform.not_wired');
                    return options.exchangeProfile(await sdk.auth.login({ scopes: ['profile'] }));
                });
                if (!current.ok)
                    return current;
                apply(current.value);
                if (!current.value.isHeyboxAppLoggedIn)
                    return fail('user.guest');
                const p = info?.authorization?.profile === 'granted' ? info.userInfo?.profile : null;
                return p ? ok({ nickname: p.nickname, avatarUrl: p.avatar || null }) : fail('platform.not_granted');
            };
            const shareParams = (p) => {
                const extra = sanitizeLaunchParams(p.params);
                if (p.inviteCode)
                    extra[options.inviteParam ?? 'invite'] = p.inviteCode;
                return { extra: Object.keys(extra).length > 0 ? extra : undefined };
            };
            const sharePostPreset = () => {
                const topics = options.shareTopics?.map((t) => t.trim()).filter(Boolean);
                const topicIds = options.shareTopicIds?.filter((id) => Number.isFinite(id));
                if (!topics?.length && !topicIds?.length)
                    return undefined;
                return {
                    ...(topicIds?.length ? { topicIds: [...topicIds] } : {}),
                    ...(topics?.length ? { topics: [...topics] } : {}),
                };
            };
            if (share?.copyLink)
                handlers['share.copyLink'] = async (p) => {
                    const r = await hb(() => share.copyLink(shareParams(p)));
                    return r.ok ? ok('copied') : r;
                };
            if (share) {
                if (share.showShareMenu || share.copyLink)
                    handlers['share.link'] = async (p) => {
                        if (!share.showShareMenu)
                            return handlers['share.copyLink']?.(p) ?? fail('platform.not_wired');
                        const post = sharePostPreset();
                        const r = await hb(() => share.showShareMenu({
                            title: p.title ?? '',
                            desc: p.text ?? '',
                            ...shareParams(p),
                            ...(post ? { post } : {}),
                        }));
                        if (!r.ok && r.code === 'platform.not_wired' && handlers['share.copyLink'])
                            return handlers['share.copyLink'](p);
                        return r.ok ? ok('opened') : r;
                    };
                if (share.screenshot || share.copyLink)
                    handlers['share.image'] = async (image) => {
                        if (image.file || image.dataUrl || image.path)
                            return fail('platform.not_wired', 'Only the current viewport can be shared');
                        if (!share.screenshot)
                            return handlers['share.copyLink']?.({}) ?? fail('platform.not_wired');
                        const post = sharePostPreset();
                        const r = await hb(() => share.screenshot({
                            watermarkTheme: options.watermarkTheme ?? 'dark',
                            saveToAlbum: true,
                            ...(post ? { post } : {}),
                        }));
                        if (!r.ok && r.code === 'platform.not_wired' && handlers['share.copyLink'])
                            return handlers['share.copyLink']({});
                        return r.ok ? ok('requested') : r;
                    };
                if (share.getExtra) {
                    handlers['share.invite'] = () => {
                        const data = share.getExtra?.();
                        const code = data?.[options.inviteParam ?? 'invite'] ?? data?.inv ?? data?.invite;
                        return ok(typeof code === 'string' ? code : null);
                    };
                    handlers['share.launchParams'] = () => ok(sanitizeLaunchParams(share.getExtra?.()));
                }
            }
            let boardPermission;
            const missingBoards = new Set();
            function boardError(key, failure) {
                if (failure.code === 'platform.not_granted')
                    boardPermission = { state: 'off', code: failure.code };
                else if (/^LEADERBOARD_.*NOT_FOUND$/.test(failure.nativeCode ?? '')) {
                    missingBoards.add(key);
                    ctx.changed();
                    return { ...failure, code: 'platform.not_wired' };
                }
                else
                    return failure;
                ctx.changed();
                return failure;
            }
            if (board) {
                handlers['leaderboard.submit'] = async (key, score, extra) => {
                    if (missingBoards.has(key))
                        return fail('platform.not_wired', key);
                    const current = ctx.captureSession();
                    const before = board.getCurrentUserEntry
                        ? await hb(() => board.getCurrentUserEntry({ key }))
                        : undefined;
                    if (!current())
                        return fail('session.changed');
                    let r = await hb(() => board.submit({ key, score, ...(extra && { extra }) }));
                    if (!r.ok &&
                        extra &&
                        current() &&
                        ['INVALID_ARGUMENT', 'INVALID_PARAMS', 'INVALID_EXTRA'].includes(r.nativeCode ?? ''))
                        r = await hb(() => board.submit({ key, score }));
                    return r.ok
                        ? ok({
                            stored: r.value.score,
                            ...(before?.ok && { improved: !before.value || r.value.score > before.value.score }),
                        })
                        : boardError(key, r);
                };
                handlers['leaderboard.query'] = async (q) => {
                    if (q.kind !== 'top' || (q.period ?? 'all') !== 'all' || (q.scope ?? 'global') !== 'global')
                        return fail('platform.not_wired');
                    const r = await hb(() => board.getList({ key: q.board, limit: q.limit, cursor: q.cursor }));
                    return r.ok
                        ? ok({
                            entries: r.value.entries
                                .filter((e) => e.ranked)
                                .map((e) => ({
                                rank: e.rank,
                                score: e.score,
                                playerId: e.appUserId,
                                nickname: typeof e.extra?.nickname === 'string' ? e.extra.nickname : undefined,
                                isSelf: e.appUserId === info?.userInfo?.app_user_id,
                            })),
                            nextCursor: r.value.hasMore ? r.value.cursor : null,
                        })
                        : boardError(q.board, r);
                };
            }
            if (options.mode === 'server' && options.analyticsEndpoint && sdk.network) {
                const transport = createRegionalAnalytics({
                    endpoints: options.analyticsEndpoint,
                    headers: options.analyticsHeaders,
                    encode: options.encodeAnalytics,
                    send: async (req) => {
                        const reply = await sdk.network.request({ ...req, method: 'POST' });
                        return { status: reply.status, cache: reply.data?.cache };
                    },
                });
                handlers['analytics.track'] = (event) => transport(event, ctx.region);
            }
            const unsubs = [];
            let postCache = null;
            let postInFlight = null;
            const readLinkedPost = async (force = false) => {
                if (!sdk.post?.get)
                    return { bound: false, post: null };
                if (!force && postCache && Date.now() - postCache.at < 1500)
                    return postCache;
                if (postInFlight)
                    return postInFlight;
                const job = (async () => {
                    const r = await hb(() => sdk.post.get());
                    if (!r.ok || !r.value) {
                        postCache = { at: Date.now(), bound: false, post: null };
                        return postCache;
                    }
                    postCache = { at: Date.now(), bound: true, post: r.value };
                    return postCache;
                })().finally(() => {
                    if (postInFlight === job)
                        postInFlight = null;
                });
                postInFlight = job;
                return job;
            };
            let disposed = false;
            if (sdk.post?.onChange) {
                try {
                    const offMaybe = sdk.post.onChange(() => {
                        postCache = null;
                        ctx.changed();
                    });
                    if (typeof offMaybe === 'function') {
                        unsubs.push(offMaybe);
                    }
                    else if (offMaybe && typeof offMaybe.then === 'function') {
                        void offMaybe.then((off) => {
                            if (typeof off !== 'function')
                                return;
                            if (disposed) {
                                try {
                                    off();
                                }
                                catch {
                                    // ignore late disposer errors
                                }
                            }
                            else {
                                unsubs.push(off);
                            }
                        }, () => { });
                    }
                }
                catch {
                    // ignore if host stub does not support post.onChange
                }
            }
            if (sdk.on) {
                let lastAccountKey;
                const syncAccountState = async (forceRefresh) => {
                    if (options.mode === 'server')
                        return;
                    if (!forceRefresh && sdk.auth?.getAccountState) {
                        const st = await hb(() => sdk.auth.getAccountState());
                        if (st.ok) {
                            const nextKey = st.value?.isHeyboxAppLoggedIn ? (st.value.accountKey ?? null) : null;
                            const changed = lastAccountKey !== undefined && nextKey !== lastAccountKey;
                            lastAccountKey = nextKey;
                            if (!changed)
                                return;
                        }
                    }
                    postCache = null;
                    const next = await hb(() => sdk.user.getInfo());
                    if (next.ok)
                        apply(next.value);
                };
                if (sdk.auth?.getAccountState) {
                    void hb(() => sdk.auth.getAccountState()).then((st) => {
                        if (st.ok)
                            lastAccountKey = st.value?.isHeyboxAppLoggedIn ? (st.value.accountKey ?? null) : null;
                    });
                }
                try {
                    const offLogin = sdk.on('heybox_app_login_change', () => {
                        void syncAccountState(true);
                    });
                    if (typeof offLogin === 'function')
                        unsubs.push(offLogin);
                }
                catch {
                    // ignore if host stub does not support login change event
                }
                try {
                    const offShow = sdk.on('show', () => {
                        void syncAccountState(false);
                    });
                    if (typeof offShow === 'function')
                        unsubs.push(offShow);
                }
                catch {
                    // ignore if host stub does not support show event
                }
            }
            const ua = typeof win?.navigator?.userAgent === 'string' ? win.navigator.userAgent : '';
            const isDesktopUa = /\b(Windows NT|Macintosh|X11|Linux x86_64)\b/i.test(ua) &&
                !/\b(Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony)\b/i.test(ua);
            const community = {};
            if (sdk.user.requestFollowAuthor)
                community.followAccount = () => hb(async () => {
                    await sdk.user.requestFollowAuthor();
                });
            if (sdk.user.showAppreciation && !isDesktopUa)
                community.appreciation = async () => {
                    const r = await hb(async () => {
                        await sdk.user.showAppreciation();
                    });
                    if (!r.ok && r.code === 'platform.not_wired') {
                        delete community.appreciation;
                        ctx.changed();
                    }
                    return r;
                };
            if (sdk.post?.get || sdk.post?.comments?.openEditor)
                community.openPost = async () => {
                    if (sdk.post?.get && sdk.navigation?.openAppPage) {
                        const { bound, post } = await readLinkedPost(false);
                        if (bound && post?.id !== undefined && String(post.id).trim() !== '') {
                            const nav = await hb(async () => {
                                await sdk.navigation.openAppPage({ target: 'post_detail', linkId: post.id });
                            });
                            if (nav.ok || nav.code === 'user.cancel')
                                return nav;
                        }
                    }
                    if (sdk.post?.comments?.openEditor) {
                        const ed = await hb(async () => {
                            await sdk.post.comments.openEditor();
                        });
                        if (ed.ok || ed.code === 'user.cancel')
                            return ed;
                    }
                    if (community.followAccount) {
                        return community.followAccount({ action: 'followAccount' });
                    }
                    return fail('platform.not_wired', 'openPost');
                };
            if (sdk.navigation?.openAppPage) {
                handlers['studio.openGame'] = async (req) => {
                    if (req.target.postId !== undefined) {
                        const r = await hb(() => sdk.navigation.openAppPage({ target: 'post_detail', linkId: req.target.postId }));
                        return r.ok ? ok({ gameId: req.gameId, method: 'appPage' }) : r;
                    }
                    if (req.target.appId) {
                        const extra = sanitizeLaunchParams({
                            ...(req.fromGameId ? { from: req.fromGameId } : {}),
                            ...(req.campaign ? { camp: req.campaign } : {}),
                            ...(req.query ?? {}),
                        });
                        const r = await hb(() => sdk.navigation.openAppPage({
                            target: 'mini_program',
                            miniProgramId: req.target.appId,
                            ...(Object.keys(extra).length > 0 ? { extra } : {}),
                        }));
                        return r.ok ? ok({ gameId: req.gameId, method: 'appPage' }) : r;
                    }
                    return fail('input.invalid', 'Missing Heybox postId or appId');
                };
            }
            if (sdk.post?.get)
                handlers['community.getPost'] = () => hb(() => sdk.post.get());
            handlers['growth.checkTask'] = async (kind, meta) => {
                const force = meta?.force === true;
                if (kind === 'follow_author') {
                    const avail = Boolean(sdk.user.requestFollowAuthor || sdk.user.getFollowStatus);
                    if (!sdk.user.getFollowStatus) {
                        return ok({ completed: false, verifiable: 'callback', available: avail });
                    }
                    const r = await hb(() => sdk.user.getFollowStatus());
                    return ok({
                        completed: r.ok && isFollowedStatus(r.value),
                        verifiable: r.ok ? 'verified' : 'callback',
                        available: avail,
                    });
                }
                if (kind === 'post_like' || kind === 'post_favorite') {
                    const canWrite = kind === 'post_like' ? Boolean(sdk.post?.setLiked) : Boolean(sdk.post?.setFavorited);
                    const { bound, post } = await readLinkedPost(force);
                    if (!bound || !post) {
                        return ok({ completed: false, verifiable: 'verified', available: false });
                    }
                    const completed = kind === 'post_like' ? post.viewer?.liked === true : post.viewer?.favorited === true;
                    const postId = post.id !== undefined ? String(post.id) : '';
                    return ok({
                        completed,
                        verifiable: 'verified',
                        available: canWrite || Boolean(community.openPost),
                        ...(postId ? { meta: { postId } } : {}),
                    });
                }
                if (kind === 'community_post') {
                    const { bound, post } = await readLinkedPost(force);
                    const postId = bound && post?.id !== undefined ? String(post.id) : '';
                    return ok({
                        completed: false,
                        verifiable: 'callback',
                        available: Boolean(bound && (sdk.post?.comments?.openEditor || sdk.navigation?.openAppPage)),
                        ...(postId ? { meta: { postId } } : {}),
                    });
                }
                return fail('platform.not_wired', kind);
            };
            handlers['growth.triggerTask'] = async (kind) => {
                if (kind === 'follow_author') {
                    if (!sdk.user.requestFollowAuthor)
                        return fail('platform.not_wired', 'requestFollowAuthor');
                    const r = await hb(() => sdk.user.requestFollowAuthor());
                    if (!r.ok)
                        return r;
                    const rawStatus = typeof r.value === 'string' ? r.value.trim().toLowerCase() : '';
                    let completed = isFollowedStatus(r.value);
                    if (!completed && sdk.user.getFollowStatus) {
                        const check = await hb(() => sdk.user.getFollowStatus());
                        completed = check.ok && isFollowedStatus(check.value);
                    }
                    return ok({
                        triggered: true,
                        completed,
                        ...(rawStatus ? { meta: { followStatus: rawStatus } } : {}),
                    });
                }
                if (kind === 'post_like' || kind === 'post_favorite') {
                    const { bound, post } = await readLinkedPost(true);
                    if (!bound || !post) {
                        return fail('platform.not_wired', 'POST_NOT_BOUND');
                    }
                    const postId = post.id !== undefined ? String(post.id) : '';
                    const already = kind === 'post_like' ? post.viewer?.liked === true : post.viewer?.favorited === true;
                    if (already) {
                        return ok({ triggered: true, completed: true, ...(postId ? { meta: { postId } } : {}) });
                    }
                    if (kind === 'post_like' && sdk.post?.setLiked) {
                        const r = await hb(() => sdk.post.setLiked(true));
                        postCache = null;
                        if (!r.ok)
                            return r;
                        return ok({ triggered: true, completed: true, ...(postId ? { meta: { postId } } : {}) });
                    }
                    if (kind === 'post_favorite' && sdk.post?.setFavorited) {
                        const r = await hb(() => sdk.post.setFavorited(true));
                        postCache = null;
                        if (!r.ok)
                            return r;
                        return ok({ triggered: true, completed: true, ...(postId ? { meta: { postId } } : {}) });
                    }
                    if (community.openPost) {
                        const nav = await community.openPost({ action: 'openPost' });
                        return nav.ok ? ok({ triggered: true, completed: false, ...(postId ? { meta: { postId } } : {}) }) : nav;
                    }
                    return fail('platform.not_wired', kind);
                }
                if (kind === 'community_post') {
                    if (sdk.post?.get && sdk.navigation?.openAppPage) {
                        const { bound, post } = await readLinkedPost(false);
                        const postId = bound && post?.id !== undefined ? String(post.id).trim() : '';
                        if (postId) {
                            const nav = await hb(() => sdk.navigation.openAppPage({ target: 'post_detail', linkId: postId }));
                            if (nav.ok)
                                return ok({ triggered: true, completed: true, meta: { postId } });
                            if (nav.code === 'user.cancel')
                                return nav;
                        }
                    }
                    if (sdk.post?.comments?.openEditor) {
                        const ed = await hb(() => sdk.post.comments.openEditor());
                        if (ed.ok)
                            return ok({ triggered: true, completed: true });
                        if (ed.code === 'user.cancel')
                            return ed;
                    }
                    return fail('platform.not_wired', 'POST_NOT_BOUND');
                }
                return fail('platform.not_wired', kind);
            };
            return {
                handlers,
                community,
                studio: {
                    platformKeys: ['heybox'],
                    catalogMode: 'bundled-only',
                    defaultGrowthTasks: ['follow_author', 'post_like', 'post_favorite', 'share_challenge'],
                    allowRemoteCatalog: false,
                },
                dispose() {
                    disposed = true;
                    while (unsubs.length > 0) {
                        try {
                            unsubs.pop()?.();
                        }
                        catch {
                            // ignore cleanup errors
                        }
                    }
                },
                storageKind: browserStorageKind(win),
                describe(f, q) {
                    if (f.startsWith('leaderboard.')) {
                        if (boardPermission)
                            return boardPermission;
                        if (q && missingBoards.has(q.board))
                            return { state: 'not_wired' };
                    }
                    if (f === 'leaderboard.query' &&
                        q &&
                        (q.kind !== 'top' || (q.period ?? 'all') !== 'all' || q.scope === 'friends'))
                        return { state: 'not_wired' };
                    if ((f === 'profile' || (store && f.startsWith('cloudSave.')) || (board && f === 'leaderboard.submit')) &&
                        info?.isHeyboxAppLoggedIn === false)
                        return { state: 'guest_restricted' };
                    if (f === 'profile' && info?.authorization?.profile !== 'granted')
                        return {
                            state: options.mode !== 'server' || (sdk.auth && options.exchangeProfile) ? 'need_consent' : 'not_wired',
                        };
                },
            };
        },
    };
}
