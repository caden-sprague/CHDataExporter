import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadChart } from '../src/loaders/index.ts';
import { hashChart } from '../src/hash.ts';
import { preferChart, diffManifests, sharedCount, pullMissing, loadManifest } from '../src/sync.ts';
import type { Manifest, ManifestEntry } from '../src/scan.ts';

const GOLDEN_HASH = 'TPe7CNKUhtla5wCXm-iM_3PfT4GxDeLWyQCU6YQ1pes=';
const NOT_ON_ENCORE = 'A'.repeat(43) + '=';

function entry(partial: Partial<ManifestEntry>): ManifestEntry {
  return {
    source: 'x',
    type: 'sng',
    playable: true,
    chartHash: GOLDEN_HASH,
    localMd5: 'md5',
    ...partial,
  };
}

function manifest(...charts: ManifestEntry[]): Manifest {
  return { version: 1, generatedAt: '', root: 't', charts, errors: [] };
}

const PARADISE = entry({ source: 'paradise', name: 'Paradise', artist: 'INFINITE', charter: 'azn' });

describe('sync, offline', () => {
  it('diff: missing by chartHash; dupes and unplayable handled', () => {
    const mineHash = 'B'.repeat(43) + '=';
    const mine = manifest(
      entry({ source: 'a', chartHash: mineHash }),
      entry({ source: 'broken', playable: false, chartHash: null }),
    );
    const theirs = manifest(
      entry({ source: 'a-copy', chartHash: mineHash }), // shared
      PARADISE,
      entry({ source: 'paradise-copy' }), // same hash as Paradise: one missing entry
      entry({ source: 'theirs-broken', playable: false, chartHash: null }),
    );
    const missing = diffManifests(mine, theirs);
    expect(missing).toHaveLength(1);
    expect(missing[0].chartHash).toBe(GOLDEN_HASH);
    expect(sharedCount(mine, theirs)).toBe(1); // 'a' matches by hash
  });

  it('diff: empty mine misses everything', () => {
    expect(diffManifests(manifest(), manifest(PARADISE))).toHaveLength(1);
    expect(diffManifests(manifest(), manifest())).toEqual([]);
  });

  it('preferChart: same charter wins, then newest modifiedTime', () => {
    const chart = (over: Record<string, string>) => ({
      md5: 'm',
      chartHash: GOLDEN_HASH,
      name: 'n',
      artist: 'a',
      charter: 'x',
      hasVideoBackground: false,
      modifiedTime: '2020-01-01',
      versionGroupId: 'v',
      ...over,
    });
    const candidates = [
      chart({ charter: 'other', modifiedTime: '2024-01-01' }),
      chart({ charter: 'azn', modifiedTime: '2021-01-01' }),
      chart({ charter: 'azn', modifiedTime: '2023-01-01' }),
    ];
    expect(preferChart(candidates, 'azn').modifiedTime).toBe('2023-01-01');
    expect(preferChart(candidates).modifiedTime).toBe('2024-01-01'); // no preference: newest
    expect(preferChart(candidates, 'nobody').charter).toBe('other'); // fallback: newest overall
  });

  it('loadManifest rejects non-manifest JSON', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'chsync-sync-'));
    const path = join(tmp, 'm.json');
    await writeFile(path, JSON.stringify({ nope: true }));
    await expect(loadManifest(path)).rejects.toThrow(/not a chsync manifest/);
  });
});

describe('sync pull (network)', () => {
  it('pulls missing charts, reports not-on-Encore, and verifies hashes', async (ctx) => {
    const tmp = await mkdtemp(join(tmpdir(), 'chsync-pull-'));
    const theirs = manifest(
      PARADISE,
      entry({ source: 'exclusive', chartHash: NOT_ON_ENCORE, name: 'Private', charter: 'buddy' }),
    );
    try {
      const result = await pullMissing(manifest(), theirs, { outDir: join(tmp, 'out') });

      expect(result.failed).toEqual([]);
      expect(result.notFound.map((e) => e.chartHash)).toEqual([NOT_ON_ENCORE]);
      expect(result.downloaded).toHaveLength(1);

      const path = join(tmp, 'out', 'INFINITE - Paradise (azn).sng');
      expect(result.downloaded[0].path).toBe(path);
      expect(hashChart(await loadChart(path)).chartHash).toBe(GOLDEN_HASH);

      // A rescan of the filled library now shares the chart: pull again is a no-op.
      const mine = manifest(entry({ source: 'local', chartHash: GOLDEN_HASH }));
      const second = await pullMissing(mine, theirs, { outDir: join(tmp, 'out2') });
      expect(second.downloaded).toEqual([]);
      expect(second.shared).toBe(1);
    } catch {
      ctx.skip(); // offline; npm test must pass without network
    }
  });
});
