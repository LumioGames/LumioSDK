import test from 'node:test';
import assert from 'node:assert/strict';
import { ok } from '@lumiogames/rhi';
import { createLumioDriver } from '@lumiogames/rhi/drivers/lumio';
import { createBilibiliToyDriver } from '@lumiogames/rhi/drivers/bilibili-toy';
import { createHeyboxDriver } from '@lumiogames/rhi/drivers/heybox';
import { createSteamDriver } from '@lumiogames/rhi/drivers/steam';
import { createCrazyGamesDriver } from '@lumiogames/rhi/drivers/crazygames';
import { createPokiDriver } from '@lumiogames/rhi/drivers/poki';
import { createNewgroundsDriver } from '@lumiogames/rhi/drivers/newgrounds';
import { browser, frame, query, start } from './runtime-fixture.mjs';
import { fixture } from './lumio-fixture.mjs';

test('Lumio cross-origin grant allows PNG request, readable sandbox restrictions and explicit opt-out take precedence', async (t) => {
  for (const [frameElement, declared, allowed] of [
    [null, true, true],
    [null, false, false],
    [{ hasAttribute: () => true, getAttribute: () => 'allow-scripts' }, true, false],
    [{ hasAttribute: () => true, getAttribute: () => 'allow-downloads' }, true, true],
  ]) {
    const b = browser();
    b.window.top = {};
    b.window.frameElement = frameElement;
    let mute;
    const h = await start(
      t,
      createLumioDriver({
        window: b.window,
        connect: async () => fixture().sdk,
        allowsDownloads: declared,
        onMuteChange: (fn) => {
          mute = fn;
          return () => {
            mute = null;
          };
        },
      }),
    );
    assert.equal(h.canUse('media.saveImage'), allowed);
    assert(!h.canUse('share.image'));
    if (allowed)
      assert.deepEqual(await h.media.saveImage({ dataUrl: 'data:image/png;base64,AA==' }), ok('requested'));
    mute(true);
    assert(h.muted);
    b.emit('pagehide');
    mute(false);
    assert(h.muted);
    h.dispose();
    assert.equal(mute, null);
  }
});
test('Toy container events beat a stale snapshot, wire native modes, backoff transients, retain self rank, migrate old saves', async (t) => {
  const b = browser('zh_HK'),
    stale = Promise.withResolvers();
  let change,
    state,
    calls = 0,
    nav,
    submitted = 0,
    mineFail = false,
    rankReads = 0;
  const cookie = { width: 400, height: 800 },
    initial = {
      viewport: cookie,
      safeArea: { top: 21, left: 0, right: 0, bottom: 8 },
      orientation: 'portrait',
      immersive: false,
    };
  const rows = { s: JSON.stringify({ rev: 3, data: { level: 4 }, updatedAt: 90 }) };
  const sdk = {
    isSupport: async () => true,
    getContainerState: () => (state ? Promise.resolve(state) : stale.promise),
    onContainerChange: (fn) => {
      change = fn;
      return () => {
        change = null;
      };
    },
    setContainerMode: async (o) => {
      state = { ...state, ...o };
      change(state);
    },
    getCloudStorage: async () => {
      if (calls++ < 2) throw { code: 307044 };
      return rows;
    },
    setCloudStorage: async (obj) => Object.assign(rows, obj),
    getRankList: async () => [{ rank: 1, nickname: 'P', score: 8 }],
    getMyRank: async () => {
      rankReads++;
      if (mineFail) throw { type: 'unsupported' };
      return { ranked: true, rank: 1, score: 8 };
    },
    submitScore: async ({ score }) => {
      submitted++;
      return { score };
    },
    navigate: async (p) => {
      nav = p;
    },
    getQrCode: async () => ({ base64: 'data:image/png;base64,AA==' }),
  };
  const opening = start(
    t,
    createBilibiliToyDriver({
      sdk,
      window: b.window,
      authorId: '42',
      retryDelayMs: 1,
      identity: { signedIn: true, playerId: 'p' },
    }),
  );
  await frame();
  state = { ...initial, immersive: true };
  change(state);
  stale.resolve({ ...initial, viewport: { width: 1, height: 1 } });
  const hub = await opening;
  assert.equal(hub.viewport.metrics.width, 400);
  assert.equal(hub.viewport.metrics.insets.top, 21);
  assert(hub.fullscreen.isActive);
  await hub.orientation.request('landscape');
  assert.equal(hub.orientation.current, 'landscape');
  await hub.fullscreen.toggle(false);
  assert(!hub.fullscreen.isActive);
  b.emit('resize');
  assert.equal(hub.viewport.metrics.width, 400);
  assert.equal(hub.locale, 'zh-HK');
  assert.deepEqual(await hub.cloudSave.read('s'), ok({ revision: 3, updatedAt: 90, value: { level: 4 } }));
  assert.equal(calls, 3);
  assert.deepEqual(await hub.cloudSave.write('s', false, 3), ok({ revision: 4 }));
  assert.equal(JSON.parse(rows.s).revision, 4);
  assert((await hub.leaderboard.query(query)).value.entries[0].isSelf);
  assert.equal(rankReads, 1);
  mineFail = true;
  assert((await hub.leaderboard.query(query)).value.entries[0].isSelf);
  assert.equal(rankReads, 1);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(30001);
  assert((await hub.leaderboard.query(query)).value.entries[0].isSelf);
  assert.equal(rankReads, 2);
  assert.deepEqual(await hub.leaderboard.submit('1', 4), ok({ stored: 8, improved: false }));
  assert.equal(submitted, 0);
  assert((await hub.community.openLink({ action: 'followAccount' })).ok);
  assert.deepEqual(nav, { type: 'space', id: '42' });
  assert.match((await hub.community.qrCode()).value, /^data:/);
  hub.dispose();
  assert.equal(change, null);
});
test('Heybox local never touches network; optional nickname, PC share, cancellation, community and old/raw saves', async (t) => {
  const b = browser('ja'),
    calls = [],
    store = new Map();
  let error = 'REQUEST_UNSUPPORTED';
  const sdk = {
    get network() {
      assert.fail();
    },
    user: {
      getInfo: async () => ({ isHeyboxAppLoggedIn: true, userInfo: { app_user_id: 'me' } }),
      requestFollowAuthor: async () => calls.push('follow'),
      showAppreciation: async () => calls.push('reward'),
    },
    share: {
      showShareMenu: async () => {
        throw { code: error };
      },
      screenshot: async () => {
        throw { code: error };
      },
      copyLink: async (p) => calls.push(p),
    },
    post: { get: async () => ({ id: 'real' }), comments: { openEditor: async () => calls.push('editor') } },
    cloud: {
      storage: { getStorage: async (k) => store.get(k), setStorage: async (k, v) => store.set(k, v) },
      leaderboard: {
        getCurrentUserEntry: async () => ({ score: 1 }),
        submit: async (p) => {
          calls.push(p);
          if (p.extra) throw { code: 'INVALID_EXTRA' };
          return { score: p.score };
        },
      },
    },
  };
  const h = await start(
    t,
    createHeyboxDriver(sdk, { window: b.window, inviteParam: 'inv', analyticsEndpoint: 'https://unused.example' }),
    { analytics: () => assert.fail() },
  );
  assert.equal(h.viewport.metrics.insets.bottom, 57);
  assert(!h.canUse('analytics.track'));
  assert.deepEqual(await h.share.shareLink({ inviteCode: 'x' }), ok('copied'));
  assert.deepEqual(calls.at(-1), { extra: { inv: 'x' } });
  assert.deepEqual(await h.share.shareImage({}), ok('copied'));
  error = 'SHARE_CANCELLED';
  const n = calls.length;
  assert.equal((await h.share.shareLink()).code, 'user.cancel');
  assert.equal(calls.length, n);
  assert.deepEqual(await h.leaderboard.submit('k', 5, { nickname: 'HB' }), ok({ stored: 5, improved: true }));
  assert.deepEqual(calls.slice(-2), [
    { key: 'k', score: 5, extra: { nickname: 'HB' } },
    { key: 'k', score: 5 },
  ]);
  for (const action of ['followAccount', 'appreciation', 'openPost'])
    assert((await h.community.openLink({ action })).ok);
  assert.deepEqual(await h.community.getPost(), ok({ id: 'real' }));
  store.set('s', '');
  assert.deepEqual(await h.cloudSave.read('s'), ok(null));
  store.set('s', '{"rev":4,"v":false,"at":1}');
  assert.deepEqual((await h.cloudSave.read('s')).value, { revision: 4, updatedAt: 1, value: false });
  store.set('s', '{"rev":0,"v":false}');
  assert.equal((await h.cloudSave.write('s', true, null)).code, 'input.invalid');
});
test('Heybox server forwards region and cache; board faults affect their own scope and rate limits stay retryable', async (t) => {
  const requests = [];
  let code = 'RATE_LIMITED';
  const sdk = {
    user: { getInfo: () => assert.fail() },
    network: {
      request: async (p) => {
        requests.push(p);
        return { status: 202, data: { cache: 'ticket' } };
      },
    },
    cloud: {
      leaderboard: {
        submit: async (args) => {
          if (code) throw { code };
          return { score: args.score };
        },
        getList: async () => ({ entries: [], hasMore: false }),
      },
    },
  };
  const h = await start(
    t,
    createHeyboxDriver(sdk, {
      mode: 'server',
      analyticsEndpoint: { cn: 'cn.example', global: 'global.example' },
      analyticsHeaders: { 'X-App': 'sample' },
    }),
    { region: 'cn' },
  );
  await h.analytics.track('ready');
  assert.deepEqual(await h.analytics.track('start'), ok('delivered'));
  assert.equal(requests[1].url, 'cn.example');
  assert.equal(requests[1].headers['x-umami-cache'], 'ticket');
  assert.equal(requests[1].headers['X-App'], 'sample');
  assert.equal((await h.leaderboard.submit('a', 1)).code, 'rate.limited');
  code = 'LEADERBOARD_NOT_FOUND';
  assert.equal((await h.leaderboard.submit('a', 1)).code, 'platform.not_wired');
  assert.equal(h.describe('leaderboard.query', { ...query, board: 'a' }).state, 'not_wired');
  code = '';
  assert.deepEqual(await h.leaderboard.submit('b', 2), ok({ stored: 2 }));
  code = 'PERMISSION_NOT_DECLARED';
  assert.equal((await h.leaderboard.submit('b', 3)).code, 'platform.not_granted');
  assert.equal(h.availability('leaderboard.submit'), 'off');
});
test('CrazyGames native saves survive privacy rejection, adStarted takes mute only during display and SDK locale wins', async (t) => {
  const b = browser('en'),
    data = new Map([['old', '{"rev":2,"v":0,"at":11}']]);
  let cb,
    grant = false,
    lang = 'es_MX';
  const loadEvents = [];
  const sdk = {
    init: async () => {},
    environment: 'test',
    game: {
      loadingStart: () => loadEvents.push('start'),
      loadingStop: () => loadEvents.push('stop'),
    },
    user: {
      isUserAccountAvailable: true,
      get systemInfo() {
        return { locale: lang };
      },
      getUser: async () => {
        throw Error('denied');
      },
      showAuthPrompt: async () => null,
    },
    ad: {
      requestAd(kind, c) {
        cb = c;
      },
    },
    data: { getItem: (k) => data.get(k) ?? '', setItem: (k, v) => data.set(k, v) },
  };
  const h = await start(
    t,
    createCrazyGamesDriver({
      sdk,
      window: b.window,
      decodeLegacyEnvelope: (raw, slot) =>
        slot === 'alt' ? { value: raw.value, revision: raw.seq, updatedAt: 2 } : undefined,
    }),
    {
      analytics: () => ok('delivered'),
      compliance: { privacy: () => (grant ? ok() : { ok: false, code: 'user.denied_privacy' }) },
    },
  );
  assert.equal(h.locale, 'es-MX');
  assert.deepEqual(loadEvents, ['start']);
  assert.deepEqual(await h.loading.ready(), ok(undefined));
  assert.deepEqual(await h.loading.ready(), ok(undefined));
  assert.deepEqual(loadEvents, ['start', 'stop']);
  lang = 'ko';
  b.emit('languagechange');
  assert.equal(h.locale, 'ko');
  assert(!(await h.compliance.privacy()).ok);
  assert.equal((await h.analytics.track('private')).code, 'user.denied_privacy');
  assert.deepEqual(await h.cloudSave.read('new'), ok(null));
  assert.equal((await h.cloudSave.read('old')).value.value, 0);
  data.set('alt', '{"value":false,"seq":7}');
  assert.equal((await h.cloudSave.write('alt', 1, 7)).value.revision, 8);
  grant = true;
  assert((await h.compliance.privacy()).ok);
  assert((await h.analytics.track('go')).ok);
  const r = h.ads.rewarded();
  assert(!h.muted);
  cb.adStarted();
  assert(h.muted);
  b.emit('pagehide');
  cb.adFinished();
  assert.deepEqual(await r, ok('rewarded'));
  assert(h.muted);
  b.emit('pageshow');
  assert(!h.muted);
});
test('Newgrounds array component, signed-in friends and verified stored/improved; guest query does not call gateway', async (t) => {
  const b = browser('de'),
    calls = [];
  let raw = '{"rev":5,"data":null,"at":4}',
    best = 12;
  const fetch = async (url, opts) => {
    if (url === 'https://files.example/slot') return new Response(raw);
    const { component, parameters } = JSON.parse(opts.body.get('request')).execute;
    calls.push([component, parameters]);
    let value = {};
    if (component === 'App.checkSession') value = { session: { user: { id: 7, name: 'N' } } };
    if (component === 'ScoreBoard.getScores') value = { scores: [{ value: best, user: { id: 7, name: 'N' } }] };
    if (component === 'ScoreBoard.postScore') {
      value = { score: { value: parameters.value } };
      best = Math.max(best, parameters.value);
    }
    if (component === 'CloudSave.loadSlot') value = { slot: { url: 'https://files.example/slot' } };
    if (component === 'CloudSave.setData') raw = parameters.data;
    return Response.json({
      success: true,
      result: [
        { component: 'Other', data: { success: false } },
        { component, data: { success: true, ...value } },
      ],
    });
  };
  const h = await start(t, createNewgroundsDriver({ appId: 'g', sessionId: 'S', fetch, window: b.window }));
  assert.deepEqual(await h.leaderboard.submit('1', 9), ok({ stored: 12, improved: false }));
  assert.deepEqual(await h.leaderboard.submit('1', 15), ok({ stored: 15, improved: true }));
  assert((await h.leaderboard.query({ ...query, period: 'month', scope: 'friends' })).value.entries[0].isSelf);
  assert.deepEqual(calls.at(-1)[1], { id: 1, period: 'M', social: true, limit: 10 });
  assert.deepEqual(await h.cloudSave.read('1'), ok({ value: null, revision: 5, updatedAt: 4 }));
  assert.deepEqual(await h.cloudSave.write('1', 42, 5), ok({ revision: 6 }));
  const guest = await start(
    t,
    createNewgroundsDriver({ appId: 'g', fetch: () => assert.fail(), window: b.window }),
  );
  assert.equal((await guest.leaderboard.query({ ...query, scope: 'friends' })).code, 'user.guest');
});
test('Poki skipped break vs dismissed, canonical clipboard/manual sharing and locale changes', async (t) => {
  const b = browser('pt'),
    copies = [];
  b.window.navigator.clipboard = { writeText: async (s) => copies.push(s) };
  let startAd = false;
  const sdk = {
    init: async () => {},
    rewardedBreak: async (s) => {
      if (startAd) s();
      return false;
    },
    shareableURL: () => assert.fail(),
  };
  const h = await start(
    t,
    createPokiDriver({ sdk, window: b.window, publicUrl: 'https://games.example/p', inviteParam: 'invite' }),
  );
  assert.equal(h.locale, 'pt');
  b.window.navigator.language = 'pl';
  b.emit('languagechange');
  assert.equal(h.locale, 'pl');
  assert.equal((await h.ads.rewarded()).code, 'ad.no_fill');
  startAd = true;
  assert.equal((await h.ads.rewarded()).code, 'ad.closed_early');
  assert.deepEqual(await h.share.copyLink({ inviteCode: 'Z' }), ok('copied'));
  assert.equal(copies[0], 'https://games.example/p?invite=Z');
});
test('Steam forwards native profile, friends, boards, screenshot, timeline, file preferences and Auto-Cloud flags', async (t) => {
  const calls = [],
    prefs = new Map();
  let lang;
  const bridge = {
    status: async () => ({ ok: true, language: 'english', playerId: '1', cloudAccount: true, cloudApp: false }),
    onLanguageChange: (fn) => {
      lang = fn;
      return () => {};
    },
    getProfile: async () => ok({ nickname: 'Steam', avatarUrl: 'img' }),
    listFriends: async () => ok([{ playerId: '2' }]),
    submitScore: async (...args) => {
      calls.push(args);
      return ok({ stored: 3, improved: true });
    },
    queryLeaderboard: async (q) => {
      calls.push(q);
      return ok({ entries: [] });
    },
    saveScreenshot: async (i) => {
      calls.push(i.path);
      return ok('saved');
    },
    markTimeline: async (k) => {
      calls.push(k);
      return ok();
    },
    readPreference: async (k) => ok(prefs.get(k) ?? null),
    writePreference: async (k, v) => {
      prefs.set(k, v);
      return ok();
    },
    removePreference: async (k) => {
      prefs.delete(k);
      return ok();
    },
  };
  const h = await start(t, createSteamDriver(bridge));
  assert.equal(h.autoCloud, false);
  assert.equal((await h.profile.requestProfile()).value.nickname, 'Steam');
  assert.equal((await h.friends.list()).value.length, 1);
  lang('tchinese');
  assert.equal(h.locale, 'zh-TW');
  await h.leaderboard.submit('b', 3, { nickname: 's' });
  await h.leaderboard.query({ ...query, scope: 'friends', period: 'week' });
  assert.deepEqual(calls[0], ['b', 3, { nickname: 's' }]);
  assert.equal(calls[1].period, 'week');
  assert.deepEqual(await h.media.saveImage({ path: 'local' }), ok('saved'));
  assert((await h.recordVideo.mark('goal')).ok);
  assert((await h.preferences.set('sound', true)).ok);
  assert.deepEqual(await h.preferences.get('sound'), ok(true));
  assert.equal(h.storage.kind, 'local');
  const down = await start(
    t,
    createSteamDriver({
      ...bridge,
      status() {
        throw Error('Steam offline');
      },
      onLanguageChange: () => assert.fail('native callbacks unavailable'),
      openUrl: async (url) => {
        calls.push(url);
        return ok();
      },
    }),
  );
  assert(!down.canUse('friends.list'));
  assert((await down.community.openLink({ action: 'openUrl', url: 'https://games.example/' })).ok);
});
