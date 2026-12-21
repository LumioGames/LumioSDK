import { connectLumioFromLaunch } from '@lumiogames/sdk';
import { embeddedHints, } from '../contract.js';
import { browserRuntime } from '../internal/browser-runtime.js';
import { shellPrivacy } from '../internal/privacy.js';
import { browserStorage, browserStorageKind } from '../internal/local.js';
import { allowsDownload, downloadHandler } from '../internal/download.js';
import { clipboard, inviteFrom } from '../internal/share.js';
import { isValidHttpUrl } from '../internal/community.js';
import { readSearchParams } from '../internal/studio.js';
import { canonicalJson } from '../reliability.js';
import { fail, fromNative, ok } from '../result.js';
const capabilities = {
    profile: 'identity.profile',
    'profile.refresh': 'identity.basic',
    'cloudSave.read': 'save',
    'cloudSave.write': 'save',
    'achievements.list': 'achievement',
    'achievements.unlock': 'achievement',
    'leaderboard.submit': 'leaderboard',
    'leaderboard.query': 'leaderboard',
    'chat.history': 'chat.game',
    'chat.send': 'chat.game',
    'chat.onMessage': 'chat.game',
    'share.link': 'overlay',
    'compliance.feedback': 'overlay',
    'analytics.track': 'analytics',
    'analytics.flush': 'analytics',
};
const publicReads = new Set([
    'leaderboard.query',
    'share.link',
    'compliance.feedback',
    'analytics.track',
    'analytics.flush',
]);
const profileOf = (p) => ({ nickname: p.nickname, avatarUrl: p.avatar?.url || null });
const emptySlot = (s) => s.revision === 0 && (s.updatedAt === 0 || s.updatedAt === undefined) && canonicalJson(s.value) === '{}';
function newAccount() {
    return { slots: new Map(), writes: 0, lastWriteAt: 0 };
}
const ONCE_MS = 6 * 60 * 60 * 1000;
function openBridge(ctx, options, manual) {
    const ms = options.connectTimeoutMs;
    if (ms !== undefined && (!Number.isSafeInteger(ms) || ms <= 0 || ms > 2147483647))
        throw new Error('platform.invalid_input');
    return new Promise((resolve, reject) => {
        let finished = false;
        let timeout;
        const finish = () => {
            finished = true;
            clearTimeout(timeout);
            ctx.signal.removeEventListener('abort', cancel);
        };
        const failed = (error) => {
            if (!finished) {
                finish();
                reject(error);
            }
        };
        const cancel = () => failed(new Error('platform.bridge_disposed'));
        if (ctx.signal.aborted) {
            cancel();
            return;
        }
        ctx.signal.addEventListener('abort', cancel, { once: true });
        if (ms !== undefined)
            timeout = setTimeout(() => failed(new Error('platform.timeout')), ms);
        try {
            const opening = (options.connect ?? connectLumioFromLaunch)(manual ? { loading: 'manual' } : {});
            opening.then((sdk) => {
                if (finished) {
                    sdk.dispose();
                    return;
                }
                finish();
                resolve(sdk);
            }, failed);
        }
        catch (error) {
            failed(error);
        }
    });
}
export function createLumioDriver(options = {}) {
    const win = options.window ?? globalThis.window;
    const downloads = options.allowsDownloads !== false && allowsDownload(win, options.allowsDownloads ?? !!win);
    return {
        id: 'lumio',
        privacyPolicy: shellPrivacy,
        exclusive: true,
        uiHints: {
            ...embeddedHints,
            shellShowsHealthSplash: true,
            shellHandlesPrivacy: true,
            allowsDownloads: downloads,
        },
        async connect(ctx) {
            const loading = options.loading ?? 'manual';
            const sdk = await openBridge(ctx, options, loading === 'manual');
            ctx.onCleanup(() => sdk.dispose());
            if (sdk.disposed || ctx.signal.aborted)
                throw new Error('platform.bridge_disposed');
            const runtime = browserRuntime(ctx, {
                window: win,
                locale: () => sdk.session.gameLocale || sdk.session.locale,
                fullscreen: false,
            });
            if (options.onMuteChange)
                ctx.onCleanup(options.onMuteChange((muted) => ctx.setMuted(muted)));
            let account = newAccount();
            let session = sdk.session;
            let expiry;
            let expiredOnce = false;
            const hasGrant = () => !!session.capabilities['identity.profile'] &&
                !expiredOnce &&
                (session.self.profileGrant === 'always' ||
                    session.self.profileGrant === 'once' ||
                    (session.self.profileGrant === undefined && session.capabilities['identity.profile'] === 'available'));
            function publish() {
                ctx.setSession({
                    signedIn: session.signedIn,
                    playerId: session.self.playerId,
                    profile: session.signedIn && hasGrant() ? profileOf(session.self) : null,
                });
            }
            function syncLocale(value) {
                const language = value || win?.navigator?.language;
                ctx.setLocale(language);
                if (language && win?.document?.documentElement)
                    win.document.documentElement.lang = language.replace(/_/g, '-');
            }
            function apply(next, freshGrant = false) {
                const switched = session.self.playerId !== next.self.playerId || session.signedIn !== next.signedIn;
                if (switched)
                    account = newAccount();
                if (switched || freshGrant || next.self.profileGrant !== 'once') {
                    clearTimeout(expiry);
                    expiry = undefined;
                    expiredOnce = false;
                }
                session = next;
                if (next.self.profileGrant === 'once' && !expiry && !expiredOnce) {
                    expiry = setTimeout(() => {
                        expiredOnce = true;
                        publish();
                    }, ONCE_MS);
                    expiry.unref?.();
                }
                syncLocale(next.gameLocale || next.locale);
                publish();
            }
            apply(session);
            ctx.onCleanup(() => clearTimeout(expiry));
            ctx.onCleanup(sdk.onSessionChange((next) => apply(next)));
            ctx.onCleanup(sdk.onLocaleChange((locale, gameLocale) => {
                session = { ...session, locale, gameLocale };
                syncLocale(gameLocale || locale);
            }));
            ctx.onCleanup(sdk.onDisposed(ctx.disconnected));
            function describe(feature, q) {
                if (feature === 'leaderboard.query' && q && (q.scope === 'friends' || (q.period ?? 'all') !== 'all'))
                    return { state: 'not_wired' };
                if (feature === 'share.image')
                    return { state: 'not_wired', reason: 'Shell exposes a share panel and no image export receipt' };
                if (feature === 'loading.ready' && loading !== 'manual')
                    return { state: 'off', reason: 'Automatic loading' };
                if ((feature === 'analytics.track' || feature === 'analytics.flush') && !options.nativeAnalytics)
                    return { state: 'off', reason: 'Native analytics disabled' };
                const key = capabilities[feature];
                if (!key)
                    return undefined;
                const raw = session.capabilities[key];
                if (raw === undefined)
                    return { state: 'not_wired', reason: 'Declare ' + key + ' in lumio.json' };
                if (!session.signedIn && !publicReads.has(feature))
                    return { state: 'guest_restricted' };
                if (feature === 'profile') {
                    if (hasGrant())
                        return { state: 'available' };
                    if (raw !== 'not_wired')
                        return { state: 'need_consent' };
                }
                if (raw === 'not_granted')
                    return { state: 'off', code: 'platform.not_granted', reason: key };
                return { state: raw, reason: raw === 'not_wired' ? key : undefined };
            }
            function markWrite(owner) {
                owner.writes++;
                owner.lastWriteAt = Date.now();
            }
            const copy = clipboard(win?.navigator ?? globalThis.navigator, win?.document, options.manualCopy);
            return {
                describe,
                community: copy
                    ? {
                        copyUrl: async (link) => {
                            await copy(link.url);
                            return ok(undefined);
                        },
                    }
                    : undefined,
                storageKind: browserStorageKind(win),
                onMessage: (fn) => sdk.chat.onMessage(fn),
                studio: {
                    platformKeys: ['lumio'],
                    catalogMode: 'remote-with-fallback',
                    defaultGrowthTasks: ['community_post', 'share_challenge'],
                    allowRemoteCatalog: true,
                },
                handlers: {
                    ...runtime,
                    ...browserStorage(win),
                    'media.saveImage': downloads ? downloadHandler(win, options.saveImage) : undefined,
                    async profile() {
                        const owner = account;
                        const r = fromNative(await sdk.players.requestProfile());
                        if (owner !== account || ctx.signal.aborted)
                            return fail('session.changed');
                        if (!r.ok) {
                            if (r.code === 'platform.not_granted')
                                apply({ ...session, self: { ...session.self, profileGrant: 'denied' } });
                            return r;
                        }
                        apply({ ...session, self: r.value }, true);
                        if (!hasGrant())
                            return fail('platform.not_granted', r.value.profileGrant ?? 'Unconfirmed profile grant');
                        return ok(profileOf(r.value));
                    },
                    async 'profile.refresh'() {
                        const owner = account;
                        const r = fromNative(await sdk.players.get([session.self.playerId]));
                        if (owner !== account || ctx.signal.aborted)
                            return fail('session.changed');
                        if (!r.ok)
                            return r;
                        const self = r.value.find((p) => p.playerId === session.self.playerId);
                        if (!self)
                            return fail('platform.error', 'Missing player projection');
                        apply({ ...session, self });
                        return ok(hasGrant() ? profileOf(self) : null);
                    },
                    async 'cloudSave.read'(slot) {
                        const owner = account;
                        const r = fromNative(await sdk.save.read(slot));
                        if (!r.ok)
                            return r;
                        const value = r.value && !emptySlot(r.value) ? r.value : null;
                        owner.slots.set(slot, {
                            revision: value?.revision ?? null,
                            contents: canonicalJson(r.value ? r.value.value : {}),
                            writes: owner.writes,
                        });
                        return ok(value);
                    },
                    async 'cloudSave.write'(slot, value, expectedRevision) {
                        const owner = account;
                        const base = owner.slots.get(slot);
                        const write = async (revision) => fromNative(await sdk.save.write(slot, value, { expectedRevision: revision }));
                        let r = await write(expectedRevision);
                        if (owner !== account || ctx.signal.aborted)
                            return fail('session.changed');
                        if (r.ok && 'conflict' in r.value) {
                            const remote = r.value.conflict;
                            if (remote &&
                                base &&
                                base.revision === expectedRevision &&
                                remote.revision > (expectedRevision ?? 0) &&
                                owner.writes > base.writes &&
                                Date.now() - owner.lastWriteAt <= 30_000 &&
                                canonicalJson(remote.value) === base.contents) {
                                r = await write(remote.revision);
                            }
                        }
                        if (owner !== account || ctx.signal.aborted)
                            return fail('session.changed');
                        if (r.ok) {
                            if ('conflict' in r.value)
                                owner.slots.delete(slot);
                            else {
                                markWrite(owner);
                                owner.slots.set(slot, {
                                    revision: r.value.revision,
                                    contents: canonicalJson(value),
                                    writes: owner.writes,
                                });
                            }
                        }
                        return r;
                    },
                    async 'achievements.list'() {
                        const r = fromNative(await sdk.achievements.list());
                        return r.ok
                            ? ok(r.value.map((a) => ({
                                id: a.achievement,
                                unlocked: a.unlockedAt !== null,
                                unlockedAt: a.unlockedAt ?? undefined,
                            })))
                            : r;
                    },
                    async 'achievements.unlock'(id) {
                        const owner = account;
                        const r = fromNative(await sdk.achievements.unlock(id));
                        if (!r.ok)
                            return r;
                        markWrite(owner);
                        return ok('unlocked');
                    },
                    async 'leaderboard.submit'(board, score) {
                        const owner = account;
                        const r = fromNative(await sdk.leaderboard.submit(board, score));
                        if (r.ok)
                            markWrite(owner);
                        return r;
                    },
                    async 'leaderboard.query'(q) {
                        if ((q.scope ?? 'global') !== 'global' || (q.period ?? 'all') !== 'all')
                            return fail('platform.not_wired', 'Board scope/period');
                        const owner = account;
                        const r = fromNative(await sdk.leaderboard.query(q.board, {
                            kind: q.kind,
                            limit: q.limit,
                            ...(q.cursor !== undefined && { cursor: q.cursor }),
                        }));
                        if (!r.ok)
                            return r;
                        const names = new Map();
                        if (session.signedIn && owner === account && session.capabilities['identity.basic'] === 'available') {
                            // Per-query names avoid stale grants. Guests never enter the authenticated projection route.
                            const ids = [
                                ...new Set(r.value.entries.map((e) => e.playerId).filter((id) => id !== session.self.playerId)),
                            ];
                            for (let i = 0; i < ids.length && owner === account && !ctx.signal.aborted; i += 50) {
                                const players = await sdk.players.get(ids.slice(i, i + 50)).catch(() => null);
                                if (players?.ok)
                                    for (const p of players.value)
                                        names.set(p.playerId, p.nickname);
                            }
                            if (hasGrant())
                                names.set(session.self.playerId, session.self.nickname);
                        }
                        return ok({
                            ...r.value,
                            entries: r.value.entries.map((e) => ({ ...e, nickname: names.get(e.playerId) })),
                        });
                    },
                    async 'chat.send'(channel, text) {
                        const r = fromNative(await sdk.chat.send(channel, text));
                        if (!r.ok)
                            return r;
                        // The frozen bridge acknowledges seq. Some shells also attach the authoritative message.
                        const ack = r.value;
                        return ok(ack);
                    },
                    'chat.history': async (channel, query) => fromNative(await sdk.chat.history(channel, {
                        limit: query.limit,
                        ...(query.beforeSeq !== undefined && { beforeSeq: query.beforeSeq }),
                    })),
                    async 'share.link'() {
                        const r = fromNative(await sdk.overlay.open('share'));
                        return r.ok && r.value.opened
                            ? ok('opened')
                            : r.ok
                                ? fail('platform.error', 'Share panel did not open')
                                : r;
                    },
                    'share.invite': () => ok(options.inviteCode?.() ??
                        inviteFrom((k) => new URLSearchParams(win?.location.search).get(k), options.inviteParam)),
                    'share.launchParams': () => ok(readSearchParams(win?.location.search)),
                    'studio.openGame': async (req) => {
                        const url = req.target.url ?? (req.target.gameId ? `https://lumio.games/games/${encodeURIComponent(req.target.gameId)}` : undefined);
                        if (!isValidHttpUrl(url))
                            return fail('input.invalid', 'Missing Lumio game URL');
                        if (copy) {
                            try {
                                await copy(url);
                                return ok({ gameId: req.gameId, method: 'copyUrl' });
                            }
                            catch {
                                // fall through
                            }
                        }
                        return fail('platform.not_wired', 'No Lumio jump transport');
                    },
                    async 'compliance.feedback'() {
                        const r = fromNative(await sdk.overlay.open('report'));
                        return r.ok && r.value.opened ? ok(undefined) : r.ok ? fail('platform.error') : r;
                    },
                    'analytics.track': (event) => {
                        const props = Object.values(event.props ?? {});
                        if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(event.name) ||
                            props.length > 32 ||
                            props.some((v) => typeof v === 'string'
                                ? v.length > 64
                                : typeof v === 'number'
                                    ? !Number.isFinite(v)
                                    : typeof v !== 'boolean'))
                            return fail('input.invalid', 'Event exceeds native analytics limits');
                        sdk.analytics.track(event.name, event.props);
                        return ok('submitted');
                    },
                    'analytics.flush': async () => fromNative(await sdk.analytics.flush()),
                    async 'loading.ready'() {
                        const r = fromNative(await sdk.loading.ready());
                        return r.ok ? ok(undefined) : r;
                    },
                },
            };
        },
    };
}
