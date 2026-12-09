import { accessSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const root = new URL('../', import.meta.url);
rmSync(new URL('dist/', root), { recursive: true, force: true });
const run = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.json'], { cwd: root, stdio: 'inherit' });
if (run.error) throw run.error;
if (run.status !== 0) process.exit(run.status ?? 1);
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
for (const name of readdirSync(new URL('src/drivers/', root))) {
  const key = './drivers/' + name.replace(/\.ts$/, '');
  if (!manifest.exports[key]) throw new Error('Missing driver export ' + key);
}
for (const { types, import: entry } of Object.values(manifest.exports)) {
  accessSync(new URL(types, root));
  accessSync(new URL(entry, root));
}
