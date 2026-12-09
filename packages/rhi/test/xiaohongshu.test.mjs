import test from 'node:test';
import assert from 'node:assert/strict';
import { composeDrivers, ok } from '@lumiogames/rhi';
import { createXiaohongshuDriver } from '@lumiogames/rhi/drivers/xiaohongshu';
import { browser, frame, query, start } from './runtime-fixture.mjs';

function host(version = 9550001) {
  const b = browser('zh-CN'),
    values = new Map(),
    log = [];
  Object.defineProperty(b.window, 'localStorage', {
    get() {
      assert.fail('offline host must not use browser storage');
    },
  });
  const sdk = {
    getLaunchOptions: async () => ({ miniToolEnv: { buildVersion: version } }),
    getStorage: async ({ key }) => ({ data: values.get(key) ?? '' }),
    setStorage: async ({ key, data }) => {
      JSON.parse(data);
      values.set(key, data);
    },
    removeStorage: async ({ key }) => values.delete(key),
    writeTempFile: async (p) => {
      log.push(['temp', p]);
      return { filePath: '/local/tmp.png' };
    },
    saveImageToPhotosAlbum: async (p) => log.push(['album', p]),
    postNote: async (p) => log.push(['post', p]),
    share: async (p) => log.push(['share', p]),
    rewardAuthor: async () => log.push(['reward']),
  };
  b.window.xhs = { miniTool: sdk };
  return { ...b, values, log, sdk };
}
test('XHS asynchronous preferences, native image export, social share and postNote run entirely inside miniTool', async (t) => {
  const b = host(),
    gate = Promise.withResolvers();
  let width = 390;
  const dataUrl = 'data:image/png;base64,AA==';
  b.sdk.getWindowInfo = async () => ({
    windowWidth: width,
    windowHeight: 740,
    pixelRatio: 3,
    safeArea: { top: 9, bottom: 730, left: 0, right: width },
    menuButtons: { capsule: { width: 50, height: 32, bottom: 62 } },
  });
  const primary = createXiaohongshuDriver({ window: b.window, appreciationEnabled: true }),
    h = await start(t, composeDrivers(primary, { connect: () => assert.fail() }), {
      analytics: () => assert.fail(),
      community: { openUrl: () => assert.fail() },
    });
  assert.equal(h.viewport.metrics.insets.top, 62);
  b.sdk.getLaunchOptions = async () => ({ language: 'ja_JP', miniToolEnv: { buildVersion: 9550001 } });
  b.emit('languagechange');
  await frame();
  assert.equal(h.locale, 'ja-JP');
  assert.equal(b.document.documentElement.lang, 'ja-JP');
  assert.equal(h.viewport.metrics.insets.bottom, 10);
  width = 800;
  b.emit('resize');
  await frame();
  assert.equal(h.viewport.metrics.width, 800);
  assert(!h.canUse('analytics.track'));
  assert.deepEqual(await h.storage.get('missing'), ok(null));
  assert.equal(h.storage.kind, 'local');
  const normal = b.sdk.setStorage;
  b.sdk.setStorage = async (p) => {
    await gate.promise;
    return normal(p);
  };
  const pending = h.preferences.set('flags', { music: false });
  assert(!b.values.has('flags'));
  gate.resolve();
  assert((await pending).ok);
  assert.deepEqual(await h.preferences.get('flags'), ok({ music: false }));
  b.values.set('bad', '{');
  assert.equal((await h.storage.get('bad')).code, 'input.invalid');
  b.sdk.setStorage = async () => {
    throw { code: 'QUOTA' };
  };
  assert.equal((await h.storage.set('unconfirmed', 'x')).nativeCode, 'QUOTA');
  assert.deepEqual(await h.media.saveImage({ dataUrl }), ok('saved'));
  assert.deepEqual(b.log.slice(-2), [
    ['temp', { data: dataUrl }],
    ['album', { filePath: '/local/tmp.png' }],
  ]);
  assert.deepEqual(await h.share.shareImage({ dataUrl }), ok('requested'));
  assert.deepEqual(b.log.at(-1), ['share', { type: 'image', image_resource: dataUrl }]);
  assert.deepEqual(await h.share.post({ text: 'score', image: { path: 'native-file' } }), ok('opened'));
  assert.deepEqual(b.log.at(-1)[1].mediaInfo.image_resources, [{ url: 'native-file' }]);
  assert((await h.community.openLink({ action: 'appreciation' })).ok);
  assert.equal((await h.media.saveImage({ path: 'https://example.org/file' })).code, 'input.invalid');
  b.sdk.saveImageToPhotosAlbum = async () => {
    throw { errMsg: 'user cancel' };
  };
  assert.deepEqual(await h.media.saveImage({ path: 'local' }), ok('cancelled'));
});
test('XHS version and allowlist gate native storage and beta features; absent/old version retains 56px inset', async (t) => {
  for (const version of [null, 9459999]) {
    const b = host(version),
      h = await start(t, createXiaohongshuDriver({ window: b.window }));
    assert.equal(h.storage.kind, 'unavailable');
    assert.equal((await h.preferences.set('key', 1)).code, 'platform.not_wired');
    assert.equal(h.viewport.metrics.insets.top, 56);
    assert(!h.canUse('share.link'));
  }
});
test('XHS per-item cloud receipts, uncertain writes, duplicate rows and server-gated board denial stay distinguishable', async (t) => {
  const b = host();
  let rows = [],
    status = 'UNKNOWN',
    denied = false,
    rankDenied = false,
    inserts = 0;
  Object.assign(b.sdk, {
    queryCloudStorage: async () => {
      if (denied) throw { errCode: 1006 };
      return { items: rows };
    },
    addCloudStorage: async ({ items }) => {
      inserts++;
      if (status === 'SUCCESS') rows = [{ ...items[0], id: 'a' }];
      return { data: [{ status, id: 'a' }] };
    },
    updateCloudStorage: async ({ items }) => {
      rows = items;
      return { data: [{ id: 'a', status: 'SUCCESS' }] };
    },
    submitScore: async ({ score }) => {
      if (rankDenied) throw { errCode: 1005 };
      return { score };
    },
    getRankList: async () => ({ data: [{ rank: 1, score: 4, nickname: 'X' }] }),
  });
  const h = await start(t, createXiaohongshuDriver({ window: b.window }));
  assert.equal((await h.cloudSave.write('p', 2, null)).code, 'platform.error');
  assert.equal(inserts, 1);
  status = 'SUCCESS';
  assert.deepEqual(await h.cloudSave.write('p', 3, null), ok({ revision: 1 }));
  assert.deepEqual(await h.cloudSave.write('p', 5, 1), ok({ revision: 2 }));
  assert.equal((await h.cloudSave.write('p', 6, null)).value.conflict.value, 5);
  assert.equal((await h.cloudSave.write('p', 'a'.repeat(65536), 2)).code, 'save.too_large');
  rows.push({ ...rows[0], id: 'b' });
  assert.equal((await h.cloudSave.read('p')).code, 'account.conflict');
  denied = true;
  assert.equal((await h.cloudSave.read('p')).code, 'platform.not_granted');
  assert.equal(h.availability('cloudSave.write'), 'off');
  assert.deepEqual(await h.leaderboard.submit('1', 96.8), ok({ stored: 96.8 }));
  assert.equal((await h.leaderboard.submit('6', 1)).code, 'input.invalid');
  assert.equal((await h.leaderboard.query({ ...query, period: 'week' })).value.entries[0].score, 4);
  rankDenied = true;
  assert.equal((await h.leaderboard.submit('1', 1)).nativeCode, '1005');
  assert(!h.canUse('leaderboard.query'));
});
