import { build } from 'esbuild';
import { exec } from '@yao-pkg/pkg';
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

const DIST = 'dist';
const ENTRY = 'src/main.ts';
const BUNDLE = `${DIST}/chsync.cjs`;

// pkg's virtual fs roots the snapshot at the build directory's name; tell the server
// via define where public/ will live inside the binary.
const SNAPSHOT_PUBLIC = `/snapshot/${path.basename(path.resolve('.'))}/public`;

// target -> output name. Build natively per-OS (CI matrix); the fabricator step needs to
// run a binary matching the target platform/arch, so cross-building from one host is flaky.
const TARGETS = {
  'darwin-arm64': ['node22-darwin-arm64', 'chsync-macos-arm64'],
  'darwin-x64': ['node22-darwin-x64', 'chsync-macos-x64'],
  'linux-x64': ['node22-linux-x64', 'chsync-linux-x64'],
  'linux-arm64': ['node22-linux-arm64', 'chsync-linux-arm64'],
  'win-x64': ['node22-win-x64', 'chsync-windows-x64.exe'],
};

const requested = process.argv.slice(2);
const unknown = requested.filter((t) => !(t in TARGETS));
if (unknown.length > 0) {
  console.error(`unknown target(s): ${unknown.join(', ')}; valid: ${Object.keys(TARGETS).join(', ')}`);
  process.exit(1);
}
const selected = Object.entries(TARGETS).filter(([key]) => requested.length === 0 || requested.includes(key));

await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });

await build({
  entryPoints: [ENTRY],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: BUNDLE,
  sourcemap: false,
  minify: false,
  legalComments: 'none',
  define: { __SNAPSHOT_PUBLIC: JSON.stringify(SNAPSHOT_PUBLIC) },
});
console.log(`bundled -> ${BUNDLE}`);

for (const [, [target, out]] of selected) {
  // --config: without it the `pkg.assets` globs are silently ignored.
  await exec([
    BUNDLE,
    '--compress',
    'GZip',
    '--config',
    'package.json',
    '--target',
    target,
    '--output',
    `${DIST}/${out}`,
  ]);
  console.log(`built -> ${DIST}/${out}`);
}

// The UI is also embedded in each binary via package.json#pkg assets; this copy is for
// running the bundle directly / zipping alongside.
await cp('public', `${DIST}/public`, { recursive: true });

const files = await readdir(DIST);
console.log('\ndist/:', files.filter((f) => !f.endsWith('.cjs')).join(', '));
