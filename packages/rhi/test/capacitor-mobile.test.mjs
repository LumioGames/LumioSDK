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
test('AdMob preloads rewarded/interstitial after consent, skips duplicate prepare on show, refills after dismiss, and maps iOS no-fill codes 1/9', async (t) => {
  const ad = bus();
  let prepReward = 0,
    showReward = 0,
    prepInter = 0,
    showInter = 0;
  let failInterWith = null;
  const plugin = {
    ...ad,
    initialize: async () => {},
    requestConsentInfo: async () => ({ status: 'NOT_REQUIRED', canRequestAds: true, isConsentFormAvailable: false }),
    prepareRewardVideoAd: async () => {
      prepReward++;
    },
    showRewardVideoAd: async () => {
      showReward++;
    },
    prepareInterstitial: async () => {
      prepInter++;
      if (failInterWith !== null) {
        const code = failInterWith;
        failInterWith = null;
        throw { code, message: 'Request Error: No ad to show.' };
      }
    },
    showInterstitial: async () => {
      showInter++;
    },
  };
  const h = await start(
    t,
    createCapacitorMobileDriver({
      platform: 'ios',
      plugins: { AdMob: plugin },
      adUnits: { rewarded: 'r', interstitial: 'i' },
      requestTracking: false,
    }),
  );
  const tick = () => new Promise((r) => setTimeout(r, 10));
  assert((await h.compliance.privacy()).ok);
  // Wait for background preload scheduled after authorize()
  await tick();
  assert.equal(prepReward, 1, 'rewarded ad should preload in background after init');
  assert.equal(prepInter, 1, 'interstitial ad should preload in background after init');

  // Show rewarded uses preloaded cache without calling prepareRewardVideoAd a second time
  const first = h.ads.rewarded();
  await frame();
  assert.equal(prepReward, 1);
  assert.equal(showReward, 1);
  ad.emit('onRewardedVideoAdShowed');
  ad.emit('onRewardedVideoAdReward', { amount: 1 });
  ad.emit('onRewardedVideoAdDismissed');
  assert.deepEqual(await first, ok('rewarded'));

  // After dismiss, background refill prepares the next rewarded ad automatically
  await tick();
  assert.equal(prepReward, 2, 'next rewarded ad should refill automatically after consumption');

  // Second show also hits cache with zero extra prepare
  const second = h.ads.rewarded();
  await frame();
  assert.equal(prepReward, 2);
  assert.equal(showReward, 2);
  ad.emit('onRewardedVideoAdDismissed');
  assert.equal((await second).code, 'ad.closed_early');

  // Consume the preloaded interstitial, then verify iOS GADErrorNoFill (code 1) maps to ad.no_fill
  const interOk = h.ads.interstitial();
  await frame();
  assert.equal(prepInter, 1);
  assert.equal(showInter, 1);
  failInterWith = 1;
  ad.emit('interstitialAdDismissed');
  assert.deepEqual(await interOk, ok('finished'));
  // Refill attempt hits code=1 silently in background; subsequent explicit show hits code=9 -> ad.no_fill
  await tick();
  assert.equal(prepInter, 2);
  failInterWith = 9;
  const interNoFill = await h.ads.interstitial();
  assert.equal(interNoFill.code, 'ad.no_fill');
  assert.equal(prepInter, 3);
});
test('AdMob transparently reloads once if a preloaded native ad was evicted before presentation', async (t) => {
  const ad = bus();
  let prep = 0,
    shows = 0;
  const plugin = {
    ...ad,
    initialize: async () => {},
    requestConsentInfo: async () => ({ status: 'NOT_REQUIRED', canRequestAds: true, isConsentFormAvailable: false }),
    prepareRewardVideoAd: async () => {
      prep++;
    },
    showRewardVideoAd: async () => {
      shows++;
      if (shows === 1) throw new Error('Reward Video is Not Ready Yet');
    },
  };
  const h = await start(
    t,
    createCapacitorMobileDriver({
      platform: 'ios',
      plugins: { AdMob: plugin },
      adUnits: { rewarded: 'r' },
      requestTracking: false,
    }),
  );
  const tick = () => new Promise((r) => setTimeout(r, 10));
  assert((await h.compliance.privacy()).ok);
  await tick();
  assert.equal(prep, 1);

  const res = h.ads.rewarded();
  await tick();
  assert.equal(prep, 2, 'should transparently call prepareRewardVideoAd once after stale show error');
  assert.equal(shows, 2);
  ad.emit('onRewardedVideoAdShowed');
  ad.emit('onRewardedVideoAdReward', { amount: 1 });
  ad.emit('onRewardedVideoAdDismissed');
  assert.deepEqual(await res, ok('rewarded'));
});

async function adFixture(t, overrides, platform = 'ios') {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const ad = bus();
  const plugin = {
    ...ad,
    requestConsentInfo: async () => ({ canRequestAds: true }),
    ...overrides(ad),
  };
  const hub = await start(t, createCapacitorMobileDriver({
    platform, plugins: { AdMob: plugin }, adUnits: { rewarded: 'r', interstitial: 'i' }, requestTracking: true,
  }));
  const tick = async (ms = 1) => {
    t.mock.timers.tick(ms);
    await frame();
  };
  return { hub, ad, tick };
}

for (const kind of ['rewarded', 'interstitial']) {
  test(`AdMob stale ${kind} retries once on FailedToShow, even before rejection or after resolution`, async (t) => {
    const rewarded = kind === 'rewarded';
    const prefix = rewarded ? 'onRewardedVideoAd' : 'interstitialAd';
    const stale = Promise.withResolvers();
    let loads = 0, shows = 0;
    const { hub, ad, tick } = await adFixture(t, (events) => ({
      [rewarded ? 'prepareRewardVideoAd' : 'prepareInterstitial']: async () => { loads++; },
      [rewarded ? 'showRewardVideoAd' : 'showInterstitial']: async () => {
        if (++shows !== 1 || !rewarded) return;
        events.emit(prefix + 'FailedToShow', { code: -1 });
        return stale.promise;
      },
    }));
    assert((await hub.compliance.privacy()).ok);
    await tick();
    const result = hub.ads[kind]();
    await frame();
    if (!rewarded) ad.emit(prefix + 'FailedToShow', { code: -1 });
    await frame();
    assert.deepEqual([loads, shows], [2, 2]);
    if (rewarded) stale.reject(new Error('late rejection'));
    await frame();
    assert.equal((await hub.ads[kind]()).code, 'ad.not_ready');
    ad.emit(prefix + 'Showed');
    if (rewarded) ad.emit(prefix + 'Reward', { amount: 1 });
    ad.emit(prefix + 'Dismissed');
    assert.deepEqual(await result, ok(rewarded ? 'rewarded' : 'finished'));
    assert(!hub.muted);
  });
}

test('AdMob ignores duplicate show failures during reload and never retries a second failure or a shown ad', async (t) => {
  let loads = 0, shows = 0;
  const reload = Promise.withResolvers();
  const { hub, ad, tick } = await adFixture(t, () => ({
    prepareRewardVideoAd: async () => { if (++loads === 2) await reload.promise; },
    showRewardVideoAd: async () => { if (++shows === 1) throw new Error('evicted'); },
  }), 'android');
  await hub.compliance.privacy();
  await tick();
  const first = hub.ads.rewarded();
  await frame();
  assert.equal(loads, 2);
  ad.emit('onRewardedVideoAdFailedToShow', { code: -1 });
  reload.resolve();
  await frame();
  assert.equal(shows, 2);
  ad.emit('onRewardedVideoAdFailedToShow', { code: 'second_failure' });
  assert.equal((await first).nativeCode, 'second_failure');
  await tick();
  assert.deepEqual([loads, shows], [2, 2]);
  const next = hub.ads.rewarded();
  await frame();
  ad.emit('onRewardedVideoAdDismissed');
  assert.equal((await next).code, 'ad.closed_early');
  await tick();
  const shown = hub.ads.rewarded();
  await frame();
  ad.emit('onRewardedVideoAdShowed');
  ad.emit('onRewardedVideoAdFailedToShow', { code: 'shown_failure' });
  assert.equal((await shown).nativeCode, 'shown_failure');
  assert.equal(shows, 4);
  assert(!hub.muted);
});

test('AdMob FailedToLoad invalidates background work and fails an active reload without spinning on no-fill', async (t) => {
  let loads = 0, shows = 0;
  const preload = Promise.withResolvers(), reload = Promise.withResolvers();
  const { hub, ad, tick } = await adFixture(t, (events) => ({
    prepareInterstitial: async () => {
      loads++;
      if (loads === 1) return preload.promise;
      if (loads === 4) return reload.promise;
      if (loads > 4) throw { code: 3 };
    },
    showInterstitial: async () => {
      if (++shows === 2) {
        events.emit('interstitialAdFailedToShow', { code: -1 });
        throw { code: 'AD_EXPIRED' };
      }
    },
  }));
  await hub.compliance.privacy();
  await tick();
  ad.emit('interstitialAdFailedToLoad', { code: 1 });
  await tick();
  assert.equal(loads, 1);
  const first = hub.ads.interstitial();
  await frame();
  assert.deepEqual([loads, shows], [2, 1]);
  preload.resolve();
  ad.emit('interstitialAdDismissed');
  assert.deepEqual(await first, ok('finished'));
  await tick();
  const second = hub.ads.interstitial();
  await frame();
  assert.deepEqual([loads, shows], [4, 2]);
  ad.emit('interstitialAdFailedToLoad', { code: 9 });
  assert.equal((await second).code, 'ad.no_fill');
  reload.resolve();
  await tick();
  assert.deepEqual([loads, shows], [4, 2]);
  assert.equal((await hub.ads.interstitial()).code, 'ad.no_fill');
  await tick(60000);
  assert.deepEqual([loads, shows], [5, 2]);
});

test('AdMob retries offline UMP and failed initialization, then reuses consent and cancels pending preloads', async (t) => {
  let requests = 0, tracking = 0, inits = 0, loads = 0;
  const { hub, ad, tick } = await adFixture(t, () => ({
    requestConsentInfo: async () => {
      if (++requests === 1) throw { code: 'network_error' };
      return { canRequestAds: true };
    },
    trackingAuthorizationStatus: async () => ({ status: 'notDetermined' }),
    requestTrackingAuthorization: async () => { tracking++; },
    initialize: async () => { if (++inits === 1) throw { code: 'timeout' }; },
    prepareRewardVideoAd: async () => { loads++; },
    showRewardVideoAd: async () => {},
  }));
  const ask = hub.compliance.privacy;
  assert.deepEqual((await Promise.all([ask(), ask()])).map((r) => r.code), ['net.offline', 'net.offline']);
  assert.equal((await ask()).code, 'net.timeout');
  await tick();
  assert.equal(loads, 0);
  assert.equal((await hub.ads.rewarded()).code, 'user.denied_privacy');
  assert((await ask()).ok);
  assert((await ask()).ok);
  assert.deepEqual([requests, tracking, inits], [3, 1, 2]);
  hub.dispose();
  await tick();
  assert.equal(loads, 0);
  assert.equal(ad.listeners.size, 0);
});

test('AdMob coalesces pending loads, expires old handles and abandons outstanding loads on dispose', async (t) => {
  const pending = Promise.withResolvers(), last = Promise.withResolvers();
  let loads = 0, shows = 0;
  const { hub, tick } = await adFixture(t, () => ({
    prepareRewardVideoAd: async () => {
      if (++loads === 1) return pending.promise;
      if (loads === 3) return last.promise;
    },
    showRewardVideoAd: async () => {
      shows++;
      throw { code: 'REWARDED_AD_CANCELLED' };
    },
  }));
  await hub.compliance.privacy();
  await tick();
  const first = hub.ads.rewarded();
  await frame();
  assert.deepEqual([loads, shows], [1, 0]);
  pending.resolve();
  assert.equal((await first).code, 'ad.closed_early');
  await tick();
  assert.deepEqual([loads, shows], [2, 1]);
  await tick(50 * 60000);
  const expired = hub.ads.rewarded();
  await frame();
  assert.deepEqual([loads, shows], [3, 1]);
  hub.dispose();
  assert.equal((await expired).ok, false);
  last.resolve();
  await tick();
  assert.deepEqual([loads, shows], [3, 1]);
});

test('AdMob Android missing-handle FailedToLoad cannot cancel the new prepare or replay a cancellation', async (t) => {
  const reload = Promise.withResolvers();
  let loads = 0, shows = 0;
  const missing = 'No Reward Video Ad can be shown. It was not prepared or maybe it failed to be prepared.';
  const { hub, ad, tick } = await adFixture(t, () => ({
    prepareRewardVideoAd: async () => { if (++loads === 2) return reload.promise; },
    showRewardVideoAd: async () => {
      if (++shows === 1) throw new Error(missing);
      throw { code: 'REWARDED_AD_CANCELLED' };
    },
  }), 'android');
  await hub.compliance.privacy();
  await tick();
  const first = hub.ads.rewarded();
  await frame();
  ad.emit('onRewardedVideoAdFailedToLoad', { code: -1, message: missing });
  reload.resolve();
  assert.equal((await first).code, 'ad.closed_early');
  await tick();
  assert.equal((await hub.ads.rewarded()).code, 'ad.closed_early');
  assert.deepEqual([loads, shows], [3, 3]);
});
