import test from 'node:test';
import assert from 'node:assert/strict';
import { composeDrivers, ok } from '@lumiogames/rhi';
import { createRedditDevvitDriver, handleDevvitRequest } from '@lumiogames/rhi/drivers/reddit-devvit';
import { start, query } from './runtime-fixture.mjs';

function redisFixture() {
  const values = new Map(),
    boards = new Map(),
    hashes = new Map(),
    versions = new Map();
  const version = (k) => versions.get(k) ?? 0;
  const redis = {
    get: async (k) => values.get(k),
    set: async (k, v) => {
      values.set(k, v);
      versions.set(k, version(k) + 1);
    },
    del: async (k) => values.delete(k),
    hGetAll: async (k) => hashes.get(k) ?? {},
    hSet: async (k, fields) => hashes.set(k, { ...hashes.get(k), ...fields }),
    zScore: async (k, id) => boards.get(k)?.get(id),
    zRange: async (k, start, end, sort) => {
      assert.deepEqual(sort, { by: 'rank', reverse: true });
      return [...(boards.get(k) ?? [])]
        .map(([member, score]) => ({ member, score }))
        .sort((a, b) => b.score - a.score)
        .slice(start, end + 1);
    },
    watch: async (...keys) => {
      const before = keys.map(version),
        cmd = [];
      let phase = 'watch';
      return {
        multi: async () => {
          assert.equal(phase, 'watch');
          phase = 'multi';
        },
        set: async (k, v) => cmd.push(() => redis.set(k, v)),
        zAdd: async (k, { member, score }) =>
          cmd.push(() => {
            if (!boards.has(k)) boards.set(k, new Map());
            boards.get(k).set(member, score);
            versions.set(k, version(k) + 1);
          }),
        exec: async () => {
          assert.equal(phase, 'multi');
          phase = 'done';
          if (keys.some((k, i) => version(k) !== before[i])) return null;
          return Promise.all(cmd.map((fn) => fn()));
        },
        unwatch: async () => {
          assert.equal(phase, 'watch');
          phase = 'done';
        },
        discard: async () => {
          assert.equal(phase, 'multi');
          phase = 'done';
        },
      };
    },
  };
  return { redis, values, boards };
}
const identity = (id) => ({
  signedIn: !!id,
  playerId: id,
  profile: id ? { nickname: id, avatarUrl: null } : null,
});
test('Devvit Redis WATCH prevents concurrent overwrite; account preferences, period boards and Flair derive from server context', async (t) => {
  const { redis, boards } = redisFixture(),
    flairs = [];
  const server = (id) => (req) =>
    handleDevvitRequest(req, {
      redis,
      identity: identity(id),
      flairTemplates: { a: 'template-id' },
      setUserFlair: async (f) => flairs.push(f),
    });
  const a = await start(t, createRedditDevvitDriver({ request: server('A') })),
    b = await start(t, createRedditDevvitDriver({ request: server('B') }));
  assert.equal(a.availability('profile'), 'available');
  assert.equal(a.profile.get().nickname, 'A');
  assert.equal(a.storage.kind, 'account');
  await a.preferences.set('sound', false);
  assert.deepEqual(await b.preferences.get('sound'), ok(null));
  const result = await Promise.all(
    [1, 2].map((v) => server('A')({ op: 'cloudSave.write', args: ['s', v, null], user: 'B' })),
  );
  assert.equal(result.filter((r) => r.ok && r.value.revision === 1).length, 1);
  const conflict = result.find((r) => r.value.conflict);
  assert.equal(conflict.value.conflict.revision, 1);
  assert.deepEqual(await b.cloudSave.read('s'), ok(null));
  const loaded = await a.cloudSave.read('s');
  assert.deepEqual(loaded.value, conflict.value.conflict);
  assert.deepEqual(await a.leaderboard.submit('1', 3), ok({ stored: 3, improved: true }));
  assert.deepEqual(await a.leaderboard.submit('1', 2), ok({ stored: 3, improved: false }));
  await b.leaderboard.submit('1', 8);
  assert.equal(boards.size, 4);
  const page = (await a.leaderboard.query({ ...query, period: 'day' })).value;
  assert.deepEqual(
    page.entries.map((e) => [e.rank, e.score, e.isSelf]),
    [
      [1, 8, false],
      [2, 3, true],
    ],
  );
  assert.deepEqual(await a.achievements.unlock('a'), ok('unlocked'));
  assert.deepEqual(await a.achievements.unlock('a'), ok('already'));
  assert.deepEqual(flairs, ['template-id']);
  assert.equal((await b.achievements.list()).value[0].unlocked, false);
  const current = await handleDevvitRequest(
    { op: 'achievements.list', args: [] },
    {
      redis,
      identity: identity('B'),
      flairTemplates: { v: 'from-reddit' },
      getUserFlairTemplateId: async () => 'from-reddit',
    },
  );
  assert.deepEqual(current, ok([{ id: 'v', unlocked: true }]));
  assert.equal((await server('A')({ op: 'achievements.unlock', args: ['not-allowed'] })).code, 'input.invalid');
});
test('guest uses memory and same-origin Devvit API only, site navigation and Journeys respect platform receipts', async (t) => {
  const calls = [],
    local = [],
    api = [];
  let status = 'JOURNEY_RECEIPT_VALID';
  const { redis } = redisFixture();
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    api.push(url);
    assert.equal(url, '/api/rhi');
    assert.equal(o.mode, 'same-origin');
    assert.equal(o.redirect, 'error');
    return Response.json(await handleDevvitRequest(JSON.parse(o.body), { redis, identity: identity(null) }));
  });
  const telemetry = {
    appReady: async () => ({ receipt: { status } }),
    progress: async (p) => {
      calls.push(p);
      return { receipt: { status } };
    },
  };
  const driver = createRedditDevvitDriver({
    navigateTo: async (u) => local.push(u),
    showForm: async () => local.push('form'),
    telemetry,
  });
  const h = await start(t, composeDrivers(driver, { connect: () => assert.fail() }), {
    analytics: () => assert.fail(),
    community: { openUrl: () => assert.fail() },
  });
  assert.equal(h.storage.kind, 'memory');
  assert.equal((await h.cloudSave.write('p', 0, null)).code, 'user.guest');
  await h.storage.set('local', '');
  assert.deepEqual(await h.storage.get('local'), ok(''));
  assert(!h.canUse('media.saveImage'));
  assert.equal(
    (await h.community.openLink({ action: 'openUrl', url: 'https://other.example/' })).code,
    'platform.not_granted',
  );
  assert((await h.community.openLink({ action: 'openUrl', url: '/r/Devvit' })).ok);
  assert((await h.compliance.feedback()).ok);
  assert.deepEqual(local, ['https://www.reddit.com/r/Devvit', 'form']);
  assert.deepEqual(await h.analytics.track('App.Ready'), ok('delivered'));
  assert.equal((await h.analytics.track('Journey.Progress', { progress: 2 })).code, 'input.invalid');
  status = 'JOURNEY_RECEIPT_DENIED_RATE_LIMITED';
  assert.equal((await h.analytics.track('Journey.Progress', { progress: 0.25 })).code, 'rate.limited');
  assert.deepEqual(calls, [{ progress: 0.25 }]);
  assert.deepEqual(api, ['/api/rhi']);
});
