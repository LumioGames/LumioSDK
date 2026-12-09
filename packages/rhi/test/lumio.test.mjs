import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { ChatTimeline, createRhiHub } from '@lumiogames/rhi';
import { createLumioDriver } from '@lumiogames/rhi/drivers/lumio';
import { createLumioSimulator } from '@lumiogames/sdk/simulator';
import { connected, deferred, fixture, no, yes } from './lumio-fixture.mjs';

test('five simultaneous unlocks share one list flight and serialize with saves and score submits', async (t) => {
  const { hub, calls } = await connected(t);
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const results = await Promise.all([
    ...ids.map((id) => hub.achievements.unlock(id)),
    hub.achievements.unlock('a'),
    hub.achievements.list(),
    hub.achievements.list(),
    hub.leaderboard.submit('stats.gold', 0),
    hub.cloudSave.write('save', {}, null),
  ]);
  assert.equal(calls.list, 1);
  assert.deepEqual(calls.unlock, ids);
  assert.equal(calls.maxWrites, 1);
  assert(results.every((r) => r.ok));
  assert.equal(results[5].value, 'already');
  assert.deepEqual(
    (await hub.achievements.list()).value.map((a) => a.id),
    ids,
  );
});
test('409 retries use bounded exponential backoff and release the queue afterwards', async (t) => {
  const f = fixture();
  const delays = [];
  let attempts = 0;
  f.sdk.achievements.unlock = async () => (++attempts < 4 ? no('account.conflict') : yes({ unlockedAt: 1 }));
  const { hub } = await connected(t, f);
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (cb, ms, ...args) => {
    delays.push(ms);
    return timer(cb, 0, ...args);
  });
  assert.deepEqual(await hub.achievements.unlock('a'), yes('unlocked'));
  assert.deepEqual(delays, [25, 50, 100]);
  f.sdk.achievements.unlock = async () => {
    attempts++;
    return no('account.conflict');
  };
  assert.equal((await hub.achievements.unlock('b')).code, 'account.conflict');
  assert.equal(attempts, 8);
  assert.deepEqual(delays, [25, 50, 100, 25, 50, 100]);
  assert((await hub.leaderboard.submit('scores', -1)).ok);
});
test('failed initial list can be retried, already-unlocked medals never reissue', async (t) => {
  const f = fixture();
  f.state.unlocked.add('old');
  const list = f.sdk.achievements.list;
  f.sdk.achievements.list = async () => no('platform.timeout');
  const { hub } = await connected(t, f);
  assert.equal((await hub.achievements.unlock('new')).code, 'net.timeout');
  f.sdk.achievements.list = list;
  assert.deepEqual(await hub.achievements.reconcile(['old', 'new']), yes(['new', 'old']));
  assert.deepEqual(f.calls.unlock, ['new']);
});
test('boot reads account-local unlocked IDs and reports background reconciliation', async (t) => {
  const f = fixture();
  f.state.unlocked.add('old');
  const { hub } = await connected(
    t,
    f,
    {},
    { localUnlockedIds: (session) => (session.playerId === 'gp_1' ? ['old', 'lost', 'lost'] : []) },
  );
  assert((await hub.achievements.whenReconciled()).ok);
  assert.deepEqual(f.calls.unlock, ['lost']);
  assert.equal(f.calls.list, 1);
});
test('guest unlocks are delivered on login and failed pending writes stay with their account', async (t) => {
  const f = fixture();
  f.sdk.setSession({ signedIn: false });
  const { hub } = await connected(t, f);
  assert.equal((await hub.achievements.unlock('guest-medal')).code, 'user.guest');
  assert.equal(f.calls.list, 0);
  f.sdk.setSession({ signedIn: true });
  assert((await hub.achievements.whenReconciled()).ok);
  assert.deepEqual(f.calls.unlock, ['guest-medal']);
  const unlock = f.sdk.achievements.unlock;
  f.sdk.achievements.unlock = async () => no('platform.timeout');
  assert.equal((await hub.achievements.unlock('later')).code, 'net.timeout');
  f.sdk.achievements.unlock = unlock;
  const a = f.sdk.session.self;
  f.sdk.setSession({ self: { ...a, playerId: 'gp_b' } });
  await hub.achievements.whenReconciled();
  assert(!f.calls.unlock.includes('later'));
  f.sdk.setSession({ self: a });
  assert((await hub.achievements.whenReconciled()).ok);
  assert.deepEqual(f.calls.unlock, ['guest-medal', 'later']);
});
test('new empty cloud slot is null, and written empty objects and JSON null are real data', async (t) => {
  const { hub, sdk } = await connected(t);
  assert.deepEqual(await hub.cloudSave.read('a'), yes(null));
  sdk.save.read = async () => yes({ value: {}, revision: 0 });
  assert.deepEqual(await hub.cloudSave.read('b'), yes(null));
  for (const row of [
    { value: {}, revision: 1, updatedAt: 0 },
    { value: null, revision: 1, updatedAt: 0 },
    { value: [], revision: 0, updatedAt: 0 },
  ]) {
    sdk.save.read = async () => yes(row);
    assert.deepEqual(await hub.cloudSave.read('b'), yes(row));
  }
});
test('canonical equality and a successful intervening own write permit exactly one rebase', async (t) => {
  const f = fixture();
  f.state.revision = 3;
  f.state.slots.set('p', { a: 1, b: [false, null] });
  const { hub } = await connected(t, f);
  const read = await hub.cloudSave.read('p');
  assert.equal(read.value.revision, 3);
  await hub.leaderboard.submit('score', 1);
  f.state.slots.set('p', { b: [false, null], a: 1 });
  assert.deepEqual(await hub.cloudSave.write('p', { a: 2 }, 3), yes({ revision: 5 }));
  assert.deepEqual(
    f.calls.writes.map((c) => c.expectedRevision),
    [3, 4],
  );
});
test('empty-slot baseline survives the first achievement bump', async (t) => {
  const { hub, calls } = await connected(t);
  assert.deepEqual(await hub.cloudSave.read('progress'), yes(null));
  await hub.achievements.unlock('a');
  assert.deepEqual(await hub.cloudSave.write('progress', { level: 1 }, null), yes({ revision: 2 }));
  assert.deepEqual(
    calls.writes.map((c) => c.expectedRevision),
    [null, 1],
  );
});
test('different remote content, unobserved/equal external bumps and stale callers never rebase', async (t) => {
  const { hub, calls, state } = await connected(t);
  await hub.cloudSave.write('p', { local: 1 }, null);
  await hub.cloudSave.read('p');
  await hub.achievements.unlock('a');
  state.slots.set('p', { other: 9 });
  state.revision++;
  const result = await hub.cloudSave.write('p', { local: 2 }, 1);
  assert.deepEqual(result.value.conflict, { value: { other: 9 }, revision: 3, updatedAt: 123, writer: 'player' });
  assert.deepEqual(state.slots.get('p'), { other: 9 });
  await hub.cloudSave.read('p');
  state.revision++;
  assert('conflict' in (await hub.cloudSave.write('p', {}, 3)).value);
  await hub.cloudSave.read('p');
  await hub.leaderboard.submit('s', 2);
  assert('conflict' in (await hub.cloudSave.write('p', {}, 2)).value);
  assert.deepEqual(
    calls.writes.map((w) => w.expectedRevision),
    [null, 1, 3, 2],
  );
});
test('a second conflict during the one automatic retry is returned intact', async (t) => {
  const { hub, sdk } = await connected(t);
  await hub.cloudSave.read('p');
  await hub.achievements.unlock('one');
  const writes = [];
  const remote = { revision: 2, value: { device: 2 }, updatedAt: 99 };
  sdk.save.write = async (_slot, _value, { expectedRevision: rev }) => {
    writes.push(rev);
    return yes({ conflict: writes.length === 1 ? { revision: 1, value: {}, updatedAt: 0 } : remote });
  };
  assert.deepEqual(await hub.cloudSave.write('p', {}, null), yes({ conflict: remote }));
  assert.deepEqual(writes, [null, 1]);
});
test('coalescer snapshots mutable input and flushes latest dirty save with the acknowledged revision', async (t) => {
  const { hub, sdk } = await connected(t);
  const first = deferred(),
    calls = [];
  sdk.save.write = async (_, value, query) => {
    calls.push([value.n, query.expectedRevision]);
    return calls.length === 1 ? first.promise : yes({ revision: 2 });
  };
  const queue = hub.cloudSave.coalescer('p', null);
  const a = queue.enqueue({ n: 1 }),
    b = queue.enqueue({ n: 2 });
  const obj = { n: 3 },
    c = queue.enqueue(obj);
  obj.n = 9;
  await tick();
  assert.deepEqual(calls, [[1, null]]);
  first.resolve(yes({ revision: 1 }));
  assert.deepEqual(await Promise.all([a, b, c]), [yes({ revision: 1 }), yes({ revision: 2 }), yes({ revision: 2 })]);
  assert.deepEqual(calls, [
    [1, null],
    [3, 1],
  ]);
});
test('coalescer delivers a true conflict to all waiters and stays paused', async (t) => {
  const { hub, calls, state } = await connected(t);
  state.revision = 4;
  state.slots.set('p', false);
  const queue = hub.cloudSave.coalescer('p', 1);
  const [a, b] = await Promise.all([queue.enqueue(3), queue.enqueue(4)]);
  assert.equal(a.value.conflict.value, false);
  assert.deepEqual(await queue.enqueue(5), b);
  assert.equal(calls.writes.length, 1);
});
test('account switch fences queued writes, retries, baselines and old coalescers', async (t) => {
  const { hub, sdk, calls } = await connected(t);
  const hold = deferred(),
    entered = deferred();
  sdk.leaderboard.submit = () => {
    entered.resolve();
    return hold.promise;
  };
  const q = hub.cloudSave.coalescer('p', null);
  const running = hub.leaderboard.submit('s', 1);
  await entered.promise;
  const queued = hub.cloudSave.write('p', 1, null);
  sdk.setSession({ self: { ...sdk.session.self, playerId: 'gp_other' } });
  hold.resolve(yes({ stored: 1, improved: true }));
  assert.equal((await running).code, 'session.changed');
  assert.equal((await queued).code, 'session.changed');
  assert.equal((await q.enqueue(2)).code, 'session.changed');
  assert.equal(calls.writes.length, 0);
});
test('not_granted profile stays requestable, cache refreshes immediately, refusal and expiry revoke access', async (t) => {
  const { hub, sdk, calls } = await connected(t);
  assert.equal(hub.availability('profile'), 'need_consent');
  assert(!hub.canUse('profile') && hub.canRequest('profile'));
  assert.deepEqual(await hub.profile.requestProfile(), yes({ nickname: '云端昵称', avatarUrl: null }));
  assert.equal(hub.profile.get().nickname, '云端昵称');
  assert.equal(hub.availability('profile'), 'available');
  const top = await hub.leaderboard.query({ board: 'stats.s', limit: 2, kind: 'around' });
  assert.equal(top.value.entries[0].nickname, '云端昵称');
  assert.deepEqual(calls.players, [['gp_2']]);
  sdk.players.requestProfile = async () => yes({ ...sdk.session.self, profileGrant: 'denied' });
  assert.equal((await hub.profile.requestProfile()).code, 'platform.not_granted');
  assert.equal(hub.profile.get(), null);
  assert(hub.canRequest('profile') && !hub.canUse('profile'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  sdk.setSession({ self: { ...sdk.session.self, profileGrant: 'once' } });
  assert(hub.canUse('profile'));
  t.mock.timers.tick(6 * 3600 * 1000 + 1);
  assert.equal(hub.availability('profile'), 'need_consent');
  assert.equal(hub.profile.get(), null);
});
test('missing declaration stays distinct from missing avatar origin with an actual nickname grant', async (t) => {
  const { hub, sdk } = await connected(t);
  sdk.setSession({ capabilities: { ...sdk.session.capabilities, 'identity.profile': 'not_wired' } });
  assert.equal(hub.availability('profile'), 'not_wired');
  sdk.setSession({ self: { ...sdk.session.self, profileGrant: 'always' } });
  assert.equal(hub.profile.get().nickname, sdk.session.self.nickname);
  sdk.setSession({ capabilities: {} });
  assert.equal(hub.availability('profile'), 'not_wired');
});
test('platform language wins, live changes and dispose notifications reach the game once', async (t) => {
  const { hub, sdk, locales, sessions, disposed } = await connected(t, fixture(), {}, { fallbackLocale: 'de' });
  assert.equal(hub.locale, 'zh-CN');
  const seen = [],
    online = [];
  let releases = 0;
  hub.onLocaleChange((v) => seen.push(v));
  hub.onSessionChange((s) => online.push(s.connected));
  hub.onDisposed(() => releases++);
  locales.emit('en', 'ja');
  assert.equal(hub.locale, 'ja');
  sdk.dispose();
  hub.dispose();
  assert.deepEqual(seen, ['ja', 'de']);
  assert.deepEqual(online, [false]);
  assert.equal(releases, 1);
  assert.equal(hub.session.playerId, null);
  assert.equal(hub.describe('cloudSave.write').code, 'session.disposed');
  assert.equal(locales.size + sessions.size + disposed.size, 0);
});
test('guests can read leaderboard, preserve ranks, skip profile lookup and cannot submit', async (t) => {
  const f = fixture();
  f.sdk.setSession({ signedIn: false });
  const { hub } = await connected(t, f);
  const r = await hub.leaderboard.query({ board: 'score', kind: 'top', scope: 'global', period: 'all', limit: 10 });
  assert.equal(r.value.entries.length, 2);
  assert.equal(r.value.entries[0].nickname, undefined);
  assert.deepEqual(f.calls.players, []);
  assert.equal((await hub.leaderboard.submit('score', 3)).code, 'user.guest');
  assert.deepEqual(f.calls.boards, []);
  assert.equal(
    (await hub.leaderboard.query({ board: 'score', kind: 'top', scope: 'friends', limit: 10 })).code,
    'platform.not_wired',
  );
});
test('chat moderation and leaderboard throttling retain native diagnostics', async (t) => {
  const { hub, sdk } = await connected(t);
  for (const suffix of ['muted', 'content_rejected', 'unavailable']) {
    sdk.chat.send = async () => no('platform.chat.' + suffix);
    assert.equal((await hub.chat.send('global', 'test')).code, 'chat.' + suffix);
  }
  sdk.leaderboard.submit = async () => no('account.rate_limited', { retryAt: 123, retryable: true });
  const r = await hub.leaderboard.submit('score', 1);
  assert.equal(r.code, 'rate.limited');
  assert.equal(r.nativeCode, 'account.rate_limited');
  assert.equal(r.retryAt, 123);
});
test('acknowledgement has no fabricated nickname, same-seq server echo replaces it, subscriptions release', async (t) => {
  const { hub, messages, sdk } = await connected(t);
  const timeline = new ChatTimeline();
  const stop = hub.chat.onMessage((ch, m) => timeline.upsert(ch, m));
  assert.equal(messages.size, 1);
  assert.deepEqual(await hub.chat.send('global', 'text'), yes({ seq: 42 }));
  const echo = { seq: 42, playerId: 'gp_1', nickname: '真实昵称', body: 'text', sentAt: 3 };
  messages.emit('global', { ...echo, nickname: 'earlier' });
  messages.emit('global', echo);
  assert.deepEqual(timeline.list('global'), [echo]);
  sdk.chat.send = async () => yes({ seq: 42, message: echo });
  assert.deepEqual((await hub.chat.send('global', 'text')).value.message, echo);
  stop();
  assert.equal(messages.size, 0);
});
test('overlay, manual first-frame ready, shell hints, optional native analytics and download capability', async (t) => {
  const opts = [];
  const f = fixture();
  const { hub } = await connected(t, f, {
    connect: async (o) => {
      opts.push(o);
      return f.sdk;
    },
    nativeAnalytics: true,
  });
  assert.deepEqual(opts, [{ loading: 'manual' }]);
  assert.equal(f.calls.ready, 0);
  assert.deepEqual(await hub.loading.ready(), yes(undefined));
  assert.equal(f.calls.ready, 1);
  assert.deepEqual(await hub.share.shareLink(), yes('opened'));
  assert.deepEqual(await hub.compliance.feedback(), yes(undefined));
  assert.deepEqual(f.calls.overlays, ['share', 'report']);
  assert.deepEqual(await hub.analytics.track('start', { n: 1 }), yes('submitted'));
  assert.equal((await hub.analytics.track('', {})).code, 'input.invalid');
  assert.deepEqual(f.calls.analytics, [['start', { n: 1 }]]);
  assert.deepEqual(await hub.analytics.flush(), yes({ accepted: 1, dropped: 0 }));
  assert.deepEqual(hub.uiHints, {
    privacy: 'platform',
    shellControlsFullscreen: true,
    shellHandlesPrivacy: true,
    shellShowsHealthSplash: true,
    allowsDownloads: false,
    allowsPopups: false,
  });
  assert.equal((await hub.share.shareImage({ path: 'card.png' })).code, 'platform.not_wired');
  f.sdk.setSession({ capabilities: {} });
  assert.match(hub.describe('share.link').reason, /overlay.*lumio.json/);
  assert.equal((await hub.share.shareLink()).code, 'platform.not_wired');
});
test('failed handshake and remote disposal allow init on a fresh bridge', async () => {
  const a = fixture(),
    b = fixture();
  let n = 0;
  const hub = createRhiHub(
    createLumioDriver({
      connect: async () => {
        if (++n === 1) throw new Error('platform.not_ready');
        return n === 2 ? a.sdk : b.sdk;
      },
    }),
  );
  assert.equal((await hub.init()).code, 'platform.not_wired');
  assert((await hub.init()).ok);
  a.sdk.dispose();
  assert(!hub.session.connected);
  assert((await hub.init()).ok);
  assert(hub.session.connected);
  hub.dispose();
  assert(b.sdk.disposed);
});
test('real frozen 2.11.2 SDK facade accepts RHI reads, writes, conflict and query shapes', async (t) => {
  const sdk = await createLumioSimulator({ gameKey: 'g-abcdefghij', versionId: 'local' });
  const { hub } = await connected(t, fixture(), { connect: async () => sdk });
  assert.deepEqual(await hub.cloudSave.read('progress'), yes(null));
  const written = await hub.cloudSave.write('progress', { gold: 1 }, null);
  assert.equal(written.value.revision, 1);
  assert.equal((await hub.cloudSave.write('progress', { gold: 0 }, null)).value.conflict.value.gold, 1);
  assert((await hub.leaderboard.submit('stats.bestScore', 23)).ok);
  assert.equal(
    (await hub.leaderboard.query({ board: 'stats.bestScore', kind: 'top', limit: 5 })).value.entries[0].score,
    23,
  );
});

test('a startup deadline releases the late SDK and never changes interactive RPC budgets', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(),
    late = deferred(),
    entered = deferred();
  const hub = createRhiHub(
    createLumioDriver({
      connectTimeoutMs: 250,
      connect: (options) => {
        assert.deepEqual(options, { loading: 'manual' });
        entered.resolve();
        return late.promise;
      },
    }),
  );
  const pending = hub.init();
  await entered.promise;
  t.mock.timers.tick(250);
  assert.equal((await pending).code, 'net.timeout');
  assert(!hub.session.connected);
  late.resolve(f.sdk);
  await Promise.resolve();
  assert(f.sdk.disposed);
});
test('an explicit non-interactive refresh replaces the cached self nickname and revocation clears it', async (t) => {
  const { hub, sdk, calls } = await connected(t);
  await hub.profile.requestProfile();
  sdk.players.get = async (ids) => yes([{ ...sdk.session.self, playerId: ids[0], nickname: '更新的昵称' }]);
  assert.equal((await hub.profile.refresh()).value.nickname, '更新的昵称');
  assert.equal(hub.profile.get().nickname, '更新的昵称');
  sdk.players.requestProfile = async () => no('platform.not_granted');
  assert.equal((await hub.profile.requestProfile()).code, 'platform.not_granted');
  assert.equal(hub.profile.get(), null);
  assert.equal(hub.availability('profile'), 'need_consent');
  assert.equal(calls.profile, 1);
});
test('failed or old player writes provide no evidence for rebasing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const { hub, sdk, state, calls } = await connected(t);
  await hub.cloudSave.read('p');
  sdk.leaderboard.submit = async () => no('account.rate_limited');
  await hub.leaderboard.submit('s', 1);
  state.revision++;
  assert('conflict' in (await hub.cloudSave.write('p', { v: 1 }, null)).value);
  const baseline = (await hub.cloudSave.read('p')).value;
  await hub.achievements.unlock('new');
  t.mock.timers.tick(31_000);
  assert('conflict' in (await hub.cloudSave.write('p', { v: 2 }, baseline.revision)).value);
  assert.deepEqual(
    calls.writes.map((w) => w.expectedRevision),
    [null, 1],
  );
});
