import test from 'node:test';
import assert from 'node:assert/strict';
import { ok } from '@lumiogames/rhi';
import { createCapacitorMobileDriver } from '@lumiogames/rhi/drivers/capacitor-mobile';
import { browser, frame, query, start } from './runtime-fixture.mjs';
function bus() {
  const listeners = new Map();
  return {
    listeners,
    addListener: async (name, fn) => {
      listeners.set(name, fn);
      return { remove: async () => listeners.delete(name) };
    },
    emit: (name, p) => listeners.get(name)?.(p),
  };
}
function preferences() {
  const db = new Map();
  return {
    get: async ({ key }) => ({ value: db.get(key) ?? null }),
    set: async ({ key, value }) => db.set(key, value),
    remove: async ({ key }) => db.delete(key),
  };
}
for (const platform of ['ios', 'android']) {
  test(
    'Capacitor ' + platform + ' selects game services, native UI, album, haptics, lifecycle and back behavior',
    async (t) => {
      const b = browser(),
        app = bus(),
        audio = bus(),
        log = [];
      let lang = 'fr_CA',
        minimized = 0;
      const identity = { signedIn: true, playerId: platform, profile: { nickname: 'N', avatarUrl: 'a' } },
        guest = { signedIn: false, playerId: null };
      const game = {
        currentPlayer: async () => guest,
        signIn: async () => identity,
        submitScore: async (args) => {
          log.push(args);
          return { stored: 5, improved: true };
        },
        queryLeaderboard: async () => ({ entries: [] }),
        listAchievements: async () => [{ id: 'a', unlocked: false }],
        unlockAchievement: async () => 'unlocked',
        ...(platform === 'android' && {
          readSave: async () => ({ revision: 2, value: 1, updatedAt: 2 }),
          writeSave: async () => ({ conflict: { revision: 2, value: 1, updatedAt: 2 } }),
        }),
      };
      const p = {
        App: {
          ...app,
          getState: async () => ({ isActive: true }),
          minimizeApp: async () => {
            minimized++;
          },
        },
        Audio: audio,
        Device: { getLanguageTag: async () => ({ value: lang }) },
        Preferences: preferences(),
        ICloudKV: preferences(),
        GameCenter: platform === 'ios' ? game : undefined,
        PlayGames: platform === 'android' ? game : undefined,
        PhotoLibrary: {
          saveImage: async (image) => {
            log.push(image.path);
            return { outcome: 'saved' };
          },
        },
        Share: { share: async (o) => log.push(o) },
        Browser: { open: async (o) => log.push(o) },
        Haptics: { impact: async (o) => log.push(o) },
      };
      const h = await start(
        t,
        createCapacitorMobileDriver({
          platform,
          plugins: p,
          window: b.window,
          publicUrl: 'https://games.example/app',
        }),
      );
      assert.equal(h.locale, 'fr-CA');
      assert.equal(h.availability('profile'), 'need_consent');
      assert.equal((await h.leaderboard.submit('1', 4)).code, 'user.guest');
      assert.equal((await h.profile.requestProfile()).value.nickname, 'N');
      assert.deepEqual(await h.leaderboard.submit('1', 5, { mode: 'x' }), ok({ stored: 5, improved: true }));
      assert((await h.leaderboard.query(query)).ok);
      assert.deepEqual(await h.achievements.unlock('a'), ok('unlocked'));
      if (platform === 'ios') {
        assert.deepEqual(await h.cloudSave.write('s', 1, null), ok({ revision: 1 }));
        assert.equal((await h.cloudSave.write('s', 2, null)).value.conflict.value, 1);
      } else assert.equal((await h.cloudSave.write('s', 2, 1)).value.conflict.revision, 2);
      await h.preferences.set('audio', false);
      assert.deepEqual(await h.preferences.get('audio'), ok(false));
      assert.deepEqual(await h.media.saveImage({ path: 'file:///s.png' }), ok('saved'));
      assert.deepEqual(await h.share.shareImage({ path: 'file:///s.png' }), ok('opened'));
      assert.deepEqual(log.at(-1).files, ['file:///s.png']);
      await h.share.shareLink({ inviteCode: 'X' });
      assert.equal(log.at(-1).url, 'https://games.example/app?inv=X');
      await h.community.openLink({ action: 'openUrl', url: 'https://example.com/' });
      assert.deepEqual(log.at(-1), { url: 'https://example.com/' });
      await h.haptics.impact('heavy');
      assert.deepEqual(log.at(-1), { style: 'HEAVY' });
      app.emit('appStateChange', { isActive: false });
      audio.emit('interruption', { phase: 'begin' });
      lang = 'nl';
      app.emit('appStateChange', { isActive: true });
      await frame();
      assert.equal(h.locale, 'nl');
      assert(h.muted);
      audio.emit('interruption', { phase: 'end' });
      assert(!h.muted);
      if (platform === 'android') {
        let back = 0;
        const off = h.lifecycle.onBack(() => back++);
        app.emit('backButton', { canGoBack: false });
        off();
        app.emit('backButton', { canGoBack: false });
        assert.equal(minimized, 1);
        assert.equal(back, 1);
      }
      h.dispose();
      assert.equal(app.listeners.size, 0);
      assert.equal(audio.listeners.size, 0);
    },
  );
}
test('native orientation and immersive state follow observed events, album cancellation and access denial remain distinct', async (t) => {
  const b = browser(),
    orientation = bus(),
    fs = bus(),
    app = bus(),
    log = [];
  let failure = 'AbortError';
  const h = await start(
    t,
    createCapacitorMobileDriver({
      platform: 'android',
      window: b.window,
      plugins: {
        App: app,
        ScreenOrientation: {
          ...orientation,
          orientation: async () => ({ type: 'portrait-primary' }),
          lock: async (p) => log.push(p),
          unlock: async () => log.push('auto'),
        },
        Fullscreen: {
          ...fs,
          getState: async () => ({ active: false }),
          setActive: async ({ active }) => ({ active }),
        },
        PhotoLibrary: {
          saveImage: async () => {
            throw new DOMException('album decision', failure);
          },
        },
      },
    }),
  );
  await h.orientation.request('landscape');
  assert.deepEqual(log[0], { orientation: 'landscape' });
  orientation.emit('screenOrientationChange', { type: 'landscape-secondary' });
  b.emit('resize');
  assert.equal(h.orientation.current, 'landscape');
  await h.orientation.request('auto');
  assert.equal(log.at(-1), 'auto');
  assert((await h.fullscreen.toggle(true)).ok);
  assert(h.fullscreen.isActive);
  fs.emit('change', { active: false });
  assert(!h.fullscreen.isActive);
  assert.deepEqual(await h.media.saveImage({ path: 'tmp' }), ok('cancelled'));
  failure = 'NotAllowedError';
  assert.equal((await h.media.saveImage({ path: 'tmp' })).code, 'platform.not_granted');
  b.emit('blur');
  app.emit('appStateChange', { isActive: false });
  app.emit('appStateChange', { isActive: true });
  assert(h.muted);
  b.emit('focus');
  assert(!h.muted);
});
test('AdMob respects UMP before initialization, optional ATT, distinct reward/dismiss, failures, banners and background audio', async (t) => {
  const ad = bus(),
    app = bus(),
    log = [];
  let allowed = false;
  const plugin = {
    ...ad,
    initialize: async () => log.push('init'),
    requestConsentInfo: async () => ({ status: 'REQUIRED', canRequestAds: false, isConsentFormAvailable: true }),
    showConsentForm: async () => ({ canRequestAds: allowed }),
    trackingAuthorizationStatus: async () => ({ status: 'notDetermined' }),
    requestTrackingAuthorization: async () => log.push('att'),
    prepareRewardVideoAd: async (p) => log.push(p.adId),
    showRewardVideoAd: async () => {},
    prepareInterstitial: async () => {},
    showInterstitial: async () => {},
    showBanner: async (o) => log.push(o.position),
    removeBanner: async () => log.push('hide'),
  };
  const h = await start(
    t,
    createCapacitorMobileDriver({
      platform: 'ios',
      plugins: { AdMob: plugin, App: app },
      adUnits: { rewarded: 'r', interstitial: 'i', banner: 'b' },
      requestTracking: true,
    }),
  );
  assert.equal((await h.ads.rewarded()).code, 'user.denied_privacy');
  assert.equal((await h.compliance.privacy()).code, 'user.denied_privacy');
  assert.deepEqual(log, []);
  allowed = true;
  assert((await h.compliance.privacy()).ok);
  assert.deepEqual(log, ['att', 'init']);
  const early = h.ads.rewarded();
  await frame();
  ad.emit('onRewardedVideoAdShowed');
  assert(h.muted);
  assert.equal((await h.ads.interstitial()).code, 'ad.not_ready');
  ad.emit('onRewardedVideoAdDismissed');
  assert.equal((await early).code, 'ad.closed_early');
  assert(!h.muted);
  const reward = h.ads.rewarded();
  await frame();
  ad.emit('onRewardedVideoAdShowed');
  ad.emit('onRewardedVideoAdReward', { amount: 1 });
  app.emit('appStateChange', { isActive: false });
  ad.emit('onRewardedVideoAdDismissed');
  assert.deepEqual(await reward, ok('rewarded'));
  assert(h.muted);
  app.emit('appStateChange', { isActive: true });
  assert(!h.muted);
  const failed = h.ads.interstitial();
  await frame();
  ad.emit('interstitialAdFailedToLoad', { code: 3 });
  assert.equal((await failed).code, 'ad.no_fill');
  const inter = h.ads.interstitial();
  await frame();
  ad.emit('interstitialAdShowed');
  ad.emit('interstitialAdDismissed');
  assert.deepEqual(await inter, ok('finished'));
  assert((await h.ads.banner(true)).ok);
  assert.equal(log.at(-1), 'BOTTOM_CENTER');
  const pending = h.ads.rewarded();
  h.dispose();
  assert(!(await pending).ok);
  assert.equal(log.at(-1), 'hide');
  assert.equal(ad.listeners.size, 0);
});
