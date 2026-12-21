import { embeddedHints, } from '../contract.js';
import { localHandlers, memoryStorage } from '../internal/local.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { fail, ok } from '../result.js';
export function createSimDriver(options = {}) {
    const privacyPolicy = {
        mode: 'required',
        gatedScopes: ['personal'],
        autoPromptScopes: [],
        allowAccountProbeBeforeConsent: false,
        ...options.privacyPolicy,
    };
    const storage = memoryStorage();
    const players = new Map();
    const boards = new Map();
    const chat = new Map();
    const sharedFlags = new Map();
    const completedTasks = new Set(options.completedTasks ?? []);
    const listeners = new Set();
    const contexts = new Set();
    let identity = {
        signedIn: options.signedIn ?? true,
        playerId: options.playerId ?? 'sim_player',
        profile: options.profile,
    };
    let locale = options.locale;
    const setSession = (next) => {
        identity = next;
        for (const ctx of contexts)
            ctx.setSession(next);
    };
    return {
        id: 'sim',
        privacyPolicy,
        uiHints: { ...embeddedHints, privacy: privacyPolicy.mode },
        setSession,
        setLocale(next) {
            locale = next;
            for (const ctx of contexts)
                ctx.setLocale(next);
        },
        connect(ctx) {
            contexts.add(ctx);
            ctx.setSession(identity);
            ctx.setLocale(locale);
            ctx.onCleanup(() => {
                contexts.delete(ctx);
            });
            let marks = [], started = 0;
            let recording = false, clip = 0;
            const player = () => {
                const key = identity.playerId ?? '';
                let data = players.get(key);
                if (!data) {
                    data = { slots: new Map(), achievements: new Set() };
                    players.set(key, data);
                }
                return data;
            };
            const handlers = {
                ...browserRuntime(ctx, { locale: () => locale }),
                ...localHandlers(storage),
                'media.saveImage': () => ok('saved'),
                'recordVideo.mark': (kind) => {
                    if (!recording || !kind)
                        return fail('input.invalid');
                    marks.push({ kind, atMs: Date.now() - started });
                    return ok(undefined);
                },
                profile() {
                    const profile = identity.profile ?? { nickname: 'Sim Player', avatarUrl: null };
                    setSession({ ...identity, profile });
                    return ok(profile);
                },
                'cloudSave.read': (slot) => ok(structuredClone(player().slots.get(slot) ?? null)),
                'cloudSave.write'(slot, value, expected) {
                    const slots = player().slots, remote = slots.get(slot) ?? null;
                    if (expected !== (remote?.revision ?? null))
                        return ok({ conflict: structuredClone(remote) });
                    const revision = (expected ?? 0) + 1;
                    slots.set(slot, { value: structuredClone(value), updatedAt: Date.now(), revision });
                    return ok({ revision });
                },
                'achievements.list': () => ok([...player().achievements].map((id) => ({ id, unlocked: true }))),
                'achievements.unlock'(id) {
                    const set = player().achievements;
                    if (set.has(id))
                        return ok('already');
                    set.add(id);
                    return ok('unlocked');
                },
                'leaderboard.submit'(board, score) {
                    const scores = boards.get(board) ?? new Map();
                    const id = identity.playerId ?? '';
                    const prev = scores.get(id), stored = Math.max(prev ?? score, score);
                    scores.set(id, stored);
                    boards.set(board, scores);
                    return ok({ stored, improved: prev === undefined || score > prev });
                },
                'leaderboard.query'(q) {
                    if ((q.period && q.period !== 'all') || q.cursor)
                        return fail('platform.not_wired');
                    const friends = new Set((options.friends ?? []).map((f) => f.playerId));
                    const rows = [...(boards.get(q.board) ?? [])]
                        .filter(([id]) => q.scope !== 'friends' || id === identity.playerId || friends.has(id))
                        .sort((a, b) => b[1] - a[1])
                        .map(([id, score], i) => ({
                        rank: i + 1,
                        score,
                        playerId: id,
                        isSelf: id === identity.playerId,
                    }));
                    const start = q.kind === 'top' ? 0 : Math.max(0, rows.findIndex((e) => e.isSelf) - Math.floor(q.limit / 2));
                    return ok({ entries: rows.slice(start, start + q.limit) });
                },
                'chat.send'(channel, body) {
                    const messages = chat.get(channel) ?? [];
                    const message = {
                        seq: messages.length + 1,
                        playerId: identity.playerId ?? '',
                        nickname: identity.profile?.nickname ?? 'Sim Player',
                        body,
                        sentAt: Date.now(),
                    };
                    messages.push(message);
                    chat.set(channel, messages);
                    for (const fn of listeners)
                        fn(channel, message);
                    return ok({ seq: message.seq, message });
                },
                'chat.history': (channel, o) => ok((chat.get(channel) ?? []).filter((m) => m.seq < (o.beforeSeq ?? Infinity)).slice(-o.limit)),
                'share.link': () => ok('opened'),
                'share.image': () => ok('opened'),
                'share.invite': () => ok(options.inviteCode ?? null),
                'share.launchParams': () => ok({ ...(options.launchParams ?? {}) }),
                'studio.openGame': (req) => {
                    sharedFlags.set(`studio_played_${req.gameId}`, String(Date.now()));
                    return ok({ gameId: req.gameId, method: 'openUrl' });
                },
                'studio.openMoreGames': (games) => games.length > 0
                    ? ok({ gameId: games[0].gameId, method: 'moreGamesModal' })
                    : fail('input.invalid', 'Empty game list'),
                'studio.getAuthorProfile': () => ok({ name: 'LumioGames', accountId: '354315184', fans: 196, canFollow: true }),
                'studio.getSharedFlag': (key) => ok(sharedFlags.get(key) ?? null),
                'studio.setSharedFlag': (key, value) => {
                    sharedFlags.set(key, value);
                    return ok(undefined);
                },
                'growth.checkTask': (kind) => ok({ completed: completedTasks.has(kind), verifiable: 'verified', available: true }),
                'growth.triggerTask': (kind) => {
                    completedTasks.add(kind);
                    return ok({ triggered: true, completed: true });
                },
                'community.link': (l) => ok({ action: l.action }),
                'ads.rewarded': () => ok('rewarded'),
                'ads.interstitial': () => ok('finished'),
                'ads.banner': () => ok(undefined),
                'friends.list': () => ok(options.friends ?? [{ playerId: 'simulated_friend', online: true }]),
                'friends.presence': () => ok(undefined),
                'revisit.check': () => ok(false),
                'revisit.open': () => ok(undefined),
                'shortcut.add': () => ok(undefined),
                'recordVideo.start': () => {
                    if (recording)
                        return fail('platform.error', 'Busy');
                    recording = true;
                    started = Date.now();
                    marks = [];
                    return ok(undefined);
                },
                'recordVideo.stop': () => {
                    if (!recording)
                        return fail('platform.error', 'No recording');
                    recording = false;
                    return ok({ id: String(++clip), durationMs: Date.now() - started, marks: [...marks] });
                },
                'recordVideo.share': (c) => (clip > 0 && c.id === String(clip) ? ok('opened') : fail('input.invalid')),
                'purchase.verifyOwnership': (id) => ok(!!id && (options.owned ?? []).includes(id)),
                'compliance.privacy': () => ok(undefined),
                'compliance.ageTip': () => ok(undefined),
                'compliance.healthTip': () => ok(undefined),
                'compliance.feedback': () => ok(undefined),
                'analytics.track': () => ok('queued'),
                'loading.ready': () => ok(undefined),
            };
            function injectFault(key) {
                const handle = handlers[key];
                if (!handle || !options.fault)
                    return;
                handlers[key] = ((...args) => {
                    const code = options.fault(key);
                    return code ? fail(code) : handle(...args);
                });
            }
            for (const key of Object.keys(handlers))
                injectFault(key);
            return {
                handlers,
                storageKind: 'memory',
                studio: {
                    platformKeys: ['sim', 'dev', 'bili-toy', 'web'],
                    catalogMode: 'bundled-only',
                    defaultGrowthTasks: ['follow_author', 'video_like', 'video_favorite', 'video_coin'],
                    accountId: '354315184',
                    allowRemoteCatalog: false,
                },
                resolveCommunity({ entry, target, hasFeedback }) {
                    if (entry === 'feedback' && hasFeedback)
                        return { state: 'available', action: 'feedback' };
                    if (target?.url)
                        return { state: 'available', action: 'openUrl' };
                    if (target?.qrImage)
                        return { state: 'available', action: 'showQr' };
                    return { state: 'not_wired', reason: 'Missing community URL' };
                },
                onMessage(fn) {
                    listeners.add(fn);
                    return () => {
                        listeners.delete(fn);
                    };
                },
                describe(f, q) {
                    if (f === 'leaderboard.query' && q && ((q.period ?? 'all') !== 'all' || q.cursor))
                        return { state: 'not_wired' };
                    if (!identity.signedIn &&
                        (f.startsWith('cloudSave.') ||
                            f.startsWith('achievements.') ||
                            f === 'leaderboard.submit' ||
                            f === 'profile'))
                        return { state: 'guest_restricted' };
                    if (f === 'profile' && !identity.profile)
                        return { state: 'need_consent' };
                },
            };
        },
    };
}
