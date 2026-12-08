import { embeddedHints } from '../contract.js';
import { storageHandlers } from '../internal/storage.js';
import { fail, mapError, ok } from '../result.js';
const gateway = 'https://www.newgrounds.io/gateway_v3.php';
function numeric(id) {
    return /^\d+$/.test(id) && Number.isSafeInteger(Number(id));
}
export function createNewgroundsDriver(options) {
    return {
        id: 'newgrounds',
        uiHints: embeddedHints,
        async connect(ctx) {
            if (!options.appId)
                throw new Error('platform.not_wired');
            const fetch = options.fetch ?? globalThis.fetch;
            const sessionId = options.sessionId ?? new URLSearchParams(globalThis.location?.search).get('ngio_session_id');
            async function call(component, parameters) {
                const request = {
                    app_id: options.appId,
                    ...(sessionId && { session_id: sessionId }),
                    execute: { component, parameters },
                };
                let res;
                try {
                    res = await fetch(gateway, {
                        method: 'POST',
                        body: new URLSearchParams({ request: JSON.stringify(request) }),
                        signal: ctx.nativeSignal,
                    });
                }
                catch (e) {
                    return fail('net.offline', String(e));
                }
                if (!res.ok)
                    return mapError({ status: res.status });
                const body = (await res.json());
                const data = body.result?.data;
                if (!body.success || !data?.success)
                    return mapError(data?.error ?? body.error ?? { message: 'Invalid component response' });
                return ok(data);
            }
            let user;
            if (sessionId) {
                const checked = await call('App.checkSession', {});
                if (!checked.ok)
                    throw Object.assign(new Error(checked.detail), { code: checked.nativeCode ?? checked.code });
                const session = checked.value.session;
                if (!session?.expired)
                    user = session?.user;
            }
            ctx.setSession({
                signedIn: !!user,
                playerId: user ? String(user.id) : null,
                profile: user ? { nickname: user.name, avatarUrl: null } : null,
            });
            const unwrap = (r) => {
                if (!r.ok)
                    throw Object.assign(new Error(r.detail), { code: r.nativeCode ?? r.code });
                return r.value;
            };
            const handlers = {
                ...storageHandlers(ctx, {
                    async get(slot) {
                        if (!numeric(slot))
                            throw new Error('platform.invalid_input');
                        const data = unwrap(await call('CloudSave.loadSlot', { id: Number(slot) }));
                        if (!data.slot)
                            throw new Error('Missing cloud slot');
                        if (!data.slot.url)
                            return null;
                        const content = await fetch(data.slot.url, { signal: ctx.nativeSignal });
                        if (!content.ok)
                            throw Object.assign(new Error('Slot download'), { status: content.status });
                        return content.text();
                    },
                    async set(slot, data) {
                        unwrap(await call('CloudSave.setData', { id: Number(slot), data }));
                    },
                }),
                profile: () => (user ? ok({ nickname: user.name, avatarUrl: null }) : fail('user.guest')),
                async 'achievements.list'() {
                    const r = await call('Medal.getList', {});
                    if (!r.ok)
                        return r;
                    if (!r.value.medals)
                        return fail('platform.error', 'Missing medals');
                    return ok(r.value.medals.map((m) => ({ id: String(m.id), unlocked: m.unlocked })));
                },
                async 'achievements.unlock'(id) {
                    if (!numeric(id))
                        return fail('input.invalid', 'Numeric medal ID required');
                    const r = await call('Medal.unlock', { id: Number(id) });
                    return r.ok ? ok('unlocked') : r;
                },
                async 'leaderboard.submit'(board, value) {
                    if (!numeric(board))
                        return fail('input.invalid', 'Numeric scoreboard ID required');
                    const r = await call('ScoreBoard.postScore', { id: Number(board), value });
                    return r.ok ? ok({}) : r;
                },
                async 'leaderboard.query'(q) {
                    if (!numeric(q.board))
                        return fail('input.invalid', 'Numeric scoreboard ID required');
                    if (q.kind === 'around' || q.scope === 'friends' || q.cursor)
                        return fail('platform.not_wired');
                    const period = { all: 'A', day: 'D', week: 'W', month: 'M' }[q.period ?? 'all'];
                    const r = await call('ScoreBoard.getScores', {
                        id: Number(q.board),
                        period,
                        limit: Math.min(q.limit, 100),
                    });
                    if (!r.ok)
                        return r;
                    if (!r.value.scores)
                        return fail('platform.error', 'Missing scoreboard');
                    return ok({
                        entries: r.value.scores.map((s, i) => ({
                            rank: i + 1,
                            score: s.value,
                            playerId: String(s.user.id),
                            nickname: s.user.name,
                            isSelf: user?.id === s.user.id,
                        })),
                    });
                },
            };
            return {
                handlers,
                describe: (f) => !user && f !== 'leaderboard.query' && Object.hasOwn(handlers, f)
                    ? { state: 'guest_restricted' }
                    : undefined,
            };
        },
    };
}
