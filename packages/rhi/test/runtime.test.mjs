import test from 'node:test';
import assert from 'node:assert/strict';
import { composeDrivers, createRegionalAnalytics, createRhiHub, embeddedHints, fail, ok } from '@lumiogames/rhi';
import { createWebDriver } from '@lumiogames/rhi/drivers/web';
import { browser, start } from './runtime-fixture.mjs';

test('retained runtime facades reflect language, CSS insets, rotations and fullscreen events; cleanup removes observers', async (t) => {
  const b = browser('fr_CA'),
    locks = [];
  Object.assign(b.window.screen.orientation, {
    lock: async (value) => locks.push(value),
    unlock: () => locks.push('auto'),
  });
  const hub = createRhiHub(createWebDriver({ window: b.window }), { region: 'cn' }),
    view = hub.viewport,
    orientation = hub.orientation,
    full = hub.fullscreen;
  t.after(() => hub.dispose());
  assert.equal(hub.locale, 'zh-CN');
  const langs = [],
    sizes = [],
    rot = [],
    states = [];
  hub.onLocaleChange((s) => langs.push(s));
  hub.onViewportChange((s) => sizes.push(s));
  orientation.onChange((s) => rot.push(s));
  full.onChange((s) => states.push(s));
  assert((await hub.init()).ok);
  assert.equal(b.document.documentElement.lang, 'fr-CA');
  assert.equal(view.metrics.insets.top, 8);
  assert.equal(view.metrics.dpr, 2);
  b.window.navigator.language = 'ja';
  b.emit('languagechange');
  b.window.innerWidth = 800;
  b.emit('resize');
  assert.deepEqual(langs, ['fr-CA', 'ja']);
  assert.equal(orientation.current, 'landscape');
  assert.deepEqual(rot, ['landscape']);
  assert.equal(sizes.at(-1).width, 800);
  assert((await orientation.request('portrait')).ok);
  assert((await orientation.request('auto')).ok);
  assert.deepEqual(locks, ['portrait', 'auto']);
  assert(full.isSupported);
  assert((await full.toggle()).ok);
  assert(full.isActive);
  await full.toggle(false);
  assert.deepEqual(states, [true, false]);
  hub.dispose();
  assert.equal(b.removed(), 1);
  b.window.navigator.language = 'xx';
  b.emit('languagechange');
  assert.equal(hub.locale, 'zh-CN');
});
test('background sources, host mute, audio interruptions, blur and ads independently hold mute', async (t) => {
  const b = browser(),
    base = createWebDriver({ window: b.window });
  let ctx;
  const hub = await start(t, {
    ...base,
    connect(c) {
      ctx = c;
      return base.connect(c);
    },
  });
  const changes = [],
    mute = [],
    life = hub.lifecycle;
  hub.onMuteChange((v) => mute.push(v));
  life.onPause(() => changes.push('pause'));
  life.onResume(() => changes.push('resume'));
  life.onVisibilityChange((v) => changes.push(v));
  life.onBlur(() => changes.push('blur'));
  life.onAudioInterruption((v) => changes.push(v));
  ctx.setMuted(true, 'ad');
  b.document.hidden = true;
  b.emit('visibilitychange', b.document);
  b.emit('pagehide');
  b.emit('blur');
  ctx.audioInterruption('begin');
  ctx.setMuted(false, 'ad');
  b.document.hidden = false;
  b.emit('visibilitychange', b.document);
  assert(!life.visible);
  b.emit('pageshow');
  assert(life.visible);
  b.emit('focus');
  assert(hub.muted);
  ctx.setMuted(true);
  ctx.audioInterruption('end');
  assert(hub.muted);
  ctx.setMuted(false);
  assert.deepEqual(mute, [true, false]);
  assert.deepEqual(changes, [false, 'pause', 'blur', 'begin', true, 'resume', 'end']);
  hub.dispose();
  ctx.audioInterruption('begin');
  assert(!hub.muted);
});
test('memory, forbidden localStorage, prefixes and JSON values preserve real outcomes', async (t) => {
  const b = browser();
  Object.defineProperty(b.window, 'localStorage', {
    get() {
      throw Error('private mode');
    },
  });
  const restricted = await start(t, createWebDriver({ window: b.window }));
  assert.equal(restricted.storage.kind, 'local');
  assert.equal((await restricted.preferences.set('m', 1)).code, 'platform.error');
  const driver = createWebDriver({ window: b.window, storage: 'memory' }),
    hub = await start(t, driver, { storagePrefix: 'demo.' });
  assert.equal(hub.storage.kind, 'memory');
  assert.deepEqual(await hub.storage.get('missing'), ok(null));
  assert((await hub.storage.set('empty', '')).ok);
  assert.deepEqual(await hub.storage.get('empty'), ok(''));
  assert((await hub.preferences.set('volume', false)).ok);
  assert.deepEqual(await hub.preferences.get('volume'), ok(false));
  assert((await hub.storage.set('bad', '{')).ok);
  assert.equal((await hub.preferences.get('bad')).code, 'input.invalid');
  assert((await hub.storage.remove('bad')).ok);
  assert.deepEqual(await hub.storage.get('bad'), ok(null));
  const youtube = await start(t, createWebDriver({ window: b.window, host: 'youtube-playables' }), {
    analytics: () => assert.fail(),
  });
  assert.equal(youtube.storage.kind, 'memory');
  assert(!youtube.canUse('analytics.track'));
  assert.equal(youtube.uiHints.privacy, 'platform');
  const reader = await start(t, driver);
  assert.deepEqual(await reader.storage.get('demo.volume'), ok('false'));
});
test('public canonical links win over iframe URLs, support invite aliases and manual clipboard fallback', async (t) => {
  const b = browser(),
    copies = [];
  b.window.navigator.clipboard = {
    writeText: async () => {
      throw new DOMException('Forbidden', 'NotAllowedError');
    },
  };
  b.document.permissionsPolicy = { allowsFeature: () => false };
  b.window.navigator.share = () => assert.fail();
  const hub = await start(
    t,
    createWebDriver({
      window: b.window,
      publicUrl: 'https://public.example/g?p=1',
      inviteParam: 'invite',
      manualCopy: async (s) => copies.push(s),
    }),
  );
  assert.deepEqual(await hub.share.shareLink({ url: b.window.location.href, inviteCode: 'a b' }), ok('copied'));
  assert.deepEqual(copies, ['https://public.example/g?p=1&invite=a+b']);
  assert.deepEqual(await hub.share.readLaunchInviteCode(), ok('cold'));
  const noUrl = await start(t, createWebDriver({ window: b.window, manualCopy: async () => assert.fail() }));
  assert.equal((await noUrl.share.copyLink()).code, 'input.invalid');
  assert.deepEqual(await hub.media.saveImage({ dataUrl: 'data:image/png;base64,AA==' }), ok('requested'));
});
test('sim observes browser language and gives an explicit simulator language priority', async (t) => {
  const { createSimDriver } = await import('@lumiogames/rhi/drivers/sim');
  const b = browser('fr_CA');
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: b.window, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else delete globalThis.window;
  });
  const driver = createSimDriver(),
    hub = await start(t, driver, { region: 'cn' });
  assert.equal(hub.locale, 'fr-CA');
  b.window.navigator.language = 'de';
  b.emit('languagechange');
  assert.equal(hub.locale, 'de');
  driver.setLocale('ja_JP');
  b.emit('languagechange');
  assert.equal(hub.locale, 'ja-JP');
});
test('regional analytics sends encoded bodies, isolates cache tokens by endpoint and propagates non-2xx', async () => {
  const requests = [];
  let status = 204;
  const transport = createRegionalAnalytics({
    endpoints: { cn: 'https://cn.example/a', global: 'https://int.example/a' },
    headers: { token: 'sample' },
    encode: (e) => ({ payload: e.name }),
    send: async (r) => {
      requests.push(r);
      return { status, cache: r.url.includes('cn.') ? 'cn-cache' : 'world-cache' };
    },
  });
  for (const region of ['cn', 'overseas', 'cn', 'global'])
    assert.deepEqual(await transport({ name: 'level' }, region), ok('delivered'));
  assert.deepEqual(
    requests.map((r) => r.headers['x-umami-cache']),
    [undefined, undefined, 'cn-cache', 'world-cache'],
  );
  assert.equal(requests[0].headers.token, 'sample');
  assert.deepEqual(requests[0].data, { payload: 'level' });
  status = 429;
  assert.equal((await transport({ name: 'end' }, 'cn')).code, 'rate.limited');
});
test('composition keeps primary identity and refusals, uses fallback for missing operations, isolates cleanup and restricted hosts', async (t) => {
  let fallbackCalls = 0,
    cleaned = 0;
  const primary = {
    id: 'primary',
    uiHints: embeddedHints,
    connect(c) {
      c.setSession({ signedIn: true, playerId: 'P' });
      return {
        handlers: { 'share.link': () => fail('user.cancel') },
        describe: (f) => (f === 'ads.rewarded' ? { state: 'off' } : undefined),
      };
    },
  };
  const fallback = {
    id: 'fallback',
    uiHints: embeddedHints,
    connect(c) {
      fallbackCalls++;
      c.onCleanup(() => cleaned++);
      c.setSession({ signedIn: true, playerId: 'F' });
      return {
        handlers: {
          'share.link': () => assert.fail(),
          'ads.rewarded': () => assert.fail(),
          'loading.ready': () => ok(),
        },
      };
    },
  };
  const hub = await start(t, composeDrivers(primary, fallback));
  assert.equal(hub.session.playerId, 'P');
  assert((await hub.loading.ready()).ok);
  assert.equal((await hub.share.shareLink()).code, 'user.cancel');
  assert.equal((await hub.ads.rewarded()).code, 'feature.off');
  hub.dispose();
  assert.equal(cleaned, 1);
  await start(t, composeDrivers({ ...primary, exclusive: true }, fallback));
  assert.equal(fallbackCalls, 1);
  const broken = {
    ...fallback,
    connect(c) {
      c.onCleanup(() => cleaned++);
      c.setMuted(true, 'ad');
      throw Error('offline');
    },
  };
  const survives = await start(t, composeDrivers(primary, broken));
  assert.equal(survives.session.playerId, 'P');
  assert.equal(survives.muted, false);
  assert.equal(cleaned, 2);
  const bad = createRhiHub(
    composeDrivers(
      {
        ...primary,
        connect() {
          throw Error('offline');
        },
      },
      fallback,
    ),
  );
  assert(!(await bad.init()).ok);
  assert.equal(fallbackCalls, 1);
});
test('composition keeps partial cloud backends and native community actions intact', async (t) => {
  const main = {
    id: 'native',
    uiHints: embeddedHints,
    connect: () => ({
      handlers: {
        'cloudSave.write': () => ok({ revision: 1 }),
        'community.link': () => ok({ action: 'openPost' }),
      },
    }),
  };
  const fallback = {
    id: 'web',
    uiHints: embeddedHints,
    connect: () => ({
      handlers: { 'cloudSave.read': () => assert.fail() },
      community: { openPost: () => assert.fail() },
    }),
  };
  const h = await start(t, composeDrivers(main, fallback));
  assert(!h.canUse('cloudSave.read'));
  assert.deepEqual(await h.community.openLink({ action: 'openPost' }), ok({ action: 'openPost' }));
});
test('privacy selects shell, native or required presenter; a denial gates external analytics only', async (t) => {
  let agreed = false,
    presented = 0,
    sent = 0;
  const d = {
    id: 'privacy',
    uiHints: embeddedHints,
    privacyForExternalAnalytics: true,
    connect: () => ({ handlers: { 'cloudSave.read': () => ok(null) } }),
  };
  const opts = {
    analytics: () => {
      sent++;
      return ok('delivered');
    },
    compliance: {
      privacy: () => {
        presented++;
        return agreed ? ok() : fail('user.denied_privacy');
      },
    },
  };
  const hub = await start(t, d, opts);
  assert.equal(hub.uiHints.privacy, 'required');
  assert.equal((await hub.analytics.track('a')).code, 'user.denied_privacy');
  assert(!(await hub.compliance.privacy()).ok);
  assert((await hub.cloudSave.read('s')).ok);
  agreed = true;
  assert((await hub.compliance.privacy()).ok);
  assert((await hub.analytics.track('a')).ok);
  for (const [hints, privacy] of [
    [{ shellHandlesPrivacy: true }, 'platform'],
    [{}, 'none'],
  ]) {
    const h = await start(
      t,
      { ...d, privacyForExternalAnalytics: false, uiHints: { ...embeddedHints, ...hints } },
      opts,
    );
    assert.equal(h.uiHints.privacy, privacy);
    assert(!h.canUse('compliance.privacy'));
  }
  assert.equal(presented, 2);
  assert.equal(sent, 1);
});
