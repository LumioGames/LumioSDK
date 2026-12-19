import test from 'node:test';
import assert from 'node:assert/strict';
import { createRhiHub, ok } from '@lumiogames/rhi';
import { createWebDriver } from '@lumiogames/rhi/drivers/web';
import { createWechatDriver } from '@lumiogames/rhi/drivers/wechat';
import { createDouyinDriver } from '@lumiogames/rhi/drivers/douyin';
import { createTaptapDriver } from '@lumiogames/rhi/drivers/taptap';
import { createBilibiliMiniDriver } from '@lumiogames/rhi/drivers/bilibili-mini';
import { createBilibiliToyDriver } from '@lumiogames/rhi/drivers/bilibili-toy';
import { createHeyboxDriver } from '@lumiogames/rhi/drivers/heybox';
import { createSteamDriver } from '@lumiogames/rhi/drivers/steam';
import { createCrazyGamesDriver } from '@lumiogames/rhi/drivers/crazygames';
import { createPokiDriver } from '@lumiogames/rhi/drivers/poki';
import { createNewgroundsDriver } from '@lumiogames/rhi/drivers/newgrounds';
import { createSimDriver } from '@lumiogames/rhi/drivers/sim';

async function start(t, driver, options) {
  const hub = createRhiHub(driver, options);
  t.after(() => hub.dispose());
  assert.deepEqual(await hub.init(), ok(undefined));
  assert.equal(hub.session.connected, true);
  assert(Object.isFrozen(hub.uiHints));
  for (const key of [
    'shellControlsFullscreen',
    'shellShowsHealthSplash',
    'shellHandlesPrivacy',
    'allowsPopups',
    'allowsDownloads',
  ])
    assert.equal(typeof hub.uiHints[key], 'boolean');
  return hub;
}
const q = { board: 'best', kind: 'top', period: 'all', scope: 'global', limit: 10 };
const mg = {
  getLaunchOptionsSync: () => ({ query: { inv: 'cold' } }),
  getAppBaseInfo: () => ({ host: { language: 'zh-TW' } }),
  login: ({ success }) => success({ code: 'short-lived' }),
  setClipboardData: ({ success }) => success({}),
};

test('web uses public invitation links and browser receipts, including cancellation and failed copy', async (t) => {
  const log = [];
  const nav = {
    language: 'nl',
    clipboard: {
      writeText: async (s) => {
        log.push(s);
      },
    },
    share: async () => {
      throw new DOMException('No policy', 'NotAllowedError');
    },
  };
  const hub = await start(t, createWebDriver({ navigator: nav, publicUrl: 'https://example.org/play' }));
  assert.equal(hub.locale, 'nl');
  assert.deepEqual(await hub.share.shareLink({ text: 'Join', inviteCode: 'a b' }), ok('copied'));
  assert.equal(log[0], 'Join https://example.org/play?inv=a+b');
  nav.share = async () => {
    throw new DOMException('cancel', 'AbortError');
  };
  assert.equal((await hub.share.shareLink()).code, 'user.cancel');
  assert.equal(log.length, 1);
  nav.share = undefined;
  nav.clipboard.writeText = async () => {
    throw new DOMException('Denied', 'NotAllowedError');
  };
  assert.equal((await hub.share.shareLink()).code, 'platform.not_granted');
  assert.equal((await hub.share.shareImage({ path: 'a' })).code, 'platform.not_wired');
  assert(!hub.canUse('cloudSave.read'));
});
test('web file sharing waits for canShare and actual completion, verified export propagates failure', async (t) => {
  const calls = [];
  const nav = {
    language: 'en',
    canShare: (d) => !!d.files,
    share: async (d) => {
      calls.push(d);
    },
  };
  const web = await start(
    t,
    createWebDriver({
      navigator: nav,
      uiHints: { allowsDownloads: true },
      saveImage: async () => ({ ok: false, code: 'user.cancel' }),
    }),
  );
  assert.deepEqual(await web.share.shareImage({ file: new File(['x'], 'card.png') }), ok('shared'));
  assert.equal(calls[0].files[0].name, 'card.png');
  assert.equal((await web.share.shareImage({ path: 'x' })).code, 'platform.not_wired');
  assert.deepEqual(await web.media.saveImage({ path: 'x' }), ok('cancelled'));
});
test('WeChat uses the native tap for profile, gesture-stack share, privacy service and open-data view', async (t) => {
  const calls = [];
  const ns = {
    ...mg,
    createUserInfoButton() {
      return {
        onTap(fn) {
          fn({ userInfo: { nickName: '微信', avatarUrl: '' } });
        },
        destroy() {
          calls.push('destroy');
        },
      };
    },
    shareAppMessage(o) {
      calls.push(o);
    },
    openCustomerServiceConversation: ({ success }) => success(),
    getOpenDataContext: () => ({ canvas: 1 }),
    requirePrivacyAuthorize: ({ success }) => success(),
    setUserCloudStorage: ({ KVDataList, success }) => {
      calls.push(KVDataList);
      success();
    },
  };
  const hub = await start(
    t,
    createWechatDriver({
      namespace: ns,
      openDataView: async (ctx, view) => {
        calls.push([ctx.canvas, view]);
        return ok(undefined);
      },
    }),
  );
  assert.equal(hub.locale, 'zh-TW');
  assert.equal(hub.session.playerId, null);
  assert.equal(hub.availability('profile'), 'need_consent');
  assert.equal((await hub.profile.requestProfile()).value.nickname, '微信');
  const shared = hub.share.shareLink({ inviteCode: 'a&b', title: 'hi' });
  assert.deepEqual(calls.at(-1), { title: 'hi', query: 'inv=a%26b' });
  assert.deepEqual(await shared, ok('requested'));
  assert.deepEqual(await hub.community.openLink({ action: 'serviceChat' }), ok({ action: 'serviceChat' }));
  assert((await hub.compliance.privacy()).ok);
  assert((await hub.friends.openView()).ok);
  assert.deepEqual(calls.at(-1), [1, 'friends']);
  assert.equal((await hub.leaderboard.query(q)).code, 'platform.not_wired');
  assert((await hub.leaderboard.submit('rank', 9)).ok);
});
test('Douyin shows native rankings, shares actual recording paths and tracks hot sidebar launches', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let show, off, stopEvent, sent, rank;
  const ns = {
    ...mg,
    getPrivacySetting: ({ success }) => success({ needAuthorization: false }),
    onShow(fn) {
      show = fn;
    },
    offShow(fn) {
      off = fn;
    },
    shareAppMessage(o) {
      sent = o;
      o.success();
    },
    getImRankList(o) {
      rank = o;
      o.success();
    },
    getGameRecorderManager: () => ({
      onStop(fn) {
        stopEvent = fn;
      },
      onError() {},
      start() {},
      stop() {
        stopEvent({ videoPath: 'tmp/video' });
      },
    }),
    checkScene: ({ success }) => success({ isExist: true }),
    navigateToScene: ({ success }) => success(),
    addShortcut: ({ success }) => success(),
    setImRankData: ({ success }) => success(),
  };
  const hub = await start(t, createDouyinDriver({ namespace: ns }));
  assert((await hub.leaderboard.openView({ ...q, period: 'week', scope: 'friends' })).ok);
  assert.equal(rank.rankType, 'week');
  assert.equal(rank.relationType, 'friend');
  assert.equal((await hub.leaderboard.submit('zone', -1)).code, 'input.invalid');
  assert((await hub.share.shareImage({ path: 'image' })).ok);
  assert.deepEqual(sent.extra.picturePath, ['image']);
  assert((await hub.recordVideo.start()).ok);
  t.mock.timers.tick(3100);
  const clip = (await hub.recordVideo.stop()).value;
  assert.equal(clip.id, 'tmp/video');
  assert.deepEqual(await hub.recordVideo.share(clip), ok('opened'));
  assert.equal(sent.channel, 'video');
  assert.equal(sent.extra.videoPath, 'tmp/video');
  show({ launch_from: 'homepage', location: 'sidebar_card' });
  assert.deepEqual(await hub.revisit.check(), ok(true));
  assert((await hub.revisit.open()).ok);
  assert((await hub.shortcut.add()).ok);
  hub.dispose();
  assert.equal(show, off);
});
test('TapTap uses its distinct leaderboard callbacks, centered limits and share-template invite', async (t) => {
  const calls = [];
  const manager = {
    submitScores(o) {
      calls.push(o.scores);
      o.callback.onSuccess({ results: [{ openid: 'me', scoreResult: { rawScore: 15, newBest: true } }] });
    },
    loadPlayerCenteredScores(o) {
      calls.push(o.maxCount);
      o.callback.onSuccess({ scores: [{ rank: 8, score: 15, user: { name: 'Me', openid: 'me' } }] });
    },
    loadLeaderboardScores(o) {
      o.callback.onFailure(500001, 'Missing board');
    },
  };
  const ns = {
    ...mg,
    getLaunchOptionsSync: () => ({ query: { sceneParam: 'inv=abc%26d' } }),
    getLeaderboardManager: () => manager,
    showShareboard(o) {
      calls.push(o.sceneParam);
      o.success({});
    },
  };
  const hub = await start(t, createTaptapDriver({ namespace: ns, shareTemplateId: 'T' }));
  assert.deepEqual(await hub.share.readLaunchInviteCode(), ok('abc&d'));
  assert.deepEqual(await hub.share.shareLink({ inviteCode: 'x y' }), ok('opened'));
  assert.equal(calls.at(-1), 'inv=x+y');
  assert.deepEqual(await hub.leaderboard.submit('b', 15), ok({ stored: 15, improved: true }));
  const page = await hub.leaderboard.query({ ...q, kind: 'around', limit: 42 });
  assert.equal(calls.at(-1), 25);
  assert(page.value.entries[0].isSelf);
  assert.equal((await hub.leaderboard.query(q)).code, 'platform.not_granted');
});
test('Bilibili mini waits for success callbacks and grants a reward only on completed video', async (t) => {
  let close,
    details,
    destroyed = 0;
  const ns = {
    ...mg,
    getLaunchOptionsSync: () => ({ scene: '021036' }),
    getUserInfo: ({ success }) => success({ userInfo: { nickName: '哔哩' } }),
    setUserCloudStorage: ({ success, KVDataList }) => {
      details = KVDataList;
      success();
    },
    shareAppMessage: ({ fail }) => fail({ errMsg: 'user cancel' }),
    createRewardedVideoAd: () => ({
      onClose(fn) {
        close = fn;
      },
      offClose() {},
      show: async () => {},
      destroy() {
        destroyed++;
      },
    }),
  };
  const hub = await start(t, createBilibiliMiniDriver({ namespace: ns, adUnits: { rewarded: 'actual-unit' } }));
  assert.deepEqual(await hub.revisit.check(), ok(true));
  assert.equal((await hub.share.shareImage({ path: 'a.png' })).code, 'user.cancel');
  assert.equal((await hub.profile.requestProfile()).value.nickname, '哔哩');
  await hub.leaderboard.submit('b', 4);
  assert.deepEqual(details, [{ key: 'b', value: '4', order: 4 }]);
  let result = hub.ads.rewarded();
  assert.equal((await hub.ads.rewarded()).code, 'ad.not_ready');
  close({ isEnded: false });
  assert.equal((await result).code, 'ad.closed_early');
  result = hub.ads.rewarded();
  close({ isEnded: true });
  assert.deepEqual(await result, ok('rewarded'));
  assert.equal(destroyed, 0);
  hub.dispose();
  assert.equal(destroyed, 1);
  assert(!hub.canUse('ads.interstitial'));
});
test('wechat pending native ad is settled and detached by disposal', async (t) => {
  let detached = 0;
  const ns = {
    ...mg,
    createRewardedVideoAd: () => ({
      onClose() {},
      offClose() {
        detached++;
      },
      show: async () => {},
      destroy() {
        detached++;
      },
    }),
  };
  const hub = await start(t, createWechatDriver({ namespace: ns, adUnits: { rewarded: 'r' } }));
  const result = hub.ads.rewarded();
  hub.dispose();
  assert(!(await result).ok);
  assert.equal(detached, 2);
});
test('Bilibili toy checks actual abilities and album receipt, preserves real stored scores and slot conflicts', async (t) => {
  const rows = {};
  const sdk = {
    isSupport: async (key) => key !== 'sharePicture',
    getMyRank: async () => ({ ranked: false }),
    getCloudStorage: async () => rows,
    setCloudStorage: async (items) => Object.assign(rows, items),
    sharePicture: () => assert.fail('unavailable'),
    saveImageToAlbum: async () => ({ localPath: '/real/path' }),
    getRankList: async () => [{ rank: 2, score: 8, nickname: 'Player' }],
    submitScore: async () => ({ score: 8 }),
  };
  const hub = await start(t, createBilibiliToyDriver({ sdk, retryDelayMs: 1 }));
  assert(hub.session.signedIn);
  assert(!hub.canUse('share.image'));
  assert.deepEqual(await hub.media.saveImage({ dataUrl: 'data:image/png;base64,AA==' }), ok('saved'));
  assert.deepEqual(await hub.cloudSave.read('slot'), ok(null));
  assert.deepEqual(await hub.cloudSave.write('slot', false, null), ok({ revision: 1 }));
  assert.equal((await hub.cloudSave.write('slot', 3, null)).value.conflict.value, false);
  assert.equal(
    (await hub.leaderboard.query({ ...q, board: '1', period: 'week' })).value.entries[0].nickname,
    'Player',
  );
  assert.deepEqual(await hub.leaderboard.submit('1', 2), ok({ stored: 8 }));
  sdk.submitScore = async () => {
    throw { code: 307044 };
  };
  assert.equal((await hub.leaderboard.submit('1', 9)).code, 'rate.limited');
});
test('Bilibili toy transparently chunks >1024B UTF-8 cloud saves, preserves legacy single-key saves, maps 307035 and ToyError.type, and falls back when sharedStorageId is rejected', async (t) => {
  const rows = {};
  const removed = [];
  const utf8Len = (s) => Buffer.byteLength(s, 'utf8');
  let sharedCalls = 0;
  const sdk = {
    isSupport: async () => true,
    getMyRank: async () => ({ ranked: false }),
    getCloudStorage: async (keys) => {
      const out = {};
      for (const k of keys) if (Object.hasOwn(rows, k)) out[k] = rows[k];
      return out;
    },
    setCloudStorage: async (items) => {
      for (const [k, v] of Object.entries(items)) {
        if (utf8Len(v) > 1024) {
          throw { name: 'ToyError', type: 'http_error', code: 307035, message: '存储数据值超过大小限制' };
        }
      }
      Object.assign(rows, items);
    },
    removeCloudStorage: async (keys) => {
      removed.push(...keys);
      for (const k of keys) delete rows[k];
    },
    getSharedStorage: async (storageId) => {
      sharedCalls++;
      if (!/^st_[a-z0-9]{16}$/.test(storageId)) {
        throw { name: 'ToyError', type: 'invalid_param', message: `invalid shared storage id: ${storageId}` };
      }
      return {};
    },
    setSharedStorage: async (storageId) => {
      sharedCalls++;
      if (!/^st_[a-z0-9]{16}$/.test(storageId)) {
        throw { name: 'ToyError', type: 'invalid_param', message: `invalid shared storage id: ${storageId}` };
      }
    },
  };
  const hub = await start(t, createBilibiliToyDriver({ sdk, retryDelayMs: 1 }), {
    studio: { currentGameId: 'laoba-jianbing' },
  });

  // 1. Legacy single-key save (<=1024B) reads cleanly without any chunk keys
  rows.laoba_progress_v1 = JSON.stringify({ revision: 6, updatedAt: 1000, value: { days: 1, title: '煎饼学徒' } });
  const r1 = await hub.cloudSave.read('laoba_progress_v1');
  assert.equal(r1.ok, true);
  assert.equal(r1.value.revision, 6);
  assert.equal(r1.value.value.days, 1);

  // 2. Growing past 1024 UTF-8 bytes with multi-byte Chinese + emoji transparently chunks in 1 batch write
  const bigSave = {
    days: 12,
    coins: 998,
    note: '老八煎饼摊🥞'.repeat(160), // > 2500 UTF-8 bytes
    daily: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`2026-12-${String(i + 1).padStart(2, '0')}`, { rev: 120 + i, net: 88 }])),
  };
  const w1 = await hub.cloudSave.write('laoba_progress_v1', bigSave, 6);
  assert.deepEqual(w1, ok({ revision: 7 }));
  assert(Object.keys(rows).some((k) => k === 'laoba_progress_v1_p0'));
  assert(Object.keys(rows).some((k) => k === 'laoba_progress_v1_p2'));
  for (const v of Object.values(rows)) assert(utf8Len(v) <= 1024, 'every stored value must stay <=1024 UTF-8 bytes');

  // 3. Re-reading chunked save reconstructs the exact payload & revision
  const r2 = await hub.cloudSave.read('laoba_progress_v1');
  assert.equal(r2.ok, true);
  assert.equal(r2.value.revision, 7);
  assert.deepEqual(r2.value.value, bigSave);

  // 4. Stale expectedRevision still triggers clean conflict with full reassembled remote save
  const wConflict = await hub.cloudSave.write('laoba_progress_v1', { days: 2 }, 6);
  assert.equal(wConflict.ok, true);
  assert.equal(wConflict.value.conflict.revision, 7);
  assert.deepEqual(wConflict.value.conflict.value, bigSave);

  // 5. Shrinking back <=1024B returns to single-key format and cleans up stale chunk keys
  const wSmall = await hub.cloudSave.write('laoba_progress_v1', { days: 1 }, 7);
  assert.deepEqual(wSmall, ok({ revision: 8 }));
  assert(utf8Len(rows.laoba_progress_v1) <= 1024);
  await new Promise((r) => setTimeout(r, 10));
  assert(removed.includes('laoba_progress_v1_p0'));
  assert(!Object.hasOwn(rows, 'laoba_progress_v1_p0'));

  // 6. Save exceeding max chunk budget (~30KB) fails cleanly with save.too_large (never platform.error)
  const huge = await hub.cloudSave.write('laoba_progress_v1', { blob: 'x'.repeat(35000) }, 8);
  assert.equal(huge.ok, false);
  assert.equal(huge.code, 'save.too_large');

  // 7. Direct server 307035 error maps to save.too_large and ToyError with code=0 still maps via .type
  const origSet = sdk.setCloudStorage;
  sdk.setCloudStorage = async () => {
    throw { name: 'ToyError', type: 'http_error', code: 307035, message: '存储数据值超过大小限制' };
  };
  const err307035 = await hub.cloudSave.write('laoba_progress_v1', { days: 2 }, 8);
  assert.equal(err307035.ok, false);
  assert.equal(err307035.code, 'save.too_large');
  sdk.setCloudStorage = async () => {
    throw { name: 'ToyError', type: 'not_logged_in', code: 0, message: 'requires login' };
  };
  const errGuest = await hub.cloudSave.write('laoba_progress_v1', { days: 2 }, 8);
  assert.equal(errGuest.ok, false);
  assert.equal(errGuest.code, 'user.guest');
  sdk.setCloudStorage = origSet;

  // 8. Unconfigured default sharedStorageId rejected by Bilibili regex falls back cleanly to account cloud storage
  assert.equal((await hub.studio.markPlayed('hat-king-brawl')).ok, true);
  assert.deepEqual(await hub.studio.hasPlayed('hat-king-brawl'), ok(true));
  assert.equal(sharedCalls, 1, 'should cache fallback after first invalid_param without spamming getSharedStorage');
});
test('Bilibili toy safeArea follows getContainerState, onContainerChange, window resize/orientationchange and cleans up', async (t) => {
  const listeners = new Map();
  const win = {
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 3,
    top: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
  };
  win.top = win;
  let state = {
    viewport: { width: 390, height: 844 },
    safeArea: { top: 88, right: 0, bottom: 52, left: 0 },
    orientation: 'portrait',
    immersive: true,
  };
  let getCalls = 0;
  let containerCb = null;
  let containerUnsubbed = false;
  const setModes = [];
  const sdk = {
    isSupport: async (k) => ['getContainerState', 'onContainerChange', 'setContainerMode'].includes(k),
    getContainerState: async () => {
      getCalls++;
      return state;
    },
    onContainerChange: (cb) => {
      containerCb = cb;
      return () => {
        containerUnsubbed = true;
      };
    },
    setContainerMode: async (req) => {
      setModes.push(req);
    },
  };
  const hub = await start(t, createBilibiliToyDriver({ sdk, window: win }));
  assert.deepEqual(hub.viewport.metrics.insets, { top: 88, right: 0, bottom: 52, left: 0 });
  assert.equal(hub.orientation.current, 'portrait');
  assert.equal(getCalls, 1);

  let viewportEvents = 0;
  hub.onViewportChange(() => {
    viewportEvents++;
  });
  containerCb({
    viewport: { width: 844, height: 390 },
    safeArea: { top: 24, right: 44, bottom: 21, left: 44 },
    orientation: 'landscape',
    immersive: true,
  });
  assert.deepEqual(hub.viewport.metrics.insets, { top: 24, right: 44, bottom: 21, left: 44 });
  assert.equal(hub.orientation.current, 'landscape');
  assert.equal(viewportEvents, 1);

  state = {
    viewport: { width: 390, height: 844 },
    safeArea: { top: 96, right: 0, bottom: 34, left: 0 },
    orientation: 'portrait',
    immersive: true,
  };
  win.emit('orientationchange');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(getCalls, 2);
  assert.deepEqual(hub.viewport.metrics.insets, { top: 96, right: 0, bottom: 34, left: 0 });

  await hub.orientation.request('landscape');
  assert.deepEqual(setModes, [{ orientation: 'landscape', immersive: true }]);

  await hub.dispose();
  assert.equal(containerUnsubbed, true);
  assert.equal(listeners.get('resize')?.size ?? 0, 0);
  assert.equal(listeners.get('orientationchange')?.size ?? 0, 0);
});
test('Heybox consent, storage byte budget, scoreboard cursor, auth errors and screenshot semantics', async (t) => {
  let granted = false;
  const rows = new Map();
  const sdk = {
    user: {
      getInfo: async () => ({
        isHeyboxAppLoggedIn: true,
        authorization: { profile: granted ? 'granted' : 'not_requested' },
        userInfo: { app_user_id: 'me', profile: granted ? { nickname: 'HB', avatar: 'img' } : null },
      }),
    },
    auth: {
      login: async () => {
        assert.fail('local mode must not call server login');
      },
    },
    share: { showShareMenu: async () => {}, screenshot: async () => {}, getExtra: () => ({ invite: 'abc' }) },
    cloud: {
      storage: { getStorage: async (k) => rows.get(k), setStorage: async (k, v) => rows.set(k, v) },
      leaderboard: {
        submit: async () => {
          throw { code: 'RATE_LIMITED' };
        },
        getList: async () => ({
          hasMore: true,
          cursor: 'next',
          entries: [{ rank: 1, ranked: true, appUserId: 'me', score: 7, extra: { nickname: 'HB' } }],
        }),
      },
    },
  };
  const hub = await start(t, createHeyboxDriver(sdk));
  assert.equal(hub.availability('profile'), 'need_consent');
  granted = true;
  assert.deepEqual(await hub.profile.requestProfile(), ok({ nickname: 'HB', avatarUrl: 'img' }));
  assert.equal((await hub.cloudSave.write('s', '中'.repeat(6000), null)).code, 'save.too_large');
  assert.equal(rows.size, 0);
  assert.equal((await hub.leaderboard.submit('best', 2)).code, 'rate.limited');
  const page = await hub.leaderboard.query(q);
  assert.equal(page.value.nextCursor, 'next');
  assert(page.value.entries[0].isSelf);
  assert.deepEqual(await hub.share.shareImage({}), ok('requested'));
  assert(!(await hub.share.shareImage({ path: 'ignored' })).ok);
  assert.deepEqual(await hub.share.readLaunchInviteCode(), ok('abc'));
  rows.set('s', '{}');
  assert.equal((await hub.cloudSave.write('s', 4, null)).code, 'input.invalid');
  assert.equal(rows.get('s'), '{}');
});
test('Steam native bridge handles language, rich presence, achievements, ownership, system URLs and Auto-Cloud', async (t) => {
  const calls = [];
  const bridge = {
    status: async () => ({ ok: true, language: 'schinese', playerId: 'p' }),
    unlockAchievement: async (id) => {
      calls.push(id);
      return ok('unlocked');
    },
    setRichPresence: async (s) => {
      calls.push(s);
      return ok('set');
    },
    verifyOwnership: async () => ok({ owned: false }),
    openUrl: async (url) => {
      calls.push(url);
      return ok('opened');
    },
  };
  const hub = await start(t, createSteamDriver(bridge));
  assert.equal(hub.locale, 'zh-CN');
  assert.deepEqual(await hub.achievements.unlock('ACH'), ok('unlocked'));
  assert.deepEqual(await hub.friends.presence('playing'), ok(undefined));
  assert.deepEqual(await hub.purchase.verifyOwnership(), ok(false));
  assert.deepEqual(
    await hub.community.openLink({ action: 'openUrl', url: 'https://example.org' }),
    ok({ action: 'openUrl' }),
  );
  assert.match(hub.describe('cloudSave.write').reason, /Auto-Cloud/);
  assert.deepEqual(calls, ['ACH', 'playing', 'https://example.org']);
  assert.equal((await hub.ads.rewarded()).code, 'platform.not_wired');
});
test('CrazyGames profile changes, saves, invitations, mute settings, gameplay and ad errors', async (t) => {
  const log = [],
    store = new Map();
  let auth, settings;
  const sdk = {
    init: async () => {},
    environment: 'crazygames',
    user: {
      isUserAccountAvailable: true,
      getUser: async () => null,
      showAuthPrompt: async () => ({ username: 'C', profilePictureUrl: 'pic' }),
      addAuthListener: (fn) => {
        auth = fn;
      },
      removeAuthListener: () => {
        auth = null;
      },
    },
    game: {
      gameplayStart() {
        log.push('start');
      },
      gameplayStop() {
        log.push('stop');
      },
      inviteLink: (p) => 'https://example.org/' + p.inv,
      getInviteParam: () => 'join',
      settings: { muteAudio: true },
      addSettingsChangeListener: (fn) => {
        settings = fn;
      },
      removeSettingsChangeListener: () => {
        settings = null;
      },
    },
    data: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    ad: {
      requestAd(kind, cb) {
        kind === 'rewarded' ? cb.adFinished() : cb.adError({ code: 'adCooldown' });
      },
    },
  };
  const hub = await start(t, createCrazyGamesDriver({ sdk, copy: async (text) => log.push(text) }));
  assert(hub.muted);
  settings({ muteAudio: false });
  assert(!hub.muted);
  assert.equal(hub.availability('profile'), 'need_consent');
  assert.equal((await hub.profile.requestProfile()).value.nickname, 'C');
  auth({ username: 'D' });
  assert.equal(hub.profile.get().nickname, 'D');
  assert((await hub.cloudSave.write('p', { v: 4 }, null)).ok);
  assert.deepEqual((await hub.cloudSave.read('p')).value.value, { v: 4 });
  await hub.gameplay.active(true);
  await hub.gameplay.active(true);
  await hub.gameplay.active(false);
  assert.deepEqual(await hub.share.shareLink({ inviteCode: 'hi' }), ok('copied'));
  assert.deepEqual(log, ['start', 'stop', 'https://example.org/hi']);
  assert.deepEqual(await hub.ads.rewarded(), ok('rewarded'));
  assert.equal((await hub.ads.interstitial()).code, 'rate.limited');
  hub.dispose();
  assert.equal(auth, null);
  assert.equal(settings, null);
});
test('Poki reports loading and gameplay, waits for rewardedBreak boolean, and handles skipped commercials', async (t) => {
  const calls = [];
  let reward = false;
  const sdk = {
    init: async () => calls.push('init'),
    gameLoadingFinished: () => calls.push('ready'),
    gameplayStart: () => calls.push('start'),
    gameplayStop: () => calls.push('stop'),
    rewardedBreak: async (cb) => {
      cb();
      return reward;
    },
    commercialBreak: async () => {},
    shareableURL: async (p) => 'https://example.org/' + p.inv,
    getURLParam: () => null,
  };
  const hub = await start(t, createPokiDriver({ sdk, copy: async (s) => calls.push(s) }));
  assert.equal((await hub.ads.rewarded()).code, 'ad.closed_early');
  assert(!hub.muted);
  reward = true;
  assert.deepEqual(await hub.ads.rewarded(), ok('rewarded'));
  assert.deepEqual(await hub.ads.interstitial(), ok('finished'));
  await hub.loading.ready();
  await hub.gameplay.active(true);
  await hub.gameplay.active(false);
  assert.deepEqual(await hub.share.shareLink({ inviteCode: 'friend' }), ok('copied'));
  assert.deepEqual(calls, ['init', 'ready', 'start', 'stop', 'https://example.org/friend']);
});
test('Newgrounds maps logical medal, slot and scoreboard IDs and uses the real component request envelope', async (t) => {
  const calls = [];
  let saved;
  const fetch = async (url, opts) => {
    if (url === 'https://example.org/save') return new Response(saved);
    assert.equal(url, 'https://www.newgrounds.io/gateway_v3.php');
    const req = JSON.parse(opts.body.get('request'));
    assert.equal(req.session_id, 'session');
    assert.equal(req.app_id, 'app');
    const { component, parameters } = req.execute;
    calls.push([component, parameters]);
    let data;
    switch (component) {
      case 'App.checkSession':
        data = { session: { user: { name: 'NG', id: 3 } } };
        break;
      case 'Medal.getList':
        data = { medals: [{ id: 5, unlocked: false }] };
        break;
      case 'Medal.unlock':
        data = { medal: { id: 5, unlocked: true } };
        break;
      case 'ScoreBoard.getScores':
        data = { scores: [{ value: 8, user: { id: 3, name: 'NG' } }] };
        break;
      case 'CloudSave.loadSlot':
        data = { slot: { url: saved ? 'https://example.org/save' : null } };
        break;
      case 'CloudSave.setData':
        saved = parameters.data;
        data = {};
        break;
      default:
        throw new Error('Unexpected component ' + component);
    }
    return Response.json({ success: true, result: { data: { success: true, ...data } } });
  };
  const hub = await start(t, createNewgroundsDriver({ appId: 'app', sessionId: 'session', fetch }), {
    ids: { achievements: { won: '5' }, slots: { progress: '1' }, leaderboards: { best: '2' } },
  });
  assert.deepEqual(await hub.achievements.unlock('won'), ok('unlocked'));
  assert(calls.some(([c, p]) => c === 'Medal.unlock' && p.id === 5));
  assert((await hub.cloudSave.write('progress', null, null)).ok);
  assert.equal((await hub.cloudSave.read('progress')).value.value, null);
  const page = await hub.leaderboard.query({ ...q, period: 'week' });
  assert(page.value.entries[0].isSelf);
  assert.deepEqual(calls.at(-1)[1], { id: 2, period: 'W', limit: 10 });
  assert.equal((await hub.leaderboard.query({ ...q, kind: 'around' })).code, 'platform.not_wired');
});
test('sim isolates players, retains legitimate conflicts, echoes real simulation events and injects faults explicitly', async (t) => {
  const driver = createSimDriver({
    owned: ['game'],
    friends: [{ playerId: 'p2' }],
    fault: (f) => (f === 'ads.rewarded' ? 'ad.daily_cap' : undefined),
  });
  const hub = await start(t, driver);
  assert.deepEqual(await hub.cloudSave.write('s', [1], null), ok({ revision: 1 }));
  assert.equal((await hub.cloudSave.write('s', [], null)).value.conflict.revision, 1);
  assert((await hub.achievements.unlock('a')).ok);
  assert((await hub.leaderboard.submit('best', 7)).ok);
  const messages = [];
  const off = hub.chat.onMessage((_, m) => messages.push(m));
  const ack = await hub.chat.send('global', 'Hello');
  assert.deepEqual(messages, [ack.value.message]);
  assert.deepEqual(await hub.chat.history('global', { limit: 1 }), ok(messages));
  off();
  driver.setSession({ signedIn: true, playerId: 'p2' });
  await hub.achievements.whenReconciled();
  assert.deepEqual(await hub.cloudSave.read('s'), ok(null));
  assert.deepEqual(await hub.achievements.list(), ok([]));
  assert.deepEqual(await hub.purchase.verifyOwnership('game'), ok(true));
  assert.equal((await hub.ads.rewarded()).code, 'ad.daily_cap');
  assert.equal((await hub.leaderboard.query(q)).value.entries[0].score, 7);
  assert((await hub.recordVideo.start()).ok);
  const clip = await hub.recordVideo.stop();
  assert((await hub.recordVideo.share(clip.value)).ok);
});

test('wx-like startup, sharing, community and UTF-8 budgets run without browser globals', async (t) => {
  for (const key of ['AbortController', 'URL', 'URLSearchParams', 'TextEncoder']) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value: undefined, configurable: true });
    t.after(() => {
      Object.defineProperty(globalThis, key, original);
    });
  }
  let query;
  const hub = await start(
    t,
    createWechatDriver({
      namespace: {
        ...mg,
        shareAppMessage(o) {
          query = o.query;
        },
      },
    }),
    { maxSaveBytes: { s: 4 } },
  );
  assert((await hub.share.shareLink({ inviteCode: 'x y' })).ok);
  assert.equal(query, 'inv=x+y');
  assert.deepEqual(
    await hub.community.openLink({ action: 'copyUrl', url: 'https://example.org/a' }),
    ok({ action: 'copyUrl' }),
  );
  assert.equal((await hub.cloudSave.write('s', '🌍', null)).code, 'save.too_large');
});
test('a storage read that spans an account change cannot issue the following native put', async (t) => {
  let id = 'first',
    writes = 0;
  const gate = Promise.withResolvers(),
    entered = Promise.withResolvers();
  const sdk = {
    user: {
      getInfo: async () => ({
        isHeyboxAppLoggedIn: true,
        authorization: { profile: 'granted' },
        userInfo: { app_user_id: id, profile: { nickname: id } },
      }),
    },
    cloud: {
      storage: {
        getStorage: () => {
          entered.resolve();
          return gate.promise;
        },
        setStorage: async () => {
          writes++;
        },
      },
    },
  };
  const hub = await start(t, createHeyboxDriver(sdk));
  const write = hub.cloudSave.write('p', { x: 1 }, null);
  await entered.promise;
  id = 'second';
  await hub.profile.requestProfile();
  gate.resolve(undefined);
  assert.equal((await write).code, 'session.changed');
  assert.equal(writes, 0);
});
