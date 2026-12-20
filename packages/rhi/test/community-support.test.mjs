import test from 'node:test';
import assert from 'node:assert/strict';
import { ok } from '@lumiogames/rhi';
import { createWebDriver } from '@lumiogames/rhi/drivers/web';
import { createLumioDriver } from '@lumiogames/rhi/drivers/lumio';
import { createHeyboxDriver } from '@lumiogames/rhi/drivers/heybox';
import { createWechatDriver } from '@lumiogames/rhi/drivers/wechat';
import { createDouyinDriver } from '@lumiogames/rhi/drivers/douyin';
import { createCrazyGamesDriver } from '@lumiogames/rhi/drivers/crazygames';
import { createPokiDriver } from '@lumiogames/rhi/drivers/poki';
import { createRedditDevvitDriver } from '@lumiogames/rhi/drivers/reddit-devvit';
import { browser, start } from './runtime-fixture.mjs';

const ENTRIES = {
  site: { url: 'https://lumiogames.cn/', qrImage: null },
  group: { url: 'https://lumiogames.cn/group', qrImage: null },
  feedback: { url: 'https://lumiogames.cn/group', qrImage: null },
  terms: { url: 'https://lumiogames.cn/legal/terms', qrImage: null },
  privacy: { url: 'https://lumiogames.cn/legal/privacy', qrImage: null },
};

test('hostMuted ignores transient window blur while pointerdown/touchstart/keydown restores blurred focus', async (t) => {
  const b = browser();
  const base = createWebDriver({ window: b.window });
  let ctx;
  const hub = await start(t, {
    ...base,
    connect(c) {
      ctx = c;
      return base.connect(c);
    },
  });
  const hostChanges = [];
  const allChanges = [];
  hub.onHostMuteChange((v) => hostChanges.push(v));
  hub.onMuteChange((v) => allChanges.push(v));

  b.emit('blur');
  assert.equal(hub.muted, true);
  assert.equal(hub.hostMuted, false);
  assert.deepEqual(hostChanges, []);

  // Embedded WebView iframe with pointerdown preventDefault() recovers focus without window.focus event
  b.emit('pointerdown');
  assert.equal(hub.muted, false);
  assert.equal(hub.hostMuted, false);

  b.emit('blur');
  assert.equal(hub.muted, true);
  b.emit('touchstart');
  assert.equal(hub.muted, false);

  b.emit('blur');
  assert.equal(hub.muted, true);
  b.emit('keydown');
  assert.equal(hub.muted, false);

  // Explicit host mute (e.g. CrazyGames settings.muteAudio or ad) flips hostMuted
  ctx.setMuted(true);
  assert.equal(hub.hostMuted, true);
  ctx.setMuted(false);
  assert.equal(hub.hostMuted, false);
  assert.deepEqual(hostChanges, [true, false]);
  assert.deepEqual(allChanges, [true, false, true, false, true, false, true, false]);
});

test('SDK community & support rules adapt automatically per platform (Web, Lumio, Heybox, WeChat, Douyin, CrazyGames, Poki, Devvit)', async (t) => {
  // 1. Web: top-level uses openUrl; embedded iframe uses copyUrl
  const topWin = browser();
  const opened = [];
  topWin.window.open = () => {
    const popup = { opener: {}, location: { replace: (u) => opened.push(u) } };
    return popup;
  };
  const webTop = await start(t, createWebDriver({ window: topWin.window }), { communityEntries: ENTRIES });
  assert.equal(webTop.community.describeEntry('group').action, 'openUrl');
  assert.deepEqual(await webTop.community.openEntry('group'), ok({ action: 'openUrl' }));
  assert.deepEqual(opened, ['https://lumiogames.cn/group']);
  assert.equal(webTop.support.canTrigger(), false);

  const iframeWin = browser();
  iframeWin.window.top = {};
  const copied = [];
  const webIframe = await start(
    t,
    createWebDriver({ window: iframeWin.window, manualCopy: async (s) => copied.push(s) }),
    { communityEntries: ENTRIES },
  );
  assert.equal(webIframe.community.describeEntry('group').action, 'copyUrl');
  assert.deepEqual(await webIframe.community.openEntry('group'), ok({ action: 'copyUrl' }));
  assert.deepEqual(copied, ['https://lumiogames.cn/group']);

  // 2. Lumio: embedded shell uses copyUrl for links and native report overlay for feedback
  const lumioCopied = [];
  const lumioBridge = {
    disposed: false,
    dispose() {},
    onDisposed: () => () => {},
    onLocaleChange: () => () => {},
    onSessionChange: () => () => {},
    session: {
      signedIn: true,
      locale: 'zh-CN',
      gameLocale: 'zh-CN',
      capabilities: { overlay: 'available' },
      self: { playerId: 'p1', nickname: 'L' },
    },
    overlay: { open: async () => ({ ok: true, value: { opened: true } }) },
    loading: { ready: async () => ({ ok: true, value: undefined }) },
    players: {},
    achievements: {},
    leaderboard: {},
    analytics: {},
    save: { read: async () => ({ ok: true, value: null }), write: async () => ({ ok: true, value: { revision: 1 } }) },
    chat: { send: async () => ({ ok: true, value: { seq: 1 } }), history: async () => ({ ok: true, value: [] }), onMessage: () => () => {} },
  };
  const lumio = await start(
    t,
    createLumioDriver({ connect: async () => lumioBridge, manualCopy: async (s) => lumioCopied.push(s) }),
    { communityEntries: ENTRIES },
  );
  assert.equal(lumio.community.describeEntry('group').action, 'copyUrl');
  assert.equal(lumio.community.describeEntry('feedback').action, 'feedback');
  assert.deepEqual(await lumio.community.openEntry('site'), ok({ action: 'copyUrl' }));
  assert.deepEqual(lumioCopied, ['https://lumiogames.cn/']);

  // 3. Heybox: hides external site/terms/privacy/feedback, exposes group via openPost (post_detail -> editor -> follow),
  //    and support triggers appreciation -> followAccount fallback when unsupported
  const hbLog = [];
  let appreciateUnsupported = true;
  const hbHub = await start(
    t,
    createHeyboxDriver({
      user: {
        getInfo: async () => ({ isHeyboxAppLoggedIn: true, userInfo: { app_user_id: 'u1' } }),
        showAppreciation: async () => {
          hbLog.push('appreciation');
          if (appreciateUnsupported) throw { code: 'REQUEST_UNSUPPORTED' };
        },
        requestFollowAuthor: async () => hbLog.push('follow'),
      },
      post: {
        get: async () => ({ id: '9988' }),
        comments: { openEditor: async () => hbLog.push('editor') },
      },
      navigation: {
        openAppPage: async (o) => hbLog.push(`nav:${o.target}:${o.linkId}`),
      },
    }),
    { communityEntries: ENTRIES },
  );
  assert.equal(hbHub.community.canOpen('group'), true);
  assert.equal(hbHub.community.describeEntry('group').action, 'openPost');
  for (const hidden of ['site', 'feedback', 'terms', 'privacy']) {
    assert.equal(hbHub.community.canOpen(hidden), false, hidden);
    assert.equal(hbHub.community.describeEntry(hidden).state, 'off', hidden);
  }
  assert.deepEqual(await hbHub.community.openEntry('group'), ok({ action: 'openPost' }));
  assert.deepEqual(hbLog, ['nav:post_detail:9988']);

  assert.deepEqual(hbHub.support.describe(), { state: 'available', kind: 'appreciation' });
  assert.deepEqual(await hbHub.support.trigger(), ok({ kind: 'followAccount' }));
  assert.deepEqual(hbLog.slice(1), ['appreciation', 'follow']);
  // After REQUEST_UNSUPPORTED, appreciation is automatically dropped so future describe() directly reports followAccount
  assert.deepEqual(hbHub.support.describe(), { state: 'available', kind: 'followAccount' });
  appreciateUnsupported = false;

  // 4. WeChat: group -> gameClub, feedback -> native feedback, site -> off by default (serviceChat when enabled),
  //    privacy -> native openPrivacyContract (never copyUrl), terms -> off
  const wxCalls = [];
  const makeWxNs = (withPrivacyContract = true) => ({
    getSystemInfoSync: () => ({ windowWidth: 375, windowHeight: 812, language: 'zh_CN' }),
    setClipboardData: ({ data, success }) => {
      wxCalls.push(`copy:${data}`);
      success({});
    },
    ...(withPrivacyContract
      ? {
          openPrivacyContract: ({ success }) => {
            wxCalls.push('openPrivacyContract');
            success({});
          },
        }
      : {}),
    openCustomerServiceConversation: ({ success }) => {
      wxCalls.push('serviceChat');
      success({});
    },
    createGameClubButton: () => ({
      onTap(cb) {
        queueMicrotask(() => cb({}));
      },
      destroy() {},
    }),
    createFeedbackButton: () => ({
      onTap(cb) {
        queueMicrotask(() => cb({}));
      },
      destroy() {},
    }),
  });
  const wxDefault = await start(t, createWechatDriver({ namespace: makeWxNs(true) }), { communityEntries: ENTRIES });
  assert.equal(wxDefault.community.describeEntry('group').action, 'gameClub');
  assert.equal(wxDefault.community.describeEntry('feedback').action, 'feedback');
  assert.equal(wxDefault.community.describeEntry('site').state, 'off');
  assert.equal(wxDefault.community.describeEntry('terms').state, 'off');
  assert.equal(wxDefault.community.describeEntry('privacy').action, 'openPrivacy');
  assert.deepEqual(await wxDefault.community.openEntry('group'), ok({ action: 'gameClub' }));
  assert.deepEqual(await wxDefault.community.openEntry('privacy'), ok({ action: 'openPrivacy' }));
  assert.deepEqual(wxCalls, ['openPrivacyContract']);

  const wxNoPrivacyApi = await start(t, createWechatDriver({ namespace: makeWxNs(false) }), { communityEntries: ENTRIES });
  assert.equal(wxNoPrivacyApi.community.describeEntry('privacy').state, 'off');

  const wxWithService = await start(t, createWechatDriver({ namespace: makeWxNs(true), serviceChat: true }), {
    communityEntries: ENTRIES,
  });
  assert.equal(wxWithService.community.describeEntry('site').action, 'serviceChat');

  // 5. Douyin: group -> followAccount, feedback -> feedback, site -> off, terms/privacy -> copyUrl;
  //    support -> followAccount when rewarded ad unit not configured, or when allowAd: false
  const ttCalls = [];
  const douyin = await start(
    t,
    createDouyinDriver({
      namespace: {
        getSystemInfoSync: () => ({ windowWidth: 375, windowHeight: 812, language: 'zh_CN' }),
        openAwemeUserProfile: ({ success }) => {
          ttCalls.push('follow');
          success({});
        },
        openFeedback: ({ success }) => {
          ttCalls.push('feedback');
          success({});
        },
        setClipboardData: ({ data, success }) => {
          ttCalls.push(`copy:${data}`);
          success({});
        },
      },
    }),
    { communityEntries: ENTRIES },
  );
  assert.equal(douyin.community.describeEntry('group').action, 'followAccount');
  assert.equal(douyin.community.describeEntry('feedback').action, 'feedback');
  assert.equal(douyin.community.describeEntry('site').state, 'off');
  assert.equal(douyin.community.describeEntry('privacy').action, 'copyUrl');
  assert.deepEqual(douyin.support.describe(), { state: 'available', kind: 'followAccount' });
  assert.deepEqual(await douyin.support.trigger(), ok({ kind: 'followAccount' }));
  assert.deepEqual(ttCalls, ['follow']);

  // 6. CrazyGames & Poki: nativeCommunityOnly hides all external links while support uses rewardedAd
  const cg = await start(
    t,
    createCrazyGamesDriver({
      sdk: {
        init: async () => {},
        environment: 'crazygames',
        game: { gameplayStart() {}, gameplayStop() {} },
        ad: { requestAd: (_kind, cb) => cb.adFinished() },
      },
    }),
    { communityEntries: ENTRIES },
  );
  assert.equal(cg.community.canOpen('group'), false);
  assert.equal(cg.community.canOpen('site'), false);
  assert.deepEqual(cg.support.describe(), { state: 'available', kind: 'rewardedAd' });
  assert.deepEqual(await cg.support.trigger(), ok({ kind: 'rewardedAd' }));
  assert.equal(cg.support.canTrigger({ allowAd: false }), false);

  const poki = await start(
    t,
    createPokiDriver({
      sdk: {
        init: async () => {},
        gameLoadingFinished() {},
        gameplayStart() {},
        gameplayStop() {},
        rewardedBreak: async () => true,
      },
    }),
    { communityEntries: ENTRIES },
  );
  assert.equal(poki.community.canOpen('group'), false);
  assert.deepEqual(poki.support.describe(), { state: 'available', kind: 'rewardedAd' });

  // 7. Reddit Devvit: allows /r/ links, blocks off-Reddit URLs
  const devvitNav = [];
  const devvit = await start(
    t,
    createRedditDevvitDriver({
      request: async () => ok({ identity: { signedIn: true, playerId: 't2_1' }, flair: false }),
      navigateTo: (u) => devvitNav.push(u),
      showForm: () => devvitNav.push('form'),
    }),
    {
      communityEntries: {
        ...ENTRIES,
        group: { url: 'https://www.reddit.com/r/LaobaJianbing', qrImage: null },
      },
    },
  );
  assert.equal(devvit.community.canOpen('group'), true);
  assert.equal(devvit.community.canOpen('site'), false);
  assert.equal(devvit.community.describeEntry('feedback').action, 'feedback');
  assert.deepEqual(await devvit.community.openEntry('group'), ok({ action: 'openUrl' }));
  assert.deepEqual(devvitNav, ['https://www.reddit.com/r/LaobaJianbing']);
});
