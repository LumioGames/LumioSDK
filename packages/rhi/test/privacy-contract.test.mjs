import test from 'node:test';
import assert from 'node:assert/strict';
import { ok } from '@lumiogames/rhi';
import { createWechatDriver } from '@lumiogames/rhi/drivers/wechat';
import { createDouyinDriver } from '@lumiogames/rhi/drivers/douyin';
import { start } from './runtime-fixture.mjs';

const opened = ok({ action: 'openPrivacy' });
const detail = 'openPrivacyContract:fail internal error';
const brokenViewer = ({ fail }) => fail({ errMsg: detail, errCode: 123 });

async function privacyHub(t, create, namespace, privacyContract) {
  const copies = [];
  const hub = await start(t, create({
    privacyContract,
    namespace: {
      openPrivacyContract: brokenViewer,
      setClipboardData({ data, success }) {
        copies.push(data);
        success({});
      },
      ...namespace,
    },
  }), { communityEntries: { privacy: { url: 'https://example.org/privacy' } } });
  t.after(() => assert.deepEqual(copies, [], 'openPrivacy must never fall back to copying a URL'));
  assert.equal(hub.community.describeEntry('privacy').action, 'openPrivacy');
  return hub;
}

for (const [platform, host, create] of [
  ['wechat', '微信', createWechatDriver],
  ['douyin', '抖音', createDouyinDriver],
]) {
  test(platform + ' starts the contract in the tap and skips all fallback work on success or cancel', async (t) => {
    const calls = [];
    t.mock.method(console, 'warn', () => calls.push('warn'));
    let cancel = false;
    const hub = await privacyHub(t, create, {
      openPrivacyContract({ success, fail }) {
        calls.push('viewer');
        if (cancel) fail({ errMsg: 'openPrivacyContract:fail cancel' });
        else success({});
      },
      getPrivacySetting({ success }) { calls.push('settings'); success({}); },
      showModal({ success }) { calls.push('modal'); success({}); },
    }, () => { calls.push('copy'); return {}; });
    const pending = hub.community.openEntry('privacy');
    assert.deepEqual(calls, ['viewer']);
    assert.deepEqual(await pending, opened);
    cancel = true;
    assert.equal((await hub.community.openEntry('privacy')).code, 'user.cancel');
    assert.deepEqual(calls, ['viewer', 'viewer']);
  });

  test(platform + ' uses the contract name or default Chinese summary without granting consent', async (t) => {
    const warnings = [];
    t.mock.method(console, 'warn', (...args) => warnings.push(args));
    const calls = [];
    const content = `本小游戏严格遵守${host}官方《用户隐私保护指引》，仅在您主动使用昵称头像上榜、好友排行、保存分享图或复制内容时经官方授权处理对应信息，不收集无关个人数据。您也可随时在${host}小游戏右上角「···」→「设置」中查看与管理隐私授权。`;
    for (const name of ['小游戏隐私说明', '  ', undefined]) {
      const hub = await privacyHub(t, create, {
        openPrivacyContract(o) { calls.push('viewer'); brokenViewer(o); },
        getPrivacySetting({ success, fail }) {
          calls.push('settings');
          if (name === undefined) fail({ errMsg: 'unavailable' });
          else success({ privacyContractName: name });
        },
        showModal({ success, fail, ...args }) { calls.push(args); success({ confirm: true }); },
      });
      const pending = hub.community.openEntry('privacy');
      assert.deepEqual(calls, ['viewer']);
      assert.deepEqual(await pending, opened);
      assert.deepEqual(calls.splice(0), ['viewer', 'settings', {
        title: name?.trim() || '用户隐私保护指引',
        content,
        showCancel: false,
        confirmText: '知道了',
      }]);
      assert.deepEqual(warnings.shift(), [`[rhi:${platform}] openPrivacyContract failed:`, detail]);
      assert.equal(hub.privacy.status, 'unknown');
    }
  });

  test(platform + ' resolves localized modal copy only on failure and skips unnecessary title lookup', async (t) => {
    t.mock.method(console, 'warn', () => { throw new Error('console unavailable'); });
    const custom = { title: '隐私说明', content: '游戏资料仅用于榜单。', confirmText: '明白' };
    const calls = [];
    for (const copy of [custom, () => { calls.push('localize'); return custom; }]) {
      const hub = await privacyHub(t, create, {
        getPrivacySetting({ success }) { calls.push('settings'); success({}); },
        showModal({ success, fail, ...args }) { calls.push(args); success({}); },
      }, copy);
      assert.deepEqual(calls, []);
      assert.deepEqual(await hub.community.openEntry('privacy'), opened);
      if (typeof copy === 'function') assert.equal(calls.shift(), 'localize');
      assert.deepEqual(calls.splice(0), [{ ...custom, showCancel: false }]);
    }
  });

  test(platform + ' preserves the original viewer failure if the modal is absent or fails', async (t) => {
    t.mock.method(console, 'warn', () => {});
    let lookups = 0;
    for (const namespace of [{}, { showModal: ({ fail }) => fail({ errMsg: 'modal:fail cancel' }) }]) {
      const hub = await privacyHub(t, create, namespace, () => { lookups++; return {}; });
      assert.deepEqual(await hub.community.openEntry('privacy'), {
        ok: false, code: 'platform.error', nativeCode: '123', detail,
      });
    }
    assert.equal(lookups, 1);
  });
}

test('showModal alone does not enable WeChat privacy entry', async (t) => {
  const hub = await start(t, createWechatDriver({ namespace: { showModal() {} } }));
  assert.equal(hub.community.describeEntry('privacy').state, 'off');
});
