import { copyFile, mkdtemp, mkdir, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadChart } from '../src/loaders/index.ts';
import { scanLibrary } from '../src/scan.ts';

const FIXTURE_SNG = join(import.meta.dirname, 'fixtures', 'INFINITE - Paradise (azn)_1.sng');
const FIXTURE_ZIP = join(import.meta.dirname, 'fixtures', 'INFINITE - Paradise (azn).zip');
const GOLDEN_HASH = 'TPe7CNKUhtla5wCXm-iM_3PfT4GxDeLWyQCU6YQ1pes=';

let lib: string;
let out: string;

beforeEach(async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'chsync-scan-'));
  lib = join(tmp, 'lib');
  out = join(tmp, 'out');
  await mkdir(join(lib, 'nested', 'deep', 'Paradise'), { recursive: true });
  await mkdir(join(lib, 'broken'));
  await mkdir(join(lib, 'not-a-chart'));

  // .sng at the root, .zip buried two levels down, extracted chart folder three levels down.
  await copyFile(FIXTURE_SNG, join(lib, 'song.sng'));
    await copyFile(FIXTURE_ZIP, join(lib, 'nested', 'pack.zip'));
  const { files } = await loadChart(FIXTURE_ZIP);
  await Promise.all(
    files.map((f) => writeFile(join(lib, 'nested', 'deep', 'Paradise', f.fileName), f.data)),
  );

  // Unplayable "chart" (marker but no notes) and a plain folder that must be skipped.
  await writeFile(join(lib, 'broken', 'song.ini'), '[song]\nname=x\n');
  await writeFile(join(lib, 'not-a-chart', 'readme.txt'), 'hi');
});

async function scan() {
  return scanLibrary(lib, { out: join(out, 'manifest.json'), concurrency: 3 });
}

describe('chscan scan', () => {
  it('finds every chart recursively and hashes it', async () => {
    const { manifest } = await scan();
    expect(manifest.errors).toEqual([]);
    expect(manifest.charts.map((c) => c.source).sort()).toEqual([
      'broken',
      'nested/deep/Paradise',
      'nested/pack.zip',
      'song.sng',
    ]);
    for (const key of ['song.sng', 'nested/pack.zip', 'nested/deep/Paradise']) {
      const entry = manifest.charts.find((c) => c.source === key)!;
      expect(entry.playable).toBe(true);
      expect(entry.chartHash).toBe(GOLDEN_HASH);
      expect(entry).toMatchObject({ name: 'Paradise', artist: 'INFINITE', charter: 'azn' });
    }
    const broken = manifest.charts.find((c) => c.source === 'broken')!;
    expect(broken.playable).toBe(false);
    expect(broken.chartHash).toBeNull();
  });

  it('writes the manifest with root and timestamp', async () => {
    const { manifest } = await scan();
    expect(manifest.root).toBe(lib);
    expect(Number.isNaN(Date.parse(manifest.generatedAt))).toBe(false);
  });

  it('cache hits: an unchanged rescan rehashes nothing, a touched file is redone', async () => {
    const first = await scan();
    expect(first.cacheHits).toBe(0);

    const second = await scan();
    expect(second.cacheHits).toBe(4);
    expect(second.manifest.charts).toEqual(first.manifest.charts);

    // Touch one chart: only it is rehashed (mtime changes, content identical).
    const sng = join(lib, 'song.sng');
    const data = await import('node:fs/promises').then((m) => m.readFile(sng));
    await writeFile(sng, data);
    const now = new Date();
    await utimes(sng, now, new Date(Date.now() + 2000));

    const third = await scan();
    expect(third.cacheHits).toBe(3);
    expect(third.manifest.charts).toEqual(first.manifest.charts);
  });
});
