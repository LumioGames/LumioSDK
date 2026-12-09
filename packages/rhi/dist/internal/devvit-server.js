import { snapshot } from '../reliability.js';
import { fail, mapError, ok } from '../result.js';
const periodKey = (period, now) => {
    const day = now.toISOString().slice(0, 10);
    if (period === 'day')
        return day;
    if (period === 'month')
        return day.slice(0, 7);
    if (period !== 'week')
        return 'all';
    const monday = new Date(now);
    monday.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
    return 'w' + monday.toISOString().slice(0, 10);
};
function segment(value) {
    if (typeof value !== 'string' || !value.length || value.length > 256)
        throw fail('input.invalid', 'Invalid Redis key');
    return encodeURIComponent(value);
}
async function readSlot(redis, key) {
    const raw = await redis.get(key);
    if (raw == null)
        return null;
    const row = JSON.parse(raw);
    if (!row ||
        !Number.isSafeInteger(row.revision) ||
        row.revision < 1 ||
        !Number.isFinite(row.updatedAt) ||
        !Object.hasOwn(row, 'value'))
        throw fail('input.invalid', 'Malformed Redis slot');
    return row;
}
// Always release WATCH, including validation failures and exceptions before EXEC.
async function watched(redis, keys, run) {
    const tx = await redis.watch(...keys);
    let phase = 'watch';
    try {
        return await run(async (queue) => {
            await tx.multi();
            phase = 'multi';
            await queue(tx);
            const replies = await tx.exec();
            phase = 'done';
            if (replies?.some((reply) => reply instanceof Error))
                throw new Error('Redis command failed');
            return !!replies?.length;
        });
    }
    finally {
        if (phase === 'multi')
            await tx.discard();
        else if (phase === 'watch')
            await tx.unwatch();
    }
}
/** Mount as POST /api/rhi in the Devvit server. The body never selects a user or a Flair template. */
export async function handleDevvitRequest(request, options) {
    try {
        if (!request || !Array.isArray(request.args))
            return fail('input.invalid');
        const { op, args } = request, { identity, redis } = options;
        const [id, value, expected] = args;
        const user = identity.signedIn ? identity.playerId : null;
        if (op === 'session')
            return ok({
                identity,
                flair: !!options.flairTemplates,
                canSetFlair: !!options.flairTemplates && !!options.setUserFlair,
            });
        const now = new Date();
        if (op === 'leaderboard.query') {
            const q = id;
            if (!q || q.kind !== 'top' || q.scope === 'friends' || q.cursor)
                return fail('platform.not_wired');
            if (!Number.isSafeInteger(q.limit) ||
                q.limit < 1 ||
                !['all', 'month', 'week', 'day'].includes(q.period ?? 'all'))
                return fail('input.invalid');
            const key = 'rhi:board:' + segment(q.board) + ':' + periodKey(q.period, now);
            const rows = await redis.zRange(key, 0, Math.min(100, q.limit) - 1, { by: 'rank', reverse: true });
            return ok({
                entries: rows.map((r, i) => ({
                    playerId: r.member,
                    rank: i + 1,
                    score: r.score,
                    isSelf: r.member === user,
                })),
            });
        }
        if (!user)
            return fail('user.guest');
        const prefix = 'rhi:user:' + segment(user) + ':';
        if (op === 'leaderboard.submit') {
            if (typeof value !== 'number' || !Number.isFinite(value))
                return fail('input.invalid');
            const keys = ['all', 'month', 'week', 'day'].map((period) => 'rhi:board:' + segment(id) + ':' + periodKey(period, now));
            return await watched(redis, keys, async (commit) => {
                const scores = await Promise.all(keys.map((k) => redis.zScore(k, user)));
                const writes = keys.filter((_, i) => scores[i] == null || value > scores[i]);
                if (writes.length &&
                    !(await commit(async (tx) => {
                        for (const k of writes)
                            await tx.zAdd(k, { member: user, score: value });
                    })))
                    return fail('account.conflict');
                return ok({
                    stored: Math.max(scores[0] ?? value, value),
                    improved: scores[0] == null || value > scores[0],
                });
            });
        }
        if (op === 'achievements.list' || op === 'achievements.unlock') {
            if (!options.flairTemplates)
                return fail('platform.not_wired');
            const key = prefix + 'flair';
            const unlocked = await redis.hGetAll(key);
            const active = await options.getUserFlairTemplateId?.();
            const has = (id) => Object.hasOwn(unlocked, id) || (!!active && options.flairTemplates[id] === active);
            if (op === 'achievements.list')
                return ok(Object.keys(options.flairTemplates).map((id) => ({ id, unlocked: has(id) })));
            if (!options.setUserFlair)
                return fail('platform.not_wired');
            if (typeof id !== 'string' || !Object.hasOwn(options.flairTemplates, id))
                return fail('input.invalid');
            if (has(id))
                return ok('already');
            await options.setUserFlair(options.flairTemplates[id]);
            await redis.hSet(key, { [id]: '1' });
            return ok('unlocked');
        }
        if (op.startsWith('storage.')) {
            const key = prefix + 'preference:' + segment(id);
            if (op === 'storage.get')
                return ok((await redis.get(key)) ?? null);
            if (op === 'storage.remove')
                await redis.del(key);
            else if (op === 'storage.set' && typeof value === 'string')
                await redis.set(key, value);
            else
                return fail('input.invalid');
            return ok(undefined);
        }
        const key = prefix + 'save:' + segment(id);
        if (op === 'cloudSave.read')
            return ok(await readSlot(redis, key));
        if (op !== 'cloudSave.write')
            return fail('platform.not_wired');
        if (expected !== null && (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0))
            return fail('input.invalid');
        const data = snapshot(value);
        if (!data.ok)
            return data;
        return await watched(redis, [key], async (commit) => {
            const row = await readSlot(redis, key);
            if ((row?.revision ?? null) !== expected)
                return ok({ conflict: row });
            const revision = (expected ?? 0) + 1;
            const saved = await commit(async (tx) => {
                await tx.set(key, JSON.stringify({ value: data.value, revision, updatedAt: now.getTime() }));
            });
            return saved ? ok({ revision }) : ok({ conflict: await readSlot(redis, key) });
        });
    }
    catch (e) {
        return mapError(e);
    }
}
