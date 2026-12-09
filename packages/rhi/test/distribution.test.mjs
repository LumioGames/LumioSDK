import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'package.json')));
const ids = [
  'lumio',
  'web',
  'wechat',
  'douyin',
  'taptap',
  'bilibili-mini',
  'bilibili-toy',
  'heybox',
  'steam',
  'crazygames',
  'poki',
  'newgrounds',
  'sim',
  'xiaohongshu',
  'reddit-devvit',
  'capacitor-mobile',
];
const packageName = '@lumiogames/rhi';
const forbiddenAds =
  /createRewardedVideoAd|createInterstitialAd|createCustomAd|createBannerAd|requestAd\(|rewardedBreak|commercialBreak|requestResponsiveBanner/;
const vendorTokens = /crazygames|poki|steamworks|simulated_friend/i;
const absoluteRoot = resolve(root);

test('manifest has exactly the supported ESM entry points and one optional runtime peer', async () => {
  assert.equal(manifest.name, packageName);
  assert.equal(manifest.version, '0.2.0');
  assert.equal(manifest.sideEffects, false);
  const entries = ['.', './minigame', ...ids.map((id) => './drivers/' + id)];
  assert.deepEqual(Object.keys(manifest.exports).sort(), entries.sort());
  assert.equal(manifest.dependencies, undefined);
  assert.deepEqual(manifest.peerDependencies, { '@lumiogames/sdk': '2.11.2' });
  assert(manifest.peerDependenciesMeta['@lumiogames/sdk'].optional);
  for (const [entry, paths] of Object.entries(manifest.exports)) {
    assert(existsSync(join(root, paths.types)));
    assert(existsSync(join(root, paths.import)));
    assert(Object.keys(await import(entry === '.' ? packageName : packageName + entry.slice(1))).length);
  }
  await assert.rejects(import('@lumiogames/rhi/dist/drivers/sim.js'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
});
test('raw Lumio and Steam artifacts contain no advertising implementation or foreign SDKs', () => {
  for (const id of ['lumio', 'steam']) {
    const js = readFileSync(join(root, 'dist/drivers/' + id + '.js'), 'utf8');
    assert.doesNotMatch(js, forbiddenAds);
    assert.doesNotMatch(js, /minigame\/|drivers\/sim|sdk\/simulator/);
    if (id === 'lumio') assert.doesNotMatch(js, vendorTokens);
  }
});
for (const id of ['core', 'minigame', ...ids]) {
  test('browser tree-shaking isolates ' + id + ' including transitive dependencies', async () => {
    const path =
      id === 'core' ? packageName : id === 'minigame' ? packageName + '/minigame' : packageName + '/drivers/' + id;
    const code =
      'export * from ' +
      JSON.stringify(path) +
      ';' +
      (ids.includes(id) ? 'export {createRhiHub} from "@lumiogames/rhi";' : '');
    const bundle = await build({
      stdin: { contents: code, resolveDir: root },
      absWorkingDir: root,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      minify: true,
      write: false,
      metafile: true,
      logLevel: 'silent',
    });
    const emitted = Object.entries(Object.values(bundle.metafile.outputs)[0].inputs)
      .filter(([, info]) => info.bytesInOutput > 0)
      .map(([name]) => name);
    const js = bundle.outputFiles[0].text;
    for (const other of ids.filter((other) => other !== id))
      assert(!emitted.some((p) => p.endsWith('/drivers/' + other + '.js')), other + ' leaked into ' + id);
    if (id !== 'sim') assert.doesNotMatch(js, /simulated_friend/);
    if (id !== 'lumio') assert(!emitted.some((p) => p.includes('node_modules/@lumiogames/sdk/')));
    assert(!emitted.some((p) => p.includes('node_modules/@lumiogames/sdk/simulator.')));
    if (!['minigame', 'wechat', 'douyin', 'taptap', 'bilibili-mini'].includes(id))
      assert(!emitted.some((p) => p.startsWith('dist/minigame/')));
    if (['core', 'lumio', 'steam', 'web'].includes(id)) {
      assert.doesNotMatch(js, forbiddenAds);
      assert.doesNotMatch(js, vendorTokens);
    }
    if (id !== 'newgrounds') assert.doesNotMatch(js, /newgrounds\.io/);
    if (id === 'bilibili-mini') assert.doesNotMatch(js, /createInterstitialAd|createBannerAd|createCustomAd/);
    if (id !== 'reddit-devvit') assert.doesNotMatch(js, /JOURNEY_RECEIPT|\/api\/rhi/);
    if (id !== 'xiaohongshu') assert.doesNotMatch(js, /miniToolEnv|rewardAuthor/);
    if (id !== 'capacitor-mobile') assert.doesNotMatch(js, /Capacitor|prepareRewardVideoAd|PlayGames/);
    if (id !== 'poki') assert.doesNotMatch(js, /PokiSDK/);
    if (id !== 'crazygames') assert.doesNotMatch(js, /CrazyGames/);
  });
}
test('Devvit client and server imports separately eliminate Redis transactions and browser transport', async () => {
  for (const symbol of ['createRedditDevvitDriver', 'handleDevvitRequest']) {
    const { outputFiles } = await build({
      stdin: {
        contents: 'export {' + symbol + '} from "@lumiogames/rhi/drivers/reddit-devvit"',
        resolveDir: root,
      },
      bundle: true,
      format: 'esm',
      minify: true,
      write: false,
    });
    const js = outputFiles[0].text;
    if (symbol === 'createRedditDevvitDriver') {
      assert.match(js, /\/api\/rhi/);
      assert(!js.includes('rhi:board:'));
    } else {
      assert(js.includes('rhi:board:'));
      assert(!js.includes('/api/rhi'));
      assert(!js.includes('navigateTo'));
    }
  }
});
test('external file: install resolves built ESM and strict declarations without installing the Lumio peer', () => {
  // Keep the consumer outside the source package to avoid resolving its development peer through ancestors.
  const fixture = mkdtempSync(join(dirname(absoluteRoot), '.rhi-consumer-'));
  const npmCache = join(absoluteRoot, '.work', 'npm-cache');
  mkdirSync(npmCache, { recursive: true });
  const env = {
    ...process.env,
    npm_config_cache: npmCache,
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
  };
  const npmArgs = ['install', '--offline', '--install-links', '--ignore-scripts', '--no-audit', '--no-fund'];
  try {
    writeFileSync(
      join(fixture, 'package.json'),
      JSON.stringify({
        name: 'rhi-consumer',
        version: '1.0.0',
        private: true,
        type: 'module',
        dependencies: { [packageName]: 'file:' + relative(fixture, absoluteRoot) },
      }),
    );
    const run = (command, args) =>
      execFileSync(command, args, { cwd: fixture, env, stdio: 'pipe', encoding: 'utf8' });
    if (process.env.npm_execpath) run(process.execPath, [process.env.npm_execpath, ...npmArgs]);
    else run('npm', npmArgs);
    const req = createRequire(join(fixture, 'consumer.mjs'));
    assert.throws(() => req.resolve('@lumiogames/sdk'), { code: 'MODULE_NOT_FOUND' });
    const source = [
      'import {createRhiHub} from "@lumiogames/rhi";',
      'import {createWebDriver} from "@lumiogames/rhi/drivers/web";',
      'const hub=createRhiHub(createWebDriver());',
      'const connected=await hub.init(); if (!connected.ok) throw new Error(connected.code);',
      'const result=await hub.cloudSave.write("p",{steps:[1,2]},null);',
      'if (result.ok) throw new Error("unexpected cloud storage");',
      'console.log(result.code); hub.dispose();',
    ].join('\n');
    writeFileSync(join(fixture, 'consumer.mjs'), source);
    writeFileSync(join(fixture, 'consumer.ts'), source);
    assert.equal(run(process.execPath, ['consumer.mjs']).trim(), 'platform.not_wired');
    const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
    run(process.execPath, [
      tsc,
      '--strict',
      '--noEmit',
      '--target',
      'ES2022',
      '--module',
      'NodeNext',
      'consumer.ts',
    ]);
    writeFileSync(
      join(fixture, 'mini.ts'),
      [
        'import {createRhiHub} from "@lumiogames/rhi";',
        'import {createWechatDriver} from "@lumiogames/rhi/drivers/wechat";',
        'const hub = createRhiHub(createWechatDriver({namespace:{}}));',
        'await hub.share.shareImage({path:"local.png"});',
      ].join('\n'),
    );
    run(process.execPath, [
      tsc,
      '--strict',
      '--noEmit',
      '--target',
      'ES2022',
      '--lib',
      'ES2022',
      '--module',
      'NodeNext',
      'mini.ts',
    ]);
    const packed = JSON.parse(
      run('npm', ['pack', absoluteRoot, '--offline', '--dry-run', '--ignore-scripts', '--json']),
    )[0];
    const files = new Set(packed.files.map((f) => f.path));
    for (const path of [
      'README.md',
      'LICENSE',
      'dist/index.js',
      'dist/index.d.ts',
      ...ids.map((id) => 'dist/drivers/' + id + '.js'),
    ])
      assert(files.has(path), path);
    for (const path of files)
      assert(
        !path.startsWith('.work/') && !path.startsWith('node_modules/') && !path.startsWith('test/'),
        basename(path),
      );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
