import test from 'node:test';
import assert from 'node:assert/strict';
import { fail, ok } from '@lumiogames/rhi';
import { createWechatDriver } from '@lumiogames/rhi/drivers/wechat';
import { createDouyinDriver } from '@lumiogames/rhi/drivers/douyin';
import { createTaptapDriver } from '@lumiogames/rhi/drivers/taptap';
import { createBilibiliMiniDriver } from '@lumiogames/rhi/drivers/bilibili-mini';
import { events, frame, query, start } from './runtime-fixture.mjs';
for (const [name, factory] of Object.entries({
  wechat: createWechatDriver,
  douyin: createDouyinDriver,
  taptap: createTaptapDriver,
  bilibili: createBilibiliMiniDriver,
})) {
  test(name + ' passive share, album reauthorization, StorageSync, safe area and app/audio events', async (t) => {
    const bus = events([
      'Show',
      'Hide',
      'ShareAppMessage',
      'AudioInterruptionBegin',
      'AudioInterruptionEnd',
      'LanguageChange',
      'WindowResize',
    ]);
    const stored = new Map();
    let allow = false,
      mode = 'deny',
      saves = 0,
      settings = 0,
      menu = 0,
      width = 360;
    const ns = {
      ...bus.methods,
      getWindowInfo: () => ({
        windowWidth: width,
        windowHeight: 640,
        pixelRatio: 3,
        safeArea: { top: 6, bottom: 622, right: 358, left: 1 },
      }),
      getMenuButtonBoundingClientRect: () => ({ bottom: 42 }),
      getStorageSync: (k) => stored.get(k) ?? '',
      setStorageSync: (k, v) => stored.set(k, v),
      removeStorageSync: (k) => stored.delete(k),
      showShareMenu(o) {
        menu++;
        o.success({});
      },
      getLaunchOptionsSync: () => ({ query: { invite: 'cold' } }),
      saveImageToPhotosAlbum(o) {
        saves++;
        assert.equal(o.filePath, 'temp');
        if (mode === 'save') o.success({});
        else o.fail({ errMsg: mode === 'cancel' ? 'user cancel' : 'auth deny' });
      },
      openSetting(o) {
        settings++;
        if (allow) mode = 'save';
        o.success({ authSetting: { 'scope.writePhotosAlbum': allow } });
      },
    };
    const hub = await start(
      t,
      factory({
        namespace: ns,
        inviteParam: 'invite',
        passiveShare: () => ({ title: 'Game', inviteCode: 'A &B' }),
      }),
      { region: 'cn' },
    );
    assert.equal(menu, 1);
    assert.deepEqual(bus.emit('ShareAppMessage')[0], {
      title: 'Game',
      imageUrl: undefined,
      query: 'invite=A+%26B',
    });
    assert.equal(hub.locale, 'zh-CN');
    bus.emit('LanguageChange', { language: 'zh_TW' });
    assert.equal(hub.locale, 'zh-TW');
    assert.deepEqual(hub.viewport.metrics.insets, { top: 42, bottom: 18, right: 2, left: 1 });
    width = 900;
    bus.emit('WindowResize');
    assert.equal(hub.orientation.current, 'landscape');
    assert.deepEqual(await hub.storage.get('z'), ok(null));
    for (const v of ['', '\u001erhi:', 'false']) {
      await hub.storage.set('z', v);
      assert.deepEqual(await hub.storage.get('z'), ok(v));
    }
    stored.set('z', {});
    assert.equal((await hub.storage.get('z')).code, 'input.invalid');
    await hub.storage.remove('z');
    assert(!stored.has('z'));
    assert.equal((await hub.media.saveImage({ path: 'temp' })).code, 'platform.not_granted');
    allow = true;
    assert.deepEqual(await hub.media.saveImage({ path: 'temp' }), ok('saved'));
    mode = 'cancel';
    assert.deepEqual(await hub.media.saveImage({ path: 'temp' }), ok('cancelled'));
    assert.equal(settings, 2);
    assert.equal(saves, 4);
    let changed = 0;
    hub.onChange(() => changed++);
    bus.emit('Hide');
    bus.emit('AudioInterruptionBegin');
    bus.emit('Show', {});
    assert(hub.muted);
    bus.emit('AudioInterruptionEnd');
    assert(!hub.muted);
    assert(changed > 0);
    hub.dispose();
    assert.equal(bus.count('ShareAppMessage'), 0);
  });
}
test('native button centers, replaces the previous button and cancels on outside touch or hide exactly once', async (t) => {
  const bus = events(['Hide', 'TouchStart']),
    buttons = [];
  const create = (o) => {
    const b = {
      style: o.style,
      destroyed: 0,
      onTap(fn) {
        this.tap = fn;
      },
      destroy() {
        this.destroyed++;
      },
    };
    buttons.push(b);
    return b;
  };
  const hub = await start(
    t,
    createWechatDriver({
      namespace: {
        ...bus.methods,
        getSystemInfoSync: () => ({ windowWidth: 360, windowHeight: 640 }),
        createUserInfoButton: create,
        createFeedbackButton: create,
      },
    }),
  );
  const profile = hub.profile.requestProfile();
  const feedback = hub.compliance.feedback();
  assert.equal((await profile).code, 'user.cancel');
  assert.equal(buttons[0].destroyed, 1);
  assert.deepEqual(buttons[1].style, { width: 160, height: 44, left: 100, top: 298 });
  bus.emit('TouchStart', { touches: [{ clientX: 10, clientY: 10 }] });
  assert.equal((await feedback).code, 'user.cancel');
  const again = hub.profile.requestProfile();
  bus.emit('Hide');
  assert.equal((await again).code, 'user.cancel');
  buttons[2].tap({ userInfo: { nickName: 'late' } });
  assert.equal(hub.profile.get(), null);
  assert.deepEqual(
    buttons.map((b) => b.destroyed),
    [1, 1, 1],
  );
});
test('ad units reuse loaded instances, grant on completed close only, CustomAd anchors after resize', async (t) => {
  const bus = events(['WindowResize', 'Hide', 'Show']);
  let height = 640,
    resize,
    banner;
  const ads = new Map(),
    destroyed = [];
  const hub = await start(
    t,
    createWechatDriver({
      adUnits: { rewarded: 'A', banner: 'banner' },
      rewardedPlacements: { bonus: 'B' },
      namespace: {
        ...bus.methods,
        getWindowInfo: () => ({
          windowWidth: 400,
          windowHeight: height,
          safeArea: { top: 0, left: 0, right: 400, bottom: height - 20 },
        }),
        createRewardedVideoAd({ adUnitId }) {
          assert(!ads.has(adUnitId));
          const a = {
            onClose(fn) {
              this.close = fn;
            },
            offClose(fn) {
              assert.equal(fn, this.close);
            },
            load: async () => {},
            show: async () => {},
            destroy: () => destroyed.push(adUnitId),
          };
          ads.set(adUnitId, a);
          return a;
        },
        createCustomAd({ style }) {
          banner = {
            style: { ...style, realHeight: 52 },
            show: async () => {},
            hide: async () => {},
            onResize(fn) {
              resize = fn;
            },
            offResize() {},
            destroy() {},
          };
          return banner;
        },
      },
    }),
  );
  for (const [placement, id, complete] of [
    [undefined, 'A', true],
    ['bonus', 'B', false],
    [undefined, 'A', true],
  ]) {
    const result = hub.ads.rewarded(placement);
    await frame();
    assert(hub.muted);
    bus.emit('Hide');
    ads.get(id).close({ isEnded: complete });
    const r = await result;
    assert.equal(r.ok, complete);
    assert(hub.muted);
    bus.emit('Show', {});
    assert(!hub.muted);
  }
  assert.deepEqual(destroyed, []);
  assert((await hub.ads.banner(true)).ok);
  assert.equal(banner.style.top, 568);
  assert.equal(banner.style.left, 40);
  resize({ height: 90 });
  assert.equal(banner.style.top, 530);
  banner.style.realHeight = 90;
  height = 740;
  bus.emit('WindowResize');
  assert.equal(banner.style.top, 630);
  await hub.ads.banner(false);
  hub.dispose();
  assert.deepEqual(destroyed, ['A', 'B']);
});
test('open-data shared canvas draws, pages, resizes and closes without leaking the old view', async (t) => {
  const messages = [],
    drawn = [],
    canvas = { width: 0, height: 0 };
  const hub = await start(
    t,
    createWechatDriver({
      namespace: { getOpenDataContext: () => ({ canvas, postMessage: (m) => messages.push(m) }) },
      openDataLabels: () => ({ empty: 'No friends' }),
    }),
  );
  const view = (await hub.leaderboard.openView({ ...query, scope: 'friends' })).value;
  assert.equal(view.mode, 'canvas');
  assert.equal(messages[0].kind, 'board.friends');
  assert.equal(messages[0].labels.empty, 'No friends');
  const rect = { x: 1, y: 2, w: 300, h: 200 },
    target = { drawImage: (...a) => drawn.push(a) };
  view.draw(target, rect);
  view.draw(target, rect);
  view.page(-1);
  view.close();
  view.close();
  view.draw(target, rect);
  assert.deepEqual(drawn, [
    [canvas, 1, 2, 300, 200],
    [canvas, 1, 2, 300, 200],
  ]);
  assert.deepEqual(
    messages.map((m) => m.t),
    ['show', 'resize', 'page', 'hide'],
  );
});
test('open-data preserves game-defined score rows and disposes custom canvas handles', async (t) => {
  const rows = [],
    calls = [];
  const hub = await start(
    t,
    createWechatDriver({
      namespace: {
        getOpenDataContext: () => ({}),
        setUserCloudStorage: (o) => {
          rows.push(...o.KVDataList);
          o.success({});
        },
      },
      openDataScores: (board, score, extra) => [
        { key: board, value: JSON.stringify({ v: score, p: extra.period }) },
      ],
      openDataView: async (_, view) =>
        ok({
          mode: 'canvas',
          draw: () => calls.push('draw'),
          page: () => calls.push('page'),
          close: () => calls.push(view === 'friends' ? 'friends' : 'board'),
        }),
    }),
  );
  assert((await hub.leaderboard.submit('lb_all', 9, { period: 'all' })).ok);
  assert.deepEqual(rows, [{ key: 'lb_all', value: '{"v":9,"p":"all"}' }]);
  const first = (await hub.leaderboard.openView(query)).value;
  await hub.friends.openView();
  first.page(1);
  hub.dispose();
  assert.deepEqual(calls, ['board', 'friends']);
});
test('WeData, native privacy denial and WeChat highlight budget include the configured invitation query', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let duration, args, stopped;
  const log = [];
  const rec = {
    on(n, fn) {
      if (n === 'stop') stopped = fn;
    },
    off() {},
    start(o) {
      duration = o.duration;
    },
    stop() {
      stopped({ duration: 130000 });
    },
  };
  const hub = await start(
    t,
    createWechatDriver({
      weData: true,
      inviteParam: 'invite',
      namespace: {
        getGameRecorder: () => rec,
        reportEvent: (...a) => log.push(a),
        requirePrivacyAuthorize: (o) => o.fail({ errMsg: 'privacy permission denied' }),
        operateGameRecorderVideo: (o) => {
          args = o;
          o.success({});
        },
      },
    }),
  );
  assert.equal((await hub.compliance.privacy()).code, 'user.denied_privacy');
  assert.deepEqual(await hub.analytics.track('level', { n: 1 }), ok('submitted'));
  assert.deepEqual(log, [['level', { n: 1 }]]);
  assert.equal((await hub.recordVideo.mark('jump')).code, 'input.invalid');
  assert((await hub.recordVideo.start({ durationSeconds: 130 })).ok);
  assert.equal(duration, 130);
  for (let i = 0; i < 12; i++) {
    t.mock.timers.tick(10000);
    assert((await hub.recordVideo.mark('jump')).ok);
  }
  const clip = (await hub.recordVideo.stop()).value;
  assert.equal(clip.marks.length, 12);
  await hub.recordVideo.share(clip, { inviteCode: 'A B' });
  assert.equal(args.query, 'invite=A+B');
  assert.equal(
    args.timeRange.reduce((sum, [a, b]) => sum + b - a, 0),
    60000,
  );
  assert(args.timeRange[0][0] > 0);
});
test('privacy transport failures remain distinguishable from player refusals', async (t) => {
  const h = await start(
    t,
    createWechatDriver({
      namespace: {
        requirePrivacyAuthorize: (o) => o.fail({ errCode: 'timeout', errMsg: 'privacy service timeout' }),
      },
    }),
  );
  assert.equal((await h.compliance.privacy()).code, 'net.timeout');
});
test('Douyin can obtain native consent from a profile gesture on hosts with only getPrivacySetting/onNeedPrivacyAuthorization', async (t) => {
  let need = true,
    grant = false,
    listener,
    login = 0;
  const ns = {
    getPrivacySetting: (o) => o.success({ needAuthorization: need }),
    onNeedPrivacyAuthorization: (fn) => {
      listener = fn;
    },
    login: (o) => {
      login++;
      o.success({ code: 'temporary' });
    },
    getUserProfile: (o) =>
      listener(
        ({ event }) => {
          need = event !== 'agree';
          if (need) o.fail({ errMsg: 'privacy permission is not authorized' });
          else o.success({ userInfo: { nickName: 'N' } });
        },
        { referrer: 'getUserProfile' },
      ),
  };
  const h = await start(t, createDouyinDriver({ namespace: ns, requestPrivacyConsent: async () => grant }));
  assert.equal((await h.profile.requestProfile()).code, 'user.denied_privacy');
  grant = true;
  assert.equal((await h.compliance.privacy()).code, 'user.denied_privacy');
  assert.equal(login, 0);
  assert.deepEqual(await h.profile.requestProfile(), ok({ nickname: 'N', avatarUrl: null }));
  assert.equal(login, 1);
  assert(h.session.signedIn);
});
test('Douyin denies pending privacy, retries login after consent, and maps host errors by operation', async (t) => {
  let auth,
    login = 0,
    need = true,
    grant = false,
    listener,
    rankCode = 21105,
    follow,
    feedback = 0;
  const getProfile = (o) => o.success({ userInfo: { nickName: 'TT' } });
  const hub = await start(
    t,
    createDouyinDriver({
      requestPrivacyConsent: async () => grant,
      namespace: {
        getPrivacySetting: (o) => o.success({ needAuthorization: need }),
        onNeedPrivacyAuthorization: (fn) => {
          listener = fn;
        },
        requirePrivacyAuthorize(o) {
          listener(
            ({ event }) => {
              if (event === 'agree') {
                need = false;
                o.success({});
              } else o.fail({ errMsg: 'deny' });
            },
            { referrer: 'getUserProfile' },
          );
        },
        login(o) {
          login++;
          auth = o;
        },
        getUserProfile: getProfile,
        getUserInfo: () => assert.fail(),
        getImRankList: (o) => o.fail({ errNo: rankCode }),
        openFeedback: (o) => {
          feedback++;
          o.success({});
        },
        openAwemeUserProfile: (o) => {
          follow = true;
          assert(!('awemeId' in o));
          o.success({});
        },
        checkScene: (o) => o.success({ isExist: true }),
        navigateToScene: (o) => o.success({}),
      },
    }),
  );
  assert.equal(login, 0);
  assert.equal((await hub.profile.requestProfile()).code, 'user.denied_privacy');
  assert.equal((await hub.compliance.privacy()).code, 'user.denied_privacy');
  grant = true;
  assert((await hub.compliance.privacy()).ok);
  const pending = hub.profile.requestProfile();
  await frame();
  assert.equal(login, 1);
  auth.success({ isLogin: false });
  assert.equal((await pending).code, 'user.guest');
  const fresh = hub.profile.requestProfile();
  await frame();
  assert.equal(login, 2);
  auth.success({ code: 'temporary' });
  assert.equal((await fresh).value.nickname, 'TT');
  assert(hub.revisit.homeProminent);
  for (const [n, code] of [
    [21105, 'platform.error'],
    [21112, 'platform.not_wired'],
    [21500, 'platform.not_granted'],
  ]) {
    rankCode = n;
    const r = await hub.leaderboard.openView(query);
    assert.equal(r.code, code);
    assert.equal(r.nativeCode, String(n));
  }
  assert((await hub.community.openLink({ action: 'followAccount' })).ok);
  assert(follow);
  assert((await hub.compliance.feedback()).ok);
  assert.equal(feedback, 1);
});
test('Douyin rejects short recordings, clips once and shares the actual clipped path on subsequent attempts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let stop,
    cut = 0,
    shared;
  let code = 21105;
  const rec = {
    onStop(fn) {
      stop = fn;
    },
    onError() {},
    start() {},
    stop() {
      stop({ videoPath: 'tmp/raw' });
    },
    recordClip: (o) => o.success({ index: 4 }),
    clipVideo: (o) => {
      cut++;
      assert.equal(o.path, 'tmp/raw');
      o.success({ videoPath: 'tmp/cut' });
    },
  };
  const hub = await start(
    t,
    createDouyinDriver({
      namespace: {
        getGameRecorderManager: () => rec,
        shareAppMessage: (o) => {
          shared = o;
          code ? o.fail({ errCode: code }) : o.success({});
        },
      },
    }),
  );
  await hub.recordVideo.start();
  t.mock.timers.tick(2999);
  assert.equal((await hub.recordVideo.stop()).code, 'input.invalid');
  await hub.recordVideo.start({ durationSeconds: 120 });
  t.mock.timers.tick(12000);
  await hub.recordVideo.mark('goal');
  const clip = (await hub.recordVideo.stop()).value;
  assert.equal((await hub.recordVideo.share(clip)).code, 'input.invalid');
  code = 0;
  assert((await hub.recordVideo.share(clip, { inviteCode: 'A' })).ok);
  assert.equal(cut, 1);
  assert.equal(shared.extra.videoPath, 'tmp/cut');
  assert.equal(shared.query, 'inv=A');
});
test('Bilibili waits only for protected APIs, uses zh_CN and can open its native feedback button', async (t) => {
  let login, lang;
  const hub = await start(
    t,
    createBilibiliMiniDriver({
      namespace: {
        login: (o) => {
          login = o;
        },
        getUserInfo: (o) => {
          lang = o.lang;
          o.success({ userInfo: { nickName: 'BL' } });
        },
        createFeedbackButton: () => ({ onTap: (fn) => fn({}), destroy() {} }),
      },
    }),
  );
  assert(!hub.session.signedIn);
  const waiting = hub.profile.requestProfile();
  assert.equal(lang, undefined);
  assert((await hub.compliance.feedback()).ok);
  login.success({ isLogin: true });
  assert.equal((await waiting).value.nickname, 'BL');
  assert.equal(lang, 'zh_CN');
});
test('TapTap archive reads files, keeps old revision conflicts, rejects over 10 MiB and sends friend/period boards', async (t) => {
  const archives = new Map(),
    files = new Map(),
    submitted = [];
  let queryArgs,
    logIn,
    bytesWritten = 0,
    rate = false;
  const cloud = {
    getArchiveList: (o) => (rate ? o.fail({ errCode: 400001 }) : o.success({ saves: [...archives.values()] })),
    createArchive: (o) => {
      const a = { name: o.archiveMetaData.name, uuid: '1', fileId: 'f', data: files.get(o.archiveFilePath) };
      archives.set(a.name, a);
      o.success({});
    },
    updateArchive: (o) => {
      assert.equal(o.archiveUUID, '1');
      archives.get('slot').data = files.get(o.archiveFilePath);
      o.success({});
    },
    getArchiveData: (o) => {
      assert.equal(o.archiveFileId, 'f');
      files.set(o.targetFilePath, archives.get('slot').data);
      o.success({ filePath: o.targetFilePath });
    },
  };
  const hub = await start(
    t,
    createTaptapDriver({
      periodBoards: { 1: { week: 'w' } },
      periodToken: () => '100-200',
      namespace: {
        login: (o) => {
          logIn = o;
        },
        getCloudSaveManager: () => cloud,
        getFileSystemManager: () => ({
          writeFile: (o) => {
            bytesWritten++;
            files.set(o.filePath, o.data);
            o.success({});
          },
          readFile: (o) => o.success({ data: files.get(o.filePath) }),
        }),
        getLeaderboardManager: () => ({
          submitScores: (o) => {
            submitted.push(o.scores);
            o.callback.onSuccess({
              results: [
                { leaderboardId: 'w', openid: 'me', scoreResult: { rawScore: 2, newBest: false } },
                { leaderboardId: '1', openid: 'me', scoreResult: { rawScore: 3, newBest: true } },
              ],
            });
          },
          loadLeaderboardScores: (o) => {
            queryArgs = o;
            o.callback.onSuccess({ scores: [], isTruncated: true, nextContinuationToken: 'next' });
          },
        }),
      },
    }),
  );
  const pending = hub.cloudSave.write('slot', { x: 0 }, null);
  assert.equal(bytesWritten, 0);
  logIn.success({ code: 't' });
  assert.deepEqual(await pending, ok({ revision: 1 }));
  assert.deepEqual((await hub.cloudSave.write('slot', null, null)).value.conflict.value, { x: 0 });
  assert.deepEqual(await hub.cloudSave.write('slot', 0, 1), ok({ revision: 2 }));
  assert.equal((await hub.cloudSave.write('slot', 'a'.repeat(10 * 1024 * 1024), 2)).code, 'save.too_large');
  assert.equal(bytesWritten, 2);
  rate = true;
  assert.equal((await hub.cloudSave.read('slot')).code, 'rate.limited');
  assert.equal((await hub.leaderboard.submit('1', 0)).code, 'input.invalid');
  assert.deepEqual(await hub.leaderboard.submit('1', 3), ok({ stored: 3, improved: true }));
  assert.deepEqual(
    submitted[0].map((r) => r.leaderboardId),
    ['1', 'w'],
  );
  assert.equal(
    (await hub.leaderboard.query({ ...query, scope: 'friends', period: 'week', cursor: 'previous' })).value
      .nextCursor,
    'next',
  );
  assert.equal(queryArgs.periodToken, '100-200');
  assert.equal(queryArgs.continuationToken, 'previous');
  assert.equal(queryArgs.collection, 'friends');
  assert.equal(queryArgs.leaderboardId, 'w');
  assert.equal(hub.describe('leaderboard.query', { ...query, period: 'day' }).state, 'not_wired');
});

test('WeChat native button bottom anchor and deferred destroy prevent aborting Game Club / Feedback navigation', async (t) => {
  const bus = events(['Hide', 'TouchStart']);
  const made = [];
  const create = (o) => {
    const b = {
      opts: o,
      shown: 0,
      hidden: 0,
      destroyed: 0,
      onTap(fn) {
        this.tap = fn;
      },
      offTap() {},
      show() {
        this.shown++;
      },
      hide() {
        this.hidden++;
      },
      destroy() {
        this.destroyed++;
      },
    };
    made.push(b);
    return b;
  };
  const hub = await start(
    t,
    createWechatDriver({
      button: { text: '进游戏圈', anchor: 'bottom', style: { width: 220, height: 44 } },
      namespace: {
        ...bus.methods,
        getWindowInfo: () => ({
          windowWidth: 393,
          windowHeight: 852,
          pixelRatio: 3,
          safeArea: { top: 59, left: 0, right: 393, bottom: 818 },
        }),
        getMenuButtonBoundingClientRect: () => ({ bottom: 94 }),
        createGameClubButton: create,
        createFeedbackButton: create,
      },
    }),
  );
  const p = hub.community.openLink({ action: 'gameClub' });
  assert.equal(made[0].opts.style.top, 852 - 34 - 44 - 20);
  assert.equal(made[0].opts.icon, 'green');
  assert.equal(made[0].shown, 1);

  made[0].tap({});
  assert.deepEqual(await p, ok({ action: 'gameClub' }));
  assert.equal(made[0].hidden, 1);
  assert.equal(made[0].destroyed, 0, 'must not synchronously destroy inside onTap');
  bus.emit('Hide');
  assert.equal(made[0].destroyed, 1);
  bus.emit('Hide');
  assert.equal(made[0].destroyed, 1, 'must destroy exactly once');

  // Outside touch cancels immediately and destroys synchronously
  const fb = hub.compliance.feedback();
  bus.emit('TouchStart', { touches: [{ clientX: 5, clientY: 5 }] });
  assert.equal((await fb).code, 'user.cancel');
  assert.equal(made[1].destroyed, 1);
});

test('WeChat profile checks privacy before UserInfoButton and reads getUserInfo silently when scope.userInfo is granted', async (t) => {
  let buttons = 0;
  const deniedHub = await start(
    t,
    createWechatDriver({
      namespace: {
        createUserInfoButton: () => {
          buttons++;
          return { onTap() {}, destroy() {} };
        },
        requirePrivacyAuthorize: (o) => o.fail({ errMsg: 'requirePrivacyAuthorize:fail privacy permission is not authorized' }),
      },
    }),
  );
  assert.equal((await deniedHub.profile.requestProfile()).code, 'user.denied_privacy');
  assert.equal(buttons, 0);

  const grantedHub = await start(
    t,
    createWechatDriver({
      namespace: {
        createUserInfoButton: () => {
          buttons++;
          return { onTap() {}, destroy() {} };
        },
        requirePrivacyAuthorize: (o) => o.success({}),
        getSetting: (o) => o.success({ authSetting: { 'scope.userInfo': true } }),
        getUserInfo: (o) => o.success({ userInfo: { nickName: '老街坊', avatarUrl: 'https://wx/a.png' } }),
      },
    }),
  );
  assert.deepEqual(await grantedHub.profile.requestProfile(), ok({ nickname: '老街坊', avatarUrl: 'https://wx/a.png' }));
  assert.equal(buttons, 0);
  assert.equal(grantedHub.availability('profile'), 'available');
});

test('WeChat profile requests distinguish player cancellations from replies without a nickname', async (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  let tap;
  const hub = await start(t, createWechatDriver({
    namespace: { createUserInfoButton: () => ({ onTap(fn) { tap = fn; }, destroy() {} }) },
  }));
  const request = (reply) => {
    const pending = hub.profile.requestProfile();
    tap(reply);
    return pending;
  };
  for (const errMsg of [
    'getUserInfo:fail auth deny', 'getUserInfo:fail:auth deny', 'user denied',
    'AUTH_DENIED', 'getUserInfo:fail cancel', 'user refused', '用户拒绝',
  ]) {
    assert.deepEqual(await request({ errMsg }), fail('user.cancel', errMsg));
  }
  assert.deepEqual(warnings, []);
  const unavailable = [
    { errMsg: 'getUserInfo:fail privacy permission is not authorized' },
    { errMsg: 'getUserInfo:fail api scope is not declared in the privacy agreement' },
    { errMsg: 'getUserInfo:ok' },
    { userInfo: { nickName: '' } },
    { errMsg: '' },
    {},
  ];
  for (const reply of unavailable) {
    assert.deepEqual(await request(reply), fail('platform.not_granted', reply.errMsg));
  }
  assert.deepEqual(warnings, unavailable.map(({ errMsg }) => [
    '[rhi:minigame] profile authorization unavailable:', errMsg ?? 'missing userInfo',
  ]));
  assert.equal(hub.profile.get(), null);
});

test('WeChat open-data probes usable shared canvas, forwards shareTicket, and supports openDataScale 1:1 blit', async (t) => {
  for (const broken of [() => undefined, () => ({}), () => ({ postMessage() {} }), () => { throw new Error('boom'); }]) {
    const h = await start(
      t,
      createWechatDriver({
        namespace: {
          setUserCloudStorage: (o) => o.success({}),
          getOpenDataContext: broken,
        },
      }),
    );
    assert.equal(h.availability('leaderboard.openView'), 'not_wired');
    assert.equal(h.availability('friends.openView'), 'not_wired');
  }

  const bus = events(['Show']);
  const messages = [];
  const canvas = { width: 300, height: 150 };
  const drawn = [];
  const hub = await start(
    t,
    createWechatDriver({
      openDataScale: () => ({ scale: 6.55, ox: 0, oy: 282 }),
      namespace: {
        ...bus.methods,
        getLaunchOptionsSync: () => ({ shareTicket: 'st_cold' }),
        getOpenDataContext: () => ({ canvas, postMessage: (m) => messages.push(m) }),
      },
    }),
  );
  bus.emit('Show', { shareTicket: 'st_group_hot' });
  const view = (await hub.leaderboard.openView({ ...query, scope: 'friends' })).value;
  assert.equal(messages[0].shareTicket, 'st_group_hot');
  let curT = [6.55, 0, 0, 6.55, 0, 282];
  const stack = [];
  const target = {
    imageSmoothingEnabled: true,
    save: () => stack.push([...curT]),
    restore: () => { curT = stack.pop(); },
    setTransform: (...a) => { curT = a; },
    drawImage: (...a) => drawn.push({ a, t: [...curT] }),
  };
  view.draw(target, { x: 14, y: 40, w: 152, h: 180 });
  const pw = Math.round(152 * 6.55);
  const ph = Math.round(180 * 6.55);
  assert.equal(canvas.width, pw);
  assert.equal(canvas.height, ph);
  assert.deepEqual(messages[1], { t: 'resize', w: 152, h: 180, scale: 6.55 });
  assert.deepEqual(drawn[0], { a: [canvas, 0, 0, pw, ph, Math.round(14 * 6.55), Math.round(40 * 6.55), pw, ph], t: [1, 0, 0, 1, 0, 282] });
  view.close();
});

test('WeChat timeline/favorites share, showShareImageMenu fallback, RankManager Arena Challenge and My Mini Programs revisit', async (t) => {
  const bus = events(['Show', 'ShareAppMessage', 'ShareTimeline', 'AddToFavorites']);
  const menus = [];
  const msgToFriend = [];
  const imageMenus = [];
  const appShares = [];
  const rankUpdates = [];
  const modals = [];
  let imageMenuMode = 'ok';
  let challenges = 0;
  let challengeFail = false;
  let offChallenge = 0;
  let added = false;

  const hub = await start(
    t,
    createWechatDriver({
      inviteParam: 'inv',
      rankScoreKey: 'best_day',
      passiveShare: () => ({ title: '老八煎饼摊', inviteCode: 'WX88' }),
      namespace: {
        ...bus.methods,
        showShareMenu: (o) => { menus.push(o); o.success?.({}); },
        setMessageToFriendQuery: (o) => msgToFriend.push(o),
        shareAppMessage: (o) => appShares.push(o),
        showShareImageMenu: (o) => {
          imageMenus.push(o);
          if (imageMenuMode === 'ok') o.success?.({});
          else if (imageMenuMode === 'cancel') o.fail?.({ errMsg: 'showShareImageMenu:fail cancel' });
          else o.fail?.({ errMsg: 'showShareImageMenu:fail unsupported' });
        },
        setUserCloudStorage: (o) => o.success?.({}),
        getRankManager: () => ({
          update: (o) => { rankUpdates.push({ scoreKey: o.scoreKey, score: o.score }); o.success?.({}); },
          createChallenge: (o) => {
            challenges++;
            if (challengeFail) o.fail?.({ errMsg: 'scoreKey not ready' });
            else o.success?.({});
          },
          onChallengeStart() {},
          offChallengeStart() { offChallenge++; },
        }),
        checkIsAddedToMyMiniProgram: (o) => o.success?.({ added }),
        showModal: (o) => { modals.push(o); o.success?.({ confirm: true }); },
      },
    }),
  );

  // Timeline & Favorites & MessageToFriend
  assert.deepEqual(menus[0].menus, ['shareAppMessage', 'shareTimeline']);
  assert.deepEqual(bus.emit('ShareTimeline')[0], { title: '老八煎饼摊', query: 'inv=WX88' });
  assert.deepEqual(bus.emit('AddToFavorites')[0], { title: '老八煎饼摊', query: 'inv=WX88' });
  assert.deepEqual(msgToFriend, [{ shareMessageToFriendScene: 1 }]);

  // ShareAppMessage / share.link forward default 5:4 imageUrl while ShareTimeline respects timelineImageUrl override
  const imgBus = events(['ShareAppMessage', 'ShareTimeline']);
  const imgShares = [];
  const imgHub = await start(
    t,
    createWechatDriver({
      passiveShare: () => ({ title: '老八煎饼摊', inviteCode: 'IMG1', imageUrl: 'assets/wx-5x4.jpg', timelineImageUrl: '' }),
      namespace: {
        ...imgBus.methods,
        shareAppMessage: (o) => imgShares.push(o),
      },
    }),
  );
  assert.equal(imgBus.emit('ShareAppMessage')[0].imageUrl, 'assets/wx-5x4.jpg');
  assert.equal('imageUrl' in imgBus.emit('ShareTimeline')[0], false);
  await imgHub.share.shareLink({ title: '来摊饼', inviteCode: 'IMG1' });
  assert.equal(imgShares[0].imageUrl, 'assets/wx-5x4.jpg');
  imgHub.dispose();

  // showShareImageMenu ok / cancel / fallback
  assert.deepEqual(await hub.share.shareImage({ title: '战绩', path: 'wxfile://c.png' }), ok('opened'));
  assert.equal(imageMenus[0].needShowEntrance, true);
  imageMenuMode = 'cancel';
  assert.equal((await hub.share.shareImage({ title: '战绩', path: 'wxfile://c.png' })).code, 'user.cancel');
  imageMenuMode = 'fail';
  assert.deepEqual(await hub.share.shareImage({ title: '战绩', path: 'wxfile://c.png' }), ok('requested'));
  assert.equal(appShares.length, 1);

  // RankManager update + createChallenge + fallback
  assert((await hub.leaderboard.submit('bestDay', 260)).ok);
  assert.deepEqual(rankUpdates, [{ scoreKey: 'best_day', score: 260 }]);
  assert.deepEqual(await hub.share.shareLink({ title: '下战书', text: '下战书：一天 26.0 元' }), ok('opened'));
  assert.equal(challenges, 1);
  challengeFail = true;
  assert.deepEqual(await hub.share.shareLink({ title: '下战书', text: '下战书：再来' }), ok('requested'));
  assert.equal(rankUpdates.length, 2);
  assert.equal(appShares.length, 2);

  // My Mini Programs revisit
  assert.deepEqual(await hub.revisit.check(), ok(false));
  assert((await hub.revisit.open()).ok);
  assert.equal(modals.length, 1);
  added = true;
  bus.emit('Show', { scene: 1104 });
  assert.deepEqual(await hub.revisit.check(), ok(true));
  assert((await hub.revisit.open()).ok);
  assert.equal(modals.length, 1);

  hub.dispose();
  assert.equal(bus.count('ShareTimeline'), 0);
  assert.equal(bus.count('AddToFavorites'), 0);
  assert.equal(offChallenge, 1);
});
