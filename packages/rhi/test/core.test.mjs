import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalJson,
  ChatDraft,
  ChatTimeline,
  createRhiHub,
  embeddedHints,
  fail,
  mapError,
  ok,
  SaveCoalescer,
  SerialQueue,
} from '@lumiogames/rhi';
import { createSimDriver } from '@lumiogames/rhi/drivers/sim';

test('six capability states distinguish consent, guest, disabled, disconnected and pending', async () => {
  const driver = createSimDriver();
  const hub = createRhiHub(driver, { disabled: ['ads.rewarded'] });
  assert.equal(hub.availability('profile'), 'pending');
  assert.equal((await hub.profile.requestProfile()).code, 'feature.pending');
  assert.deepEqual(await hub.init(), ok(undefined));
  assert.equal(hub.availability('profile'), 'need_consent');
  assert(!hub.canUse('profile') && hub.canRequest('profile'));
  assert((await hub.profile.requestProfile()).ok);
  assert.equal(hub.availability('profile'), 'available');
  assert.equal(hub.availability('leaderboard.openView'), 'not_wired');
  assert.equal((await hub.leaderboard.openView({})).code, 'platform.not_wired');
  assert.equal(hub.availability('ads.rewarded'), 'off');
  assert.equal((await hub.ads.rewarded()).code, 'feature.off');
  driver.setSession({ signedIn: false, playerId: null });
  assert.equal(hub.availability('profile'), 'guest_restricted');
  assert(!hub.canRequest('profile'));
  hub.dispose();
  assert(!hub.session.connected);
});
test('stable error codes preserve retry guidance including distinct bridge budgets', () => {
  for (const [raw, code] of Object.entries({
    'account.rate_limited': 'rate.limited',
    'platform.chat.muted': 'chat.muted',
    'platform.chat.unavailable': 'chat.unavailable',
    'platform.chat.content_rejected': 'chat.content_rejected',
    'platform.not_granted': 'platform.not_granted',
    'platform.bridge_disposed': 'session.disposed',
    'platform.not_signed_in': 'user.guest',
    409: 'account.conflict',
    429: 'rate.limited',
    unknown: 'platform.error',
  })) {
    const r = mapError({ code: raw, retryAt: 12345, clientAction: 'retry', retryable: true });
    assert.equal(r.code, code);
    assert.equal(r.nativeCode, raw);
    assert.equal(r.retryAt, 12345);
    assert.equal(r.clientAction, 'retry');
  }
  for (const [reason, code] of [
    ['timeout', 'net.timeout'],
    ['message', 'input.invalid'],
    ['pending', 'rate.limited'],
  ])
    assert.equal(mapError({ code: 'platform.budget', reason }).code, code);
});
test('middleware, analytics transports, compliance presenters and named community fallback return real results', async () => {
  const log = [];
  const driver = {
    id: 'custom',
    uiHints: embeddedHints,
    connect() {
      return { handlers: {} };
    },
  };
  const hub = createRhiHub(driver, {
    middleware: [
      async (ctx, next) => {
        log.push(ctx.feature);
        return next();
      },
      async (ctx, next) => (ctx.feature === 'ads.banner' ? fail('user.denied_privacy') : next()),
    ],
    analytics: (e) => {
      log.push(e);
      return ok('delivered');
    },
    compliance: { ageTip: () => ok(undefined) },
    communityLinks: { group: { action: 'serviceChat', url: 'https://example.org/group' } },
    community: {
      serviceChat: () => fail('platform.not_wired'),
      copyUrl: (l) => {
        log.push(l.url);
        return ok(undefined);
      },
    },
  });
  await hub.init();
  assert.deepEqual(await hub.analytics.track('purchase', { sku: 'A' }), ok('delivered'));
  assert.deepEqual(await hub.community.openLink('group'), ok({ action: 'copyUrl', fallbackFrom: 'serviceChat' }));
  assert.equal((await hub.community.openLink('unknown')).code, 'input.invalid');
  assert.equal(
    (await hub.community.openLink({ action: 'copyUrl', url: 'javascript:void(0)' })).code,
    'input.invalid',
  );
  assert.equal((await hub.ads.banner(true)).code, 'user.denied_privacy');
  assert((await hub.compliance.ageTip()).ok);
  assert(log.includes('https://example.org/group'));
  assert.deepEqual(log[1], { name: 'purchase', props: { sku: 'A' } });
  hub.dispose();
});
test('community fallback reports a rejected clipboard and obeys sandbox popup hints', async () => {
  let opened = 0;
  const driver = { id: 'embedded', uiHints: embeddedHints, connect: () => ({ handlers: {} }) };
  const hub = createRhiHub(driver, {
    community: {
      openUrl: () => {
        opened++;
        return ok(undefined);
      },
      copyUrl: () => {
        throw Object.assign(new Error('Clipboard denied'), { name: 'NotAllowedError' });
      },
    },
  });
  await hub.init();
  const r = await hub.community.openLink({ action: 'openUrl', url: 'https://example.org' });
  assert.equal(r.code, 'platform.not_granted');
  assert.equal(opened, 0);
  hub.dispose();
});
test('canonical JSON preserves arrays, rejects non-JSON and compares reordered special object keys', () => {
  assert.equal(
    canonicalJson(JSON.parse('{"z":1,"__proto__":{"b":true,"a":null}}')),
    '{"__proto__":{"a":null,"b":true},"z":1}',
  );
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
  const cycle = {};
  cycle.self = cycle;
  for (const value of [cycle, NaN, Infinity, { a: undefined }, Array(2), new Date(), 1n])
    assert.throws(() => canonicalJson(value));
});
test('UTF-8 budget and invalid inputs reject before dispatching, logical IDs are mapped both ways', async () => {
  const log = [];
  const driver = {
    id: 'configured',
    uiHints: embeddedHints,
    connect(ctx) {
      ctx.setSession({ signedIn: true, playerId: 'p' });
      return {
        handlers: {
          'achievements.list': () => ok([{ id: '51', unlocked: true }]),
          'achievements.unlock': (id) => {
            log.push(id);
            return ok('unlocked');
          },
          'cloudSave.write': (slot, value) => {
            log.push([slot, value]);
            return ok({ revision: 1 });
          },
          'leaderboard.query': (q) => {
            log.push(q.board);
            return ok({ entries: [] });
          },
        },
      };
    },
  };
  const hub = createRhiHub(driver, {
    ids: { achievements: { joined: '51', posted: '52' }, slots: { main: '1' }, leaderboards: { best: '3' } },
    maxSaveBytes: { main: 5 },
  });
  await hub.init();
  assert.deepEqual((await hub.achievements.list()).value, [{ id: 'joined', unlocked: true }]);
  assert.deepEqual(await hub.achievements.unlock('joined'), ok('already'));
  assert.deepEqual(await hub.achievements.unlock('posted'), ok('unlocked'));
  assert.equal((await hub.cloudSave.write('main', '世界', null)).code, 'save.too_large');
  assert.equal((await hub.cloudSave.write('main', {}, -2)).code, 'input.invalid');
  assert((await hub.cloudSave.write('main', '中', null)).ok);
  assert((await hub.leaderboard.query({ board: 'best', kind: 'top', limit: 1 })).ok);
  assert.deepEqual(log, ['52', ['1', '中'], '3']);
  hub.dispose();
});
test('a failed write does not poison subsequent dirty work or the account queue', async () => {
  const log = [];
  const q = new SaveCoalescer(async (v, rev) => {
    log.push([v, rev]);
    if (v === false) throw new Error('offline');
    return ok({ revision: 3 });
  }, 2);
  const a = q.enqueue(false),
    b = q.enqueue(null);
  assert(!(await a).ok);
  assert.deepEqual(await b, ok({ revision: 3 }));
  assert.deepEqual(log, [
    [false, 2],
    [null, 2],
  ]);
  const queue = new SerialQueue();
  await assert.rejects(
    queue.run(async () => {
      throw new Error('fail');
    }),
  );
  assert.equal(await queue.run(async () => 7), 7);
});
test('mobile chat draft preserves edits and refused input; timeline keys include channel and seq', async () => {
  const draft = new ChatDraft();
  draft.text = '原文';
  assert.equal((await draft.submit(async () => fail('chat.muted'))).code, 'chat.muted');
  assert.equal(draft.text, '原文');
  const send = draft.submit(async (text) => {
    assert.equal(text, '原文');
    draft.text = '新输入';
    return ok({ seq: 1 });
  });
  assert.equal(
    send,
    draft.submit(() => assert.fail('duplicate submit')),
  );
  await send;
  assert.equal(draft.text, '新输入');
  await draft.submit(async () => ok({ seq: 2 }));
  assert.equal(draft.text, '');
  const timeline = new ChatTimeline(2);
  for (const seq of [5, 2, 3]) timeline.upsert('global', { seq, nickname: 'a' });
  timeline.upsert('room', { seq: 3, nickname: 'b' });
  assert.deepEqual(
    timeline.list('global').map((m) => m.seq),
    [3, 5],
  );
  assert.equal(timeline.list('room')[0].nickname, 'b');
});
test('init is single-flight; dispose during handshake cleans up the late bridge', async () => {
  const { promise, resolve } = Promise.withResolvers();
  let count = 0,
    cleanups = 0;
  const hub = createRhiHub(
    {
      id: 'late',
      uiHints: embeddedHints,
      async connect(ctx) {
        count++;
        await promise;
        ctx.onCleanup(() => {
          cleanups++;
        });
        ctx.setLocale('stale');
        return { handlers: {} };
      },
    },
    { fallbackLocale: 'de' },
  );
  const first = hub.init();
  assert.equal(first, hub.init());
  await Promise.resolve();
  hub.dispose();
  resolve();
  assert.equal((await first).code, 'session.disposed');
  assert.equal(count, 1);
  assert.equal(cleanups, 1);
  assert.equal(hub.locale, 'de');
});
