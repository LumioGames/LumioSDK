import test from 'node:test';
import assert from 'node:assert/strict';
import { composeDrivers, createRhiHub, fail, ok } from '@lumiogames/rhi';
import { createWechatDriver } from '@lumiogames/rhi/drivers/wechat';
import { createDouyinDriver } from '@lumiogames/rhi/drivers/douyin';
import { events, frame, start } from './runtime-fixture.mjs';

const kinds = ['gameClub', 'feedback', 'profile'];
const rect = { left: 24.2, top: 35.8, width: 91.5, height: 34.25 };
const spots = kinds.map((kind) => ({ kind, rect }));

function host() {
  const bus = events(['Show', 'Hide']);
  const buttons = [];
  const create = (kind) => (options) => {
    const button = {
      kind,
      options,
      calls: ['create'],
      onTap(fn) { this.calls.push('onTap'); this.tap = fn; },
      offTap(fn) { this.calls.push(fn === this.tap ? 'offTap' : 'wrong listener'); },
      show() { this.calls.push('show'); },
      hide() { this.calls.push('hide'); },
      destroy() { this.calls.push('destroy'); },
    };
    buttons.push(button);
    return button;
  };
  const namespace = {
    ...bus.methods,
    createGameClubButton: create('gameClub'),
    createFeedbackButton: create('feedback'),
    createUserInfoButton: create('profile'),
  };
  return { bus, buttons, namespace };
}

test('hotspots follow the live primary connection and only advertise available methods', async (t) => {
  const { namespace, buttons } = host();
  delete namespace.createFeedbackButton;
  const primary = createWechatDriver({ namespace });
  const fallback = createDouyinDriver({ namespace: {} });
  const hub = createRhiHub(composeDrivers(primary, fallback));
  t.after(() => hub.dispose());
  const api = hub.nativeHotspots;
  const inactive = () => {
    assert.deepEqual(api.supported(), []);
    assert.equal(api.has('profile'), false);
    api.sync(spots);
    api.clear();
  };
  inactive();
  const connecting = hub.init();
  inactive();
  assert.deepEqual(await connecting, ok());
  assert.deepEqual(api.supported(), ['gameClub', 'profile']);
  assert.deepEqual(kinds.map(api.has), [true, false, true]);
  assert.equal(buttons.length, 0);
  api.sync(spots);
  assert.deepEqual(buttons.map((b) => b.kind), ['gameClub', 'profile']);
  hub.dispose();
  inactive();
  assert.equal(buttons.length, 2);
  assert.deepEqual(await hub.init(), ok());
  api.sync(spots);
  assert.equal(buttons.length, 4);
  const unsupported = await start(t, fallback);
  assert.deepEqual(unsupported.nativeHotspots.supported(), []);
  unsupported.nativeHotspots.sync(spots);
  unsupported.nativeHotspots.clear();
});

test('WeChat overlays are transparent and repeated rounded bounds only update tap callbacks', async (t) => {
  const { namespace, buttons, bus } = host();
  const hub = await start(t, createWechatDriver({ namespace, button: { text: 'Legacy', anchor: 'bottom' } }));
  const api = hub.nativeHotspots;
  assert.deepEqual(api.supported(), kinds);
  assert.ok(kinds.every(api.has));
  const taps = [];
  api.sync(spots.map((spot) => ({ ...spot, onTrigger: () => taps.push('old') })));
  assert.equal(buttons.length, 3);
  const style = {
    left: 24, top: 36, width: 92, height: 34,
    backgroundColor: '', borderColor: '', borderWidth: 0, borderRadius: 0,
    color: '#00000000', fontSize: 1, lineHeight: 34, textAlign: 'center',
  };
  const base = { type: 'text', text: '', style };
  assert.deepEqual(buttons.map((b) => b.options), [
    { ...base, icon: 'green' }, base, { ...base, withCredentials: false },
  ]);
  for (let i = 0; i < 100; i++) {
    api.sync(kinds.map((kind) => ({ kind, rect: { ...style, left: 24.1 }, onTrigger: (r) => taps.push([i, r]) })));
  }
  assert.equal(buttons.length, 3);
  buttons[0].tap({});
  buttons[1].tap({});
  assert.deepEqual(taps, [[99, ok({ action: 'gameClub' })], [99, ok({ action: 'feedback' })]]);
  for (const b of buttons) assert.deepEqual(b.calls, ['create', 'onTap', 'show']);

  bus.emit('Hide');
  for (const b of buttons) assert.deepEqual(b.calls, ['create', 'onTap', 'show', 'hide']);
  bus.emit('Show');
  api.sync(spots);
  buttons[0].tap({});
  assert.equal(taps.length, 2, 'reappearing without a callback releases the old callback');
  api.sync([spots[0]]);
  assert.equal(buttons[0].calls.at(-1), 'show');
  assert.equal(buttons[1].calls.at(-1), 'hide');
  assert.equal(buttons[2].calls.at(-1), 'hide');
  api.sync([]);
  api.clear();
  for (const b of buttons) assert.deepEqual(b.calls.slice(3), ['hide', 'show', 'hide']);
  hub.dispose();
  hub.dispose();
  for (const b of buttons) assert.deepEqual(b.calls.slice(6), ['offTap', 'destroy']);
  assert.equal(bus.count('Hide'), 0);
});

test('WeChat replaces moved or resized buttons once and removes invalid or omitted targets immediately', async (t) => {
  const { namespace, buttons } = host();
  const hub = await start(t, createWechatDriver({ namespace }));
  const taps = [];
  const api = hub.nativeHotspots;
  const sync = (bounds) => api.sync([{ kind: 'gameClub', rect: bounds, onTrigger: (r) => taps.push(r) }]);
  for (const bounds of [
    { ...rect, width: 0 }, { ...rect, height: -1 }, { ...rect, left: NaN },
    { ...rect, top: Infinity }, { ...rect, width: Infinity }, { ...rect, height: NaN },
  ]) sync(bounds);
  assert.equal(buttons.length, 0);
  const moved = { ...rect };
  sync(moved);
  for (const key of ['left', 'top', 'width', 'height']) {
    const old = buttons.at(-1);
    moved[key]++;
    sync(moved);
    assert.deepEqual(old.calls, ['create', 'onTap', 'show', 'offTap', 'destroy']);
    old.tap({});
    assert.equal(buttons.at(-1).options.style[key], Math.round(moved[key]));
  }
  assert.equal(buttons.length, 5);
  sync({ ...rect, width: 0 });
  assert.equal(buttons[4].calls.at(-1), 'hide');
  buttons[4].tap({});
  assert.deepEqual(taps, []);
  sync({ ...rect, width: 0.1, height: 0.4 });
  assert.equal(buttons[4].calls.at(-1), 'destroy');
  assert.equal(buttons[5].options.style.width, 1);
  assert.equal(buttons[5].options.style.lineHeight, 1);
  hub.dispose();
  for (const b of buttons) assert.equal(b.calls.filter((c) => c === 'destroy').length, 1);
});

test('missing hide or show falls back to recreation without destroying during native navigation', async (t) => {
  const { namespace, buttons, bus } = host();
  const hub = await start(t, createWechatDriver({ namespace }));
  const api = hub.nativeHotspots;
  api.sync(spots);
  delete buttons[0].hide;
  delete buttons[1].show;
  bus.emit('Hide');
  assert.equal(buttons[0].calls.includes('destroy'), false);
  api.clear();
  assert.equal(buttons[0].calls.at(-1), 'destroy');
  bus.emit('Show');
  api.sync(spots);
  assert.equal(buttons[1].calls.at(-1), 'destroy');
  assert.equal(buttons[2].calls.at(-1), 'show');
  assert.deepEqual(buttons.slice(3).map((b) => b.kind), ['gameClub', 'feedback']);
  hub.dispose();
  for (const b of buttons) assert.equal(b.calls.filter((c) => c === 'destroy').length, 1);
});

test('sync stops if a synchronous host callback clears the screen or disposes the hub', async (t) => {
  for (const dispose of [false, true]) {
    const { namespace, buttons } = host();
    const create = namespace.createGameClubButton;
    namespace.createGameClubButton = (opts) => {
      const b = create(opts);
      b.onTap = (tap) => { b.tap = tap; tap({}); };
      return b;
    };
    const hub = await start(t, createWechatDriver({ namespace }));
    const onTrigger = () => dispose ? hub.dispose() : hub.nativeHotspots.clear();
    hub.nativeHotspots.sync([{ ...spots[0], onTrigger }, spots[1], spots[2]]);
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].calls.includes('show'), false);
    hub.dispose();
    assert.deepEqual(buttons[0].calls, ['create', 'hide', 'offTap', 'destroy']);
  }
});

test('only controls intersecting the viewport can receive taps when window dimensions are known', async (t) => {
  const { namespace, buttons } = host();
  namespace.getWindowInfo = () => ({ windowWidth: 393, windowHeight: 852, pixelRatio: 3 });
  const hub = await start(t, createWechatDriver({ namespace }));
  const sync = (position) => hub.nativeHotspots.sync([{ kind: 'feedback', rect: { ...rect, ...position } }]);
  sync({ left: -100 });
  sync({ top: -100 });
  for (const left of [392.9, 393.1, 392.9]) sync({ left });
  assert.equal(buttons.length, 0);
  sync({ left: -5 });
  assert.equal(buttons[0].options.style.left, -5);
  for (const top of [851.9, 852.1, 851.9]) sync({ top });
  assert.deepEqual(buttons[0].calls, ['create', 'onTap', 'show', 'hide']);
  assert.equal(buttons.length, 1);
});

test('profile tap updates identity and restores personal consent before notifying the game', async (t) => {
  const { namespace, buttons } = host();
  const calls = [];
  namespace.login = ({ success }) => { calls.push('login'); success({ code: 'temporary' }); };
  namespace.requirePrivacyAuthorize = ({ success }) => { calls.push('prompt'); success({}); };
  const hub = await start(t, createWechatDriver({ namespace }));
  const replies = [];
  hub.nativeHotspots.sync([{
    kind: 'profile',
    rect,
    onTrigger: (result) => replies.push([result, hub.session.profile, hub.privacy.status]),
  }]);
  assert.deepEqual(calls, []);
  const profile = { nickname: '玩家', avatarUrl: null };
  buttons[0].tap({ userInfo: { nickName: '玩家', avatarUrl: '' } });
  assert.deepEqual(replies, [[ok(profile), profile, 'granted']]);
  assert.deepEqual(calls, ['login']);
  await frame();
  assert.equal(hub.session.signedIn, true);
  assert.deepEqual(hub.profile.get(), profile);
  buttons[0].tap({ errMsg: 'user denied' });
  assert.deepEqual(replies[1], [fail('user.cancel', 'user denied'), profile, 'granted']);
  assert.deepEqual(calls, ['login']);
});

test('a session listener can clear a profile hotspot before the tap result is delivered', async (t) => {
  const { namespace, buttons } = host();
  const hub = await start(t, createWechatDriver({ namespace }));
  const replies = [];
  hub.nativeHotspots.sync([{ kind: 'profile', rect, onTrigger: (r) => replies.push(r) }]);
  hub.onSessionChange(() => hub.nativeHotspots.clear());
  buttons[0].tap({ userInfo: { nickName: 'Player' } });
  assert.equal(hub.session.profile.nickname, 'Player');
  assert.deepEqual(replies, []);
});

test('a profile grant does not restore consent when only an unrelated scope is gated', async (t) => {
  const { namespace, buttons } = host();
  const hub = await start(t, createWechatDriver({ namespace }), {
    privacyPolicy: { gatedScopes: ['analytics'], autoPromptScopes: [] },
  });
  hub.nativeHotspots.sync([{ kind: 'profile', rect }]);
  buttons[0].tap({ userInfo: { nickName: 'Player' } });
  assert.deepEqual(hub.session.profile, { nickname: 'Player', avatarUrl: null });
  assert.equal(hub.privacy.status, 'unknown');
  assert.equal(hub.privacy.isScopeAllowed('analytics'), false);
});

test('privacy-blocked profile taps prompt in the gesture and only read previously authorized user info', async (t) => {
  const { namespace, buttons } = host();
  const calls = [];
  let authorize;
  namespace.requirePrivacyAuthorize = (o) => { calls.push('privacy'); authorize = o; };
  namespace.getSetting = ({ success }) => {
    calls.push('settings');
    success({ authSetting: { 'scope.userInfo': true } });
  };
  namespace.getUserInfo = ({ withCredentials, success }) => {
    calls.push(['userInfo', withCredentials]);
    success({ userInfo: { nickName: '玩家', avatarUrl: 'avatar.png' } });
  };
  const hub = await start(t, createWechatDriver({ namespace }));
  const replies = [];
  const sync = (onTrigger) => hub.nativeHotspots.sync([{ kind: 'profile', rect, onTrigger }]);
  sync(() => replies.push('old'));
  buttons[0].tap({ errMsg: 'privacy 104 not authorized' });
  assert.deepEqual(calls, ['privacy']);
  sync((r) => replies.push(r));
  authorize.success({});
  await frame();
  const profile = { nickname: '玩家', avatarUrl: 'avatar.png' };
  assert.deepEqual(calls, ['privacy', 'settings', ['userInfo', false]]);
  assert.deepEqual(replies, [ok(profile)]);
  assert.deepEqual(hub.session.profile, profile);
  assert.equal(hub.privacy.status, 'granted');
  assert.equal(buttons.length, 1);
});

test('profile privacy refusal, missing user scope and retry hints remain distinct', async (t) => {
  const { namespace, buttons } = host();
  const calls = [];
  let agree = false;
  namespace.requirePrivacyAuthorize = ({ success, fail }) => {
    calls.push('prompt');
    if (agree) success({});
    else fail({ errMsg: 'privacy denied' });
  };
  namespace.getSetting = ({ success }) => {
    calls.push('settings');
    success({ authSetting: { 'scope.userInfo': false } });
  };
  namespace.getUserInfo = ({ success }) => { calls.push('unexpected read'); success({}); };
  const hub = await start(t, createWechatDriver({ namespace }));
  const replies = [];
  hub.nativeHotspots.sync([{ kind: 'profile', rect, onTrigger: (r) => replies.push(r) }]);
  buttons[0].tap();
  await frame();
  assert.deepEqual(replies.shift(), fail('user.denied_privacy', 'privacy denied'));
  assert.equal(hub.privacy.status, 'denied');
  agree = true;
  buttons[0].tap({});
  await frame();
  assert.equal(hub.privacy.status, 'granted');
  assert.deepEqual(replies.shift(), fail('platform.not_granted', 'privacy_granted_retry_profile'));
  delete namespace.getSetting;
  buttons[0].tap({ errMsg: '104' });
  await frame();
  assert.deepEqual(replies.shift(), fail('platform.not_granted', 'privacy_granted_retry_profile'));
  assert.deepEqual(calls, ['prompt', 'prompt', 'settings', 'prompt']);
  assert.equal(hub.session.profile, null);
});

test('WeChat privacy errors give a profile retry hint after consent when scope.userInfo is missing', async (t) => {
  const { namespace, buttons } = host();
  const calls = [];
  namespace.requirePrivacyAuthorize = ({ success }) => { calls.push('privacy'); success({}); };
  namespace.getSetting = ({ success }) => {
    calls.push('settings');
    success({ authSetting: { 'scope.userInfo': false } });
  };
  namespace.getUserInfo = ({ success }) => { calls.push('unexpected read'); success({}); };
  const hub = await start(t, createWechatDriver({ namespace }));
  const replies = [];
  hub.nativeHotspots.sync([{ kind: 'profile', rect, onTrigger: (r) => replies.push(r) }]);
  buttons[0].tap({ errMsg: 'getUserInfo:fail privacy permission is not authorized' });
  await frame();
  assert.deepEqual(calls, ['privacy', 'settings']);
  assert.equal(hub.privacy.status, 'granted');
  assert.deepEqual(replies, [fail('platform.not_granted', 'privacy_granted_retry_profile')]);
});

test('undeclared WeChat profile scopes and player cancellations never prompt for privacy', async (t) => {
  const { namespace, buttons } = host();
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  let prompts = 0;
  namespace.requirePrivacyAuthorize = ({ success }) => { prompts++; success({}); };
  const hub = await start(t, createWechatDriver({ namespace }));
  const replies = [];
  hub.nativeHotspots.sync([{ kind: 'profile', rect, onTrigger: (r) => replies.push(r) }]);
  const undeclared = ['getUserInfo:fail api scope is not declared in the privacy agreement', 'errno 112'];
  const cancelled = ['getUserInfo:fail auth deny', 'getUserInfo:fail cancel'];
  for (const errMsg of [...undeclared, ...cancelled]) buttons[0].tap({ errMsg });
  await frame();
  assert.equal(prompts, 0);
  assert.equal(hub.privacy.status, 'unknown');
  assert.deepEqual(replies, [
    ...undeclared.map((msg) => fail('platform.not_granted', msg)),
    ...cancelled.map((msg) => fail('user.cancel', msg)),
  ]);
  assert.deepEqual(warnings, undeclared.map((msg) => ['[rhi:minigame] profile authorization unavailable:', msg]));
});

test('profile hotspots without a nickname still report platform failures when console.warn throws', async (t) => {
  const { namespace, buttons } = host();
  t.mock.method(console, 'warn', () => { throw new Error('console unavailable'); });
  const hub = await start(t, createWechatDriver({ namespace }));
  const replies = [];
  hub.nativeHotspots.sync([{ kind: 'profile', rect, onTrigger: (r) => replies.push(r) }]);
  buttons[0].tap({ errMsg: 'getUserInfo:ok' });
  buttons[0].tap({});
  assert.deepEqual(replies, [fail('platform.not_granted', 'getUserInfo:ok'), fail('platform.not_granted')]);
});

test('hidden, replaced and disposed profile buttons cannot deliver stale native results', async (t) => {
  const { namespace, buttons } = host();
  let finish;
  namespace.requirePrivacyAuthorize = ({ success }) => success({});
  namespace.getSetting = ({ success }) => success({ authSetting: { 'scope.userInfo': true } });
  namespace.getUserInfo = ({ success }) => { finish = success; };
  const hub = await start(t, createWechatDriver({ namespace }));
  const replies = [];
  const profile = { kind: 'profile', rect, onTrigger: (r) => replies.push(r) };
  const late = { userInfo: { nickName: 'stale' } };
  hub.nativeHotspots.sync([profile]);
  buttons[0].tap({ errMsg: 'privacy' });
  await frame();
  hub.nativeHotspots.clear();
  buttons[0].tap(late);
  hub.nativeHotspots.sync([profile]);
  finish(late);
  await frame();
  assert.equal(hub.session.profile, null);
  hub.nativeHotspots.sync([{ ...profile, rect: { ...rect, left: 100 } }]);
  buttons[0].tap(late);
  assert.equal(hub.session.profile, null);
  buttons[1].tap({ errMsg: 'privacy' });
  await frame();
  hub.dispose();
  assert.deepEqual(await hub.init(), ok());
  finish(late);
  buttons[1].tap(late);
  await frame();
  assert.equal(hub.privacy.status, 'unknown');
  assert.equal(hub.session.profile, null);
  assert.deepEqual(replies, []);
});

test('clearing a pending profile hotspot prevents a late user info read or retry hint', async (t) => {
  const { namespace } = host();
  let tap, allow, reads = 0;
  namespace.createUserInfoButton = () => ({ onTap(fn) { tap = fn; }, destroy() {} });
  namespace.requirePrivacyAuthorize = ({ success }) => success({});
  namespace.getSetting = ({ success }) => { allow = success; };
  namespace.getUserInfo = ({ success }) => { reads++; success({}); };
  const hub = await start(t, createWechatDriver({ namespace }));
  const replies = [];
  hub.nativeHotspots.sync([{ kind: 'profile', rect, onTrigger: (r) => replies.push(r) }]);
  tap({ errMsg: 'privacy' });
  await frame();
  hub.nativeHotspots.clear();
  allow({ authSetting: { 'scope.userInfo': true } });
  await frame();
  assert.equal(reads, 0);
  assert.deepEqual(replies, []);
});
