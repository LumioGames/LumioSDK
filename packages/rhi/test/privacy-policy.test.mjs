import test from 'node:test';
import assert from 'node:assert/strict';
import { createRhiHub, embeddedHints, fail, ok, privacyScopeOfFeature } from '@lumiogames/rhi';
import { createBilibiliMiniDriver } from '@lumiogames/rhi/drivers/bilibili-mini';
import { createBilibiliToyDriver } from '@lumiogames/rhi/drivers/bilibili-toy';
import { createCapacitorMobileDriver } from '@lumiogames/rhi/drivers/capacitor-mobile';
import { createCrazyGamesDriver } from '@lumiogames/rhi/drivers/crazygames';
import { createDouyinDriver } from '@lumiogames/rhi/drivers/douyin';
import { createHeyboxDriver } from '@lumiogames/rhi/drivers/heybox';
import { createLumioDriver } from '@lumiogames/rhi/drivers/lumio';
import { createNewgroundsDriver } from '@lumiogames/rhi/drivers/newgrounds';
import { createPokiDriver } from '@lumiogames/rhi/drivers/poki';
import { createRedditDevvitDriver } from '@lumiogames/rhi/drivers/reddit-devvit';
import { createSimDriver } from '@lumiogames/rhi/drivers/sim';
import { createSteamDriver } from '@lumiogames/rhi/drivers/steam';
import { createTaptapDriver } from '@lumiogames/rhi/drivers/taptap';
import { createWebDriver } from '@lumiogames/rhi/drivers/web';
import { createWechatDriver } from '@lumiogames/rhi/drivers/wechat';
import { createXiaohongshuDriver } from '@lumiogames/rhi/drivers/xiaohongshu';
import { frame, start } from './runtime-fixture.mjs';

const none = { mode: 'none', gatedScopes: [], autoPromptScopes: [], allowAccountProbeBeforeConsent: true };
const shell = { ...none, mode: 'platform' };
const personal = { mode: 'required', gatedScopes: ['personal'], autoPromptScopes: [], allowAccountProbeBeforeConsent: false };
const native = { ...personal, mode: 'platform', autoPromptScopes: ['personal'] };
const mobile = { ...none, mode: 'required', gatedScopes: ['ads'], autoPromptScopes: ['ads'] };
const external = { ...none, mode: 'required', gatedScopes: ['analytics'] };
const analytics = () => ok('delivered');
const needsPrivacy = { state: 'need_consent', code: 'user.denied_privacy' };

test('every driver declares a policy, resolved and frozen before connecting to a host', () => {
  const cases = [
    [createWechatDriver(), native],
    [createDouyinDriver(), native],
    [createTaptapDriver(), personal],
    [createBilibiliMiniDriver(), personal],
    [createTaptapDriver({ namespace: { requirePrivacyAuthorize() {} } }), personal],
    [createBilibiliMiniDriver({ namespace: { requirePrivacyAuthorize() {} } }), personal],
    [createSimDriver(), personal],
    [createCapacitorMobileDriver({ platform: 'ios', plugins: { AdMob: {} } }), mobile],
    [createCapacitorMobileDriver({ platform: 'android', plugins: {} }), none],
    [createLumioDriver(), shell],
    [createPokiDriver(), shell],
    [createWebDriver({ host: 'youtube-playables' }), shell],
    [createWebDriver(), none],
    [createBilibiliToyDriver(), none],
    [createHeyboxDriver({}), none],
    [createXiaohongshuDriver(), none],
    [createSteamDriver({}), none],
    [createRedditDevvitDriver(), none],
  ];
  for (const driver of [createCrazyGamesDriver(), createNewgroundsDriver({ appId: 'game' })]) {
    assert.equal(driver.privacyForExternalAnalytics, true);
    cases.push([driver, none], [driver, external, { analytics }], [driver, external, { privacy: 'required' }]);
  }
  for (const [driver, expected, options] of cases) {
    const hub = createRhiHub(driver, options);
    const { policy, status, consented } = hub.privacy;
    assert.ok(driver.privacyPolicy, driver.id);
    assert.deepEqual(policy, expected, driver.id);
    assert.equal(hub.uiHints.privacy, policy.mode, driver.id);
    assert.equal(status, expected.gatedScopes.length ? 'unknown' : 'not_required', driver.id);
    assert.equal(consented, !expected.gatedScopes.length, driver.id);
    assert.ok([policy, policy.gatedScopes, policy.autoPromptScopes].every(Object.isFrozen), driver.id);
  }
});

test('policy defaults, partial overrides and legacy platform hints respect the shell boundary', () => {
  const legacy = { id: 'legacy', uiHints: embeddedHints, connect: () => ({ handlers: {} }) };
  assert.deepEqual(createRhiHub(legacy, { privacy: 'required' }).privacy.policy, personal);
  assert.deepEqual(createRhiHub(legacy, { privacy: 'platform' }).privacy.policy, native);
  assert.deepEqual(createRhiHub({ ...legacy, privacyForExternalAnalytics: true }, { analytics }).privacy.policy, external);
  assert.deepEqual(createRhiHub(createWechatDriver(), { privacy: 'none' }).privacy.policy, native);
  assert.deepEqual(createRhiHub(createTaptapDriver({ uiHints: { privacy: 'none' } })).privacy.policy, none);
  assert.deepEqual(createRhiHub(createLumioDriver(), { privacy: 'required', privacyPolicy: mobile }).privacy.policy, shell);
  assert.deepEqual(createRhiHub(createSimDriver(), { privacyPolicy: { mode: 'none' } }).privacy.policy, none);
  const gatedScopes = ['ads'];
  const autoPromptScopes = ['ads'];
  const driver = { ...legacy, privacyPolicy: { mode: 'required', gatedScopes } };
  const hub = createRhiHub(driver, { privacyPolicy: { autoPromptScopes } });
  gatedScopes.push('personal');
  autoPromptScopes.length = 0;
  assert.deepEqual(hub.privacy.policy, mobile);
  assert.throws(() => hub.privacy.policy.gatedScopes.push('analytics'), TypeError);
  assert.throws(() => { hub.privacy.policy.mode = 'none'; }, TypeError);
});

test('the pure feature map and hub facade classify exactly the protected operations', () => {
  const { privacy } = createRhiHub(createSimDriver({ privacyPolicy: { gatedScopes: ['personal', 'ads', 'analytics'] } }));
  const groups = [
    ['personal', [
      'profile', 'cloudSave.read', 'cloudSave.write', 'leaderboard.submit', 'leaderboard.query',
      'leaderboard.openView', 'friends.list', 'friends.openView', 'friends.presence', 'chat.send',
      'chat.history', 'chat.onMessage', 'media.saveImage', 'achievements.list', 'achievements.unlock',
    ]],
    ['ads', ['ads.rewarded', 'ads.interstitial', 'ads.banner']],
    ['analytics', ['analytics.track', 'analytics.flush']],
    [null, [
      'session', 'locale', 'profile.refresh', 'storage.get', 'storage.set', 'storage.remove', 'orientation.request',
      'fullscreen.toggle', 'share.copyLink', 'share.post', 'share.link', 'share.image', 'share.invite',
      'share.launchParams', 'community.link', 'community.getPost', 'community.qrCode', 'haptics.impact',
      'studio.openGame', 'studio.openMoreGames', 'studio.getAuthorProfile', 'studio.getSharedFlag',
      'studio.setSharedFlag', 'growth.checkTask', 'growth.triggerTask', 'revisit.check', 'revisit.open',
      'shortcut.add', 'recordVideo.start', 'recordVideo.mark', 'recordVideo.stop', 'recordVideo.share',
      'purchase.verifyOwnership', 'compliance.privacy', 'compliance.ageTip', 'compliance.healthTip',
      'compliance.feedback', 'loading.ready', 'gameplay.active',
    ]],
  ];
  for (const [scope, features] of groups) {
    for (const feature of features) {
      assert.equal(privacyScopeOfFeature(feature), scope, feature);
      assert.equal(privacy.scopeOf(feature), scope, feature);
      assert.equal(privacy.isFeatureAllowed(feature), scope === null, feature);
    }
  }
  privacy.restore('granted');
  for (const [, features] of groups)
    for (const feature of features) assert.ok(privacy.isFeatureAllowed(feature), feature);
});

test('WeChat first launch serves all three native ad formats and WeData without login or a privacy prompt', async (t) => {
  const calls = [];
  const modal = ({ adUnitId }) => ({
    onClose(fn) { this.close = fn; },
    async show() {
      calls.push(adUnitId);
      this.close({ isEnded: true });
    },
  });
  const hub = await start(t, createWechatDriver({
    adUnits: { rewarded: 'r', interstitial: 'i', banner: 'b' },
    weData: true,
    namespace: {
      login: () => calls.push('login'),
      requirePrivacyAuthorize: (o) => { calls.push('privacy'); o.fail({ errMsg: 'denied' }); },
      createUserInfoButton: () => assert.fail('profile is only requested on a gesture'),
      createRewardedVideoAd: modal,
      createInterstitialAd: modal,
      createCustomAd: ({ adUnitId }) => ({ style: { realHeight: 50 }, show: async () => calls.push(adUnitId) }),
      reportEvent: (name, props) => calls.push([name, props]),
    },
  }));
  assert.ok(hub.privacy.isScopeAllowed('ads'));
  assert.ok(hub.privacy.isScopeAllowed('analytics'));
  assert.equal(hub.privacy.isScopeAllowed('personal'), false);
  assert.equal(hub.privacy.isFeatureAllowed('leaderboard.openView'), false);
  assert.equal(hub.availability('profile'), 'need_consent');
  assert.ok(hub.canRequest('profile'));
  assert.deepEqual(await hub.ads.rewarded(), ok('rewarded'));
  assert.deepEqual(await hub.ads.interstitial(), ok('finished'));
  assert.deepEqual(await hub.ads.banner(true), ok());
  assert.deepEqual(await hub.analytics.track('start', { day: 1 }), ok('submitted'));
  assert.deepEqual(calls, ['r', 'i', 'b', ['start', { day: 1 }]]);
  assert.equal(hub.privacy.status, 'unknown');
  assert.equal((await hub.privacy.request()).code, 'user.denied_privacy');
  assert.equal(hub.privacy.status, 'denied');
  assert.deepEqual(await hub.ads.rewarded(), ok('rewarded'));
  assert.deepEqual(await hub.analytics.track('retry'), ok('submitted'));
});

test('WeChat reports the privacy decision behind a profile gesture and starts the deferred login only once', async (t) => {
  const logins = [];
  let agree = false;
  const hub = await start(t, createWechatDriver({
    namespace: {
      login: (o) => logins.push(o),
      requirePrivacyAuthorize: (o) => agree ? o.success({}) : o.fail({ errMsg: 'privacy denied' }),
      createUserInfoButton: () => ({ onTap: (fn) => fn({ userInfo: { nickName: 'Player' } }), destroy() {} }),
    },
  }));
  assert.equal((await hub.profile.requestProfile()).code, 'user.denied_privacy');
  assert.equal(hub.privacy.status, 'denied');
  assert.equal(logins.length, 0);
  agree = true;
  const profile = await hub.profile.requestProfile();
  assert.deepEqual(profile, ok({ nickname: 'Player', avatarUrl: null }));
  assert.equal(hub.privacy.status, 'granted');
  assert.ok(hub.privacy.isFeatureAllowed('friends.openView'));
  assert.equal(logins.length, 1);
  logins[0].success({ code: 'temporary' });
  await frame();
  assert.ok(hub.session.signedIn);
  assert.deepEqual(hub.profile.get(), profile.value);
  assert.deepEqual(await hub.privacy.request(), ok());
  assert.equal(logins.length, 1);
});

test('the mini-game account probe respects restored consent, hub overrides and disposal', async (t) => {
  let logins = 0;
  const driver = createWechatDriver({
    namespace: { login: (o) => { logins++; o.success({ code: 'temporary' }); } },
  });
  const hub = await start(t, driver);
  hub.dispose();
  hub.privacy.restore('granted');
  assert.equal(logins, 0);
  assert.ok((await hub.init()).ok);
  assert.equal(logins, 1);
  const fromStorage = await start(t, driver);
  fromStorage.privacy.restore('denied');
  assert.equal(logins, 1);
  fromStorage.privacy.restore('granted');
  assert.equal(logins, 2);
  await start(t, driver, { privacyPolicy: { allowAccountProbeBeforeConsent: true } });
  assert.equal(logins, 3);
});

test('Douyin verifies native privacy from a profile-only gesture before granting the personal scope', async (t) => {
  let granted = false;
  const hub = await start(t, createDouyinDriver({
    namespace: {
      onNeedPrivacyAuthorization() {},
      getPrivacySetting: (o) => o.success({ needAuthorization: !granted }),
      login: (o) => o.success({ code: 'temporary' }),
      getUserProfile: (o) => granted
        ? o.success({ userInfo: { nickName: 'Player' } })
        : o.fail({ errMsg: 'privacy permission is not authorized' }),
    },
  }));
  assert.equal((await hub.profile.requestProfile()).code, 'user.denied_privacy');
  assert.equal(hub.privacy.status, 'denied');
  granted = true;
  assert.ok((await hub.profile.requestProfile()).ok);
  assert.equal(hub.privacy.status, 'granted');
  assert.ok(hub.session.signedIn);
});

test('Douyin prompts on a profile gesture before login when a native preflight is available', async (t) => {
  const calls = [];
  let agree = false, authorized = false;
  const hub = await start(t, createDouyinDriver({
    namespace: {
      getPrivacySetting: (o) => o.success({ needAuthorization: !authorized }),
      requirePrivacyAuthorize(o) {
        calls.push('privacy');
        if (!agree) return o.fail({ errMsg: 'privacy denied' });
        authorized = true;
        o.success({});
      },
      login(o) { calls.push('login'); o.success({ code: 'temporary' }); },
      getUserProfile(o) { calls.push('profile'); o.success({ userInfo: { nickName: 'Player' } }); },
    },
  }));
  assert.equal(hub.availability('profile'), 'need_consent');
  assert.equal((await hub.profile.requestProfile()).code, 'user.denied_privacy');
  assert.equal(hub.privacy.status, 'denied');
  assert.deepEqual(calls, ['privacy']);
  agree = true;
  assert.deepEqual(await hub.profile.requestProfile(), ok({ nickname: 'Player', avatarUrl: null }));
  assert.equal(hub.privacy.status, 'granted');
  assert.deepEqual(calls, ['privacy', 'privacy', 'login', 'profile']);
});

test('mini-game personal consent leaves external anonymous analytics and non-personal actions available', async (t) => {
  for (const create of [createWechatDriver, createDouyinDriver, createTaptapDriver, createBilibiliMiniDriver]) {
    let logins = 0;
    const hub = await start(t, create({ namespace: { login: () => { logins++; } } }), { analytics });
    hub.privacy.restore('denied');
    assert.deepEqual(await hub.analytics.track('launch'), ok('delivered'));
    assert.deepEqual(await hub.storage.set('local', 'v'), ok());
    assert.equal(hub.privacy.isFeatureAllowed('profile'), false);
    assert.equal(hub.privacy.isFeatureAllowed('ads.rewarded'), true);
    assert.equal(logins, 0, hub.driver.id);
  }
});

test('AdMob keeps game services and analytics available and shares UMP and ATT across ad displays', async (t) => {
  const log = [];
  const listeners = new Map();
  const consent = Promise.withResolvers();
  const hub = await start(t, createCapacitorMobileDriver({
    platform: 'ios',
    requestTracking: true,
    adUnits: { rewarded: 'r', banner: 'b' },
    plugins: {
      GameCenter: {
        currentPlayer: async () => ({ signedIn: true, playerId: 'player' }),
        readSave: async () => null,
      },
      AdMob: {
        async addListener(name, fn) {
          listeners.set(name, fn);
          return { remove: () => listeners.delete(name) };
        },
        requestConsentInfo: async () => {
          log.push('ump');
          return { status: 'REQUIRED', canRequestAds: false, isConsentFormAvailable: true };
        },
        showConsentForm: async () => consent.promise,
        trackingAuthorizationStatus: async () => ({ status: 'notDetermined' }),
        requestTrackingAuthorization: async () => log.push('att'),
        initialize: async () => log.push('init'),
        prepareRewardVideoAd: async () => log.push('prepare'),
        showRewardVideoAd: async () => {
          log.push('rewarded');
          listeners.get('onRewardedVideoAdReward')();
          listeners.get('onRewardedVideoAdDismissed')();
        },
        showBanner: async () => log.push('banner'),
        removeBanner: async () => log.push('hide'),
      },
    },
  }), { analytics });
  assert.deepEqual(hub.privacy.policy, mobile);
  assert.ok(hub.privacy.isScopeAllowed('personal'));
  assert.ok(hub.privacy.isScopeAllowed('analytics'));
  assert.equal(hub.privacy.isScopeAllowed('ads'), false);
  assert.ok(hub.canUse('ads.rewarded'));
  assert.ok(hub.support.canTrigger());
  assert.deepEqual(await hub.cloudSave.read('main'), ok(null));
  assert.deepEqual(await hub.analytics.track('first_frame'), ok('delivered'));
  assert.deepEqual(await hub.ads.banner(false), ok());
  assert.deepEqual(log, ['hide']);
  const reward = hub.ads.rewarded();
  const banner = hub.ads.banner(true);
  assert.deepEqual(log, ['hide', 'ump']);
  consent.resolve({ canRequestAds: true });
  assert.deepEqual(await reward, ok('rewarded'));
  assert.deepEqual(await banner, ok());
  assert.equal(hub.privacy.status, 'granted');
  assert.ok(hub.privacy.isFeatureAllowed('ads.rewarded'));
  assert.deepEqual(await hub.privacy.request(), ok());
  assert.deepEqual(log.slice(0, 4), ['hide', 'ump', 'att', 'init']);
  assert.deepEqual(log.slice(4).sort(), ['banner', 'prepare', 'rewarded']);
});

test('AdMob retries transient automatic preflight and rechecks consent before showing a loaded ad', async (t) => {
  const load = Promise.withResolvers();
  const started = Promise.withResolvers();
  let requests = 0, shows = 0, initializations = 0;
  const hub = await start(t, createCapacitorMobileDriver({
    platform: 'android',
    adUnits: { interstitial: 'i' },
    plugins: {
      AdMob: {
        async addListener() { return { remove() {} }; },
        async requestConsentInfo() {
          if (++requests === 1) throw { code: 'network_error' };
          return { canRequestAds: true };
        },
        async initialize() { initializations++; },
        async prepareInterstitial() { started.resolve(); await load.promise; },
        async showInterstitial() { shows++; throw new Error('revoked'); },
      },
    },
  }));
  assert.equal((await hub.ads.interstitial()).code, 'net.offline');
  assert.equal(hub.privacy.status, 'unknown');
  const display = hub.ads.interstitial();
  await started.promise;
  assert.equal(hub.privacy.status, 'granted');
  hub.privacy.restore('denied');
  load.resolve();
  assert.equal((await display).code, 'user.denied_privacy');
  assert.deepEqual([requests, shows], [2, 0]);
  assert.deepEqual(await hub.privacy.request(), ok());
  assert.deepEqual(await hub.privacy.request(), ok());
  assert.deepEqual([requests, initializations], [3, 1]);
});

test('a restored grant never bypasses native UMP and a refusal keeps an explicit retry available', async (t) => {
  let allowed = false, requests = 0, shown = 0;
  const hub = await start(t, createCapacitorMobileDriver({
    platform: 'android',
    adUnits: { banner: 'b' },
    plugins: {
      AdMob: {
        async requestConsentInfo() { requests++; return { canRequestAds: allowed }; },
        async showBanner() { shown++; },
        async removeBanner() {},
      },
    },
  }));
  hub.privacy.restore('granted');
  assert.equal((await hub.ads.banner(true)).code, 'user.denied_privacy');
  assert.equal(hub.privacy.status, 'denied');
  assert.ok(hub.canUse('ads.banner'));
  assert.equal((await hub.ads.banner(true)).code, 'user.denied_privacy');
  assert.deepEqual([requests, shown], [1, 0]);
  allowed = true;
  assert.deepEqual(await hub.privacy.request(), ok());
  assert.deepEqual(await hub.ads.banner(true), ok());
  assert.deepEqual([requests, shown], [2, 1]);
});

for (const driver of [
  createCrazyGamesDriver({
    sdk: {
      init: async () => {},
      environment: 'test',
      game: {},
      data: { getItem: () => null, setItem() {} },
      ad: { requestAd: (_kind, callback) => callback.adFinished() },
    },
  }),
  createNewgroundsDriver({
    appId: 'game',
    sessionId: 'session',
    fetch: async (_, options) => {
      const { component } = JSON.parse(options.body.get('request')).execute;
      const data = component === 'App.checkSession' ? { session: { user: { id: 1, name: 'N' } } } : { slot: { url: null } };
      return Response.json({ success: true, result: { data: { success: true, ...data } } });
    },
  }),
]) {
  test(driver.id + ' requires consent only for the optional analytics transport', async (t) => {
    const plain = await start(t, driver);
    assert.equal(plain.privacy.status, 'not_required');
    assert.equal(plain.availability('compliance.privacy'), 'off');
    let sent = 0, allowed = false;
    const hub = await start(t, driver, {
      analytics: () => { sent++; return ok('delivered'); },
      compliance: { privacy: () => allowed ? ok() : fail('user.cancel') },
    });
    assert.deepEqual(hub.describe('analytics.track'), needsPrivacy);
    assert.equal((await hub.analytics.track('a')).code, 'user.denied_privacy');
    assert.equal((await hub.privacy.request()).code, 'user.cancel');
    assert.equal(hub.privacy.status, 'denied');
    assert.equal((await hub.analytics.track('b')).code, 'user.denied_privacy');
    assert.equal(sent, 0);
    assert.ok(hub.privacy.isFeatureAllowed('cloudSave.read'));
    assert.ok(hub.privacy.isFeatureAllowed('ads.rewarded'));
    assert.deepEqual(await hub.cloudSave.read('1'), ok(null));
    if (driver.id === 'crazygames') assert.deepEqual(await hub.ads.rewarded(), ok('rewarded'));
    else assert.equal((await hub.ads.rewarded()).code, 'platform.not_wired');
    allowed = true;
    assert.deepEqual(await hub.privacy.request(), ok());
    assert.equal(hub.privacy.status, 'granted');
    assert.deepEqual(await hub.analytics.track('c'), ok('delivered'));
    assert.equal(sent, 1);
  });
}

test('restore updates a retained facade once per change and gates manual ads and native analytics before dispatch', async (t) => {
  const dispatched = [];
  const driver = createSimDriver({
    privacyPolicy: { gatedScopes: ['ads', 'analytics'], allowAccountProbeBeforeConsent: true },
    fault: (feature) => { dispatched.push(feature); },
  });
  const hub = await start(t, driver);
  const privacy = hub.privacy;
  const changes = [];
  const off = hub.onChange(() => changes.push([privacy.status, privacy.consented, hub.canUse('analytics.track')]));
  assert.ok(privacy.isScopeGated('ads'));
  assert.ok(privacy.isScopeGated('analytics'));
  assert.equal(privacy.isScopeGated('personal'), false);
  assert.equal(hub.support.canTrigger(), false);
  for (const feature of ['ads.rewarded', 'ads.interstitial', 'ads.banner', 'analytics.track'])
    assert.deepEqual(hub.describe(feature), needsPrivacy);
  for (const result of await Promise.all([
    hub.ads.rewarded(), hub.ads.interstitial(), hub.ads.banner(true), hub.analytics.track('before'),
  ])) assert.deepEqual(result, fail('user.denied_privacy'));
  assert.deepEqual(dispatched, []);
  privacy.restore('not_required');
  assert.equal(privacy.status, 'unknown');
  assert.equal(privacy.consented, false);
  privacy.restore('unknown');
  privacy.restore('granted');
  privacy.restore('granted');
  assert.deepEqual(await hub.ads.rewarded(), ok('rewarded'));
  assert.deepEqual(await hub.ads.interstitial(), ok('finished'));
  assert.deepEqual(await hub.ads.banner(true), ok());
  assert.deepEqual(await hub.analytics.track('after'), ok('queued'));
  assert.deepEqual(dispatched, ['ads.rewarded', 'ads.interstitial', 'ads.banner', 'analytics.track']);
  privacy.restore('denied');
  assert.equal((await hub.ads.rewarded()).code, 'user.denied_privacy');
  privacy.restore('unknown');
  assert.equal((await hub.analytics.track('again')).code, 'user.denied_privacy');
  off();
  privacy.restore('granted');
  assert.deepEqual(changes, [['granted', true, true], ['denied', false, false], ['unknown', false, false]]);
  hub.dispose();
  assert.equal(privacy.status, 'unknown');
  assert.ok((await hub.init()).ok);
  assert.equal(hub.canUse('analytics.track'), false);
});

test('withdrawal during driver preparation blocks the pending ad and analytics transport', async (t) => {
  const gate = Promise.withResolvers();
  const calls = [];
  const hub = await start(t, {
    id: 'delayed',
    uiHints: embeddedHints,
    privacyPolicy: { mode: 'required', gatedScopes: ['ads', 'analytics'] },
    connect: () => ({
      handlers: { 'ads.rewarded': () => assert.fail('ad reached driver') },
      prepare(feature) { calls.push(feature); return gate.promise; },
    }),
  }, { analytics: () => assert.fail('event reached transport') });
  hub.privacy.restore('granted');
  const pending = [hub.ads.rewarded(), hub.analytics.track('start')];
  assert.deepEqual(calls, ['ads.rewarded', 'analytics.track']);
  hub.privacy.restore('denied');
  gate.resolve(ok());
  for (const result of await Promise.all(pending)) assert.deepEqual(result, fail('user.denied_privacy'));
});

test('restore is inert without gated scopes, including shell-managed privacy', async (t) => {
  for (const driver of [createWebDriver(), createWebDriver({ host: 'youtube-playables' })]) {
    const hub = await start(t, driver);
    let changes = 0;
    const off = hub.onChange(() => { changes++; });
    for (const status of ['denied', 'granted', 'unknown']) hub.privacy.restore(status);
    assert.equal((await hub.privacy.request()).code, 'feature.off');
    assert.equal(hub.privacy.status, 'not_required');
    assert.ok(hub.privacy.consented);
    assert.equal(changes, 0);
    off();
  }
});

test('privacy.request and compliance.privacy share decisions, preserve transient errors and notify observers', async (t) => {
  let fault = 'net.timeout';
  const hub = await start(t, createSimDriver({
    fault: (feature) => feature === 'compliance.privacy' ? fault : undefined,
  }), { privacyPolicy: external, analytics });
  const changes = [];
  const off = hub.onChange(() => changes.push(hub.privacy.status));
  assert.equal((await hub.privacy.request()).code, 'net.timeout');
  assert.equal(hub.privacy.status, 'unknown');
  fault = 'user.denied_privacy';
  assert.equal((await hub.compliance.privacy()).code, fault);
  assert.equal(hub.privacy.status, 'denied');
  fault = undefined;
  assert.deepEqual(await hub.privacy.request(), ok());
  assert.equal(hub.privacy.status, 'granted');
  fault = 'net.offline';
  assert.equal((await hub.compliance.privacy()).code, fault);
  assert.deepEqual(await hub.analytics.track('still_allowed'), ok('delivered'));
  fault = 'user.cancel';
  assert.equal((await hub.privacy.request()).code, fault);
  assert.equal((await hub.analytics.track('blocked')).code, 'user.denied_privacy');
  assert.deepEqual(changes, ['unknown', 'denied', 'granted', 'granted', 'denied']);
  off();
});

test('native flush follows consent, disabled features stay off and an old prompt cannot grant a new connection', async (t) => {
  const prompt = Promise.withResolvers();
  let flushed = 0;
  const hub = await start(t, {
    id: 'custom',
    uiHints: embeddedHints,
    privacyPolicy: external,
    connect: () => ({
      handlers: {
        'analytics.track': () => assert.fail('disabled'),
        'analytics.flush': () => { flushed++; return ok({ accepted: 1, dropped: 0 }); },
      },
    }),
  }, {
    disabled: ['analytics.track'],
    compliance: { privacy: () => prompt.promise },
  });
  assert.equal(hub.availability('analytics.track'), 'off');
  assert.deepEqual(hub.describe('analytics.flush'), needsPrivacy);
  assert.equal((await hub.analytics.flush()).code, 'user.denied_privacy');
  assert.equal(flushed, 0);
  const pending = hub.privacy.request();
  hub.dispose();
  assert.ok((await hub.init()).ok);
  prompt.resolve(ok());
  assert.equal((await pending).code, 'session.changed');
  assert.equal(hub.privacy.status, 'unknown');
  hub.privacy.restore('granted');
  assert.deepEqual(await hub.analytics.flush(), ok({ accepted: 1, dropped: 0 }));
  assert.equal(flushed, 1);
});
