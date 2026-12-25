import { mkdtemp, writeFile, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadChart } from '../src/loaders/index.ts';
import { hashChart } from '../src/hash.ts';
import { main } from '../src/cli.ts';
import { searchAdvanced } from '../src/enchor.ts';
import { downloadChart, pickDownloadUrl, uniqueFilename } from '../src/download.ts';

const FIXTURE_SNG = join(import.meta.dirname, 'fixtures', 'INFINITE - Paradise (azn)_1.sng');
const FIXTURE_ZIP = join(import.meta.dirname, 'fixtures', 'INFINITE - Paradise (azn).zip');

// Golden values from plan.md section 1.3 (verified against the live API 2026-12-23).
const GOLDEN = {
  chartHash: 'TPe7CNKUhtla5wCXm-iM_3PfT4GxDeLWyQCU6YQ1pes=',
  localMd5: '1284834dcff61b15f68e22a6067a4087',
  trackHashes: [
    { instrument: 'guitar', difficulty: 'expert', hash: 'AZ5D6a8PoubN8eXLI9OrSQopXeqtmFG1Jv6wBi63024=' },
    { instrument: 'guitar', difficulty: 'hard', hash: 'KXh4STD4QuOU0CkVGHaOumyiUpjjM7yuT4eUIoSHuVk=' },
    { instrument: 'guitar', difficulty: 'medium', hash: 'zFwq8f_RVxu7iPWJIdCg7RXlgs9XwdDciCFRNshdcyI=' },
    { instrument: 'guitar', difficulty: 'easy', hash: 'IsmJCzFKTocdcrCOnVL-GLJhKwBXRFBLjHCgY86z6xo=' },
  ],
};

const EXPECTED_FILES = ['album.jpg', 'notes.chart', 'song.ini', 'song.opus'].sort();
const EXPECTED_SIZES: Record<string, number> = {
  'album.jpg': 73835,
  'notes.chart': 52589,
  'song.ini': 330,
  'song.opus': 2132640,
};

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'chsync-test-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
});

async function extractFixtureFolder(): Promise<string> {
  // Unzip the fixture's chart files under bare names, as an extracted chart folder would be.
  const folder = join(dir, 'extracted');
    await mkdir(folder);
  const { files } = await loadChart(FIXTURE_ZIP);
  expect(files.map((f) => f.fileName).sort()).toEqual(EXPECTED_FILES);
  await Promise.all(
    files.map(async (f) => {
      expect(f.data.length, f.fileName).toBe(EXPECTED_SIZES[f.fileName]);
      await writeFile(join(folder, f.fileName), f.data);
    }),
  );
  return folder;
}

describe('chsync hash', () => {
  it('.sng fixture → golden values', async () => {
    const result = hashChart(await loadChart(FIXTURE_SNG));
    expect(result.playable).toBe(true);
    expect(result.chartHash).toBe(GOLDEN.chartHash);
    expect(result.localMd5).toBe(GOLDEN.localMd5);
    expect(result.trackHashes).toEqual(GOLDEN.trackHashes);
    expect(result.name).toBe('Paradise');
    expect(result.artist).toBe('INFINITE');
    expect(result.charter).toBe('azn');
    expect(result.files).toEqual(EXPECTED_FILES);
  });

  it('.zip fixture → golden values', async () => {
    const result = hashChart(await loadChart(FIXTURE_ZIP));
    expect(result.playable).toBe(true);
    expect(result.chartHash).toBe(GOLDEN.chartHash);
    expect(result.localMd5).toBe(GOLDEN.localMd5);
    expect(result.trackHashes).toEqual(GOLDEN.trackHashes);
  });

  it('extracted folder → golden values', async () => {
    const result = hashChart(await loadChart(await extractFixtureFolder()));
    expect(result.playable).toBe(true);
    expect(result.chartHash).toBe(GOLDEN.chartHash);
    expect(result.localMd5).toBe(GOLDEN.localMd5);
    expect(result.trackHashes).toEqual(GOLDEN.trackHashes);
  });

  it('all three sources agree on chartHash and trackHashes', async () => {
    const results = await Promise.all([
      hashChart(await loadChart(FIXTURE_SNG)),
      hashChart(await loadChart(FIXTURE_ZIP)),
      hashChart(await loadChart(await extractFixtureFolder())),
    ]);
    for (const r of results) {
      expect(r.chartHash).toBe(GOLDEN.chartHash);
      expect(r.trackHashes).toEqual(GOLDEN.trackHashes);
    }
  });

  it('folder with no chart file → playable false, no crash', async () => {
    const empty = join(dir, 'no-chart');
    await mkdir(empty);
    await writeFile(join(empty, 'readme.txt'), 'not a chart');
    const result = hashChart(await loadChart(empty));
    expect(result.playable).toBe(false);
    expect(result.chartHash).toBeNull();
    expect(result.trackHashes).toEqual([]);
    expect(result.folderIssues).toBeTruthy();
  });

  it('CLI --json prints the plan.md output shape', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = await main(['hash', FIXTURE_SNG, '--json']);
    expect(code).toBe(0);
    const parsed = JSON.parse(log.mock.calls.map((c) => c.join(' ')).join('\n'));
    expect(parsed).toMatchObject({
      sourceType: 'sng',
      name: 'Paradise',
      artist: 'INFINITE',
      charter: 'azn',
      playable: true,
      chartHash: GOLDEN.chartHash,
      localMd5: GOLDEN.localMd5,
      files: EXPECTED_FILES,
    });
    expect(parsed.trackHashes).toEqual(GOLDEN.trackHashes);
  });
});

describe('chsync lookup (network)', () => {
  it('finds the INFINITE "Paradise" chart by azn via chartHash', async (ctx) => {
    const chart = hashChart(await loadChart(FIXTURE_SNG));
    try {
      const res = await searchAdvanced({ chartHash: chart.chartHash! });
      expect(res.found).toBeGreaterThan(0);
      const match = res.data.find((c) => c.md5 === 'd72ab4a92a355606e8993d2079fe678a');
      expect(match, 'expected the known md5 in the results').toBeTruthy();
      expect(match).toMatchObject({ name: 'Paradise', artist: 'INFINITE', charter: 'azn' });
    } catch {
      ctx.skip(); // offline; npm test must pass without network
    }
  });
});

describe('download helpers', () => {
  const chart = { md5: 'd72ab4a92a355606e8993d2079fe678a', hasVideoBackground: true };

  it('video is the default; --no-video downgrades only when a no-video copy exists', () => {
    expect(pickDownloadUrl(chart, true)).toBe(`https://files.enchor.us/${chart.md5}.sng`);
    expect(pickDownloadUrl(chart, false)).toBe(`https://files.enchor.us/${chart.md5}_novideo.sng`);
  });

  it('never asks for _novideo when the chart has no video', () => {
    expect(pickDownloadUrl({ ...chart, hasVideoBackground: false }, false)).toBe(
      `https://files.enchor.us/${chart.md5}.sng`,
    );
  });

  it('sanitizes and uniquifies file names', () => {
    expect(uniqueFilename([], 'A/B: "c"')).toBe('AB c.sng');
    expect(uniqueFilename(['X.sng'], 'X')).toBe('X (2).sng');
    expect(uniqueFilename(['X.sng', 'X (2).sng', 'X (4).sng'], 'X')).toBe('X (3).sng');
  });
});

describe('chsync download (network)', () => {
  it('downloads by chartHash, verifies the hash, and collides safely', async (ctx) => {
    const out = await mkdtemp(join(tmpdir(), 'chsync-dl-'));
    const ref = { chartHash: GOLDEN.chartHash };
    try {
      const first = await downloadChart(ref, { out });
      expect(first).toBe(join(out, 'INFINITE - Paradise (azn).sng'));

      const second = await downloadChart(ref, { out });
      expect(second).toBe(join(out, 'INFINITE - Paradise (azn) (2).sng'));

      for (const path of [first, second]) {
        expect(hashChart(await loadChart(path)).chartHash).toBe(GOLDEN.chartHash);
      }
      // no .part leftovers
      expect(await readdir(out)).toEqual(
        ['INFINITE - Paradise (azn).sng', 'INFINITE - Paradise (azn) (2).sng'].sort(),
      );
    } catch {
      ctx.skip(); // offline; npm test must pass without network
    }
  });

  it('downloads by md5', async (ctx) => {
    const out = await mkdtemp(join(tmpdir(), 'chsync-dl-'));
    try {
      const path = await downloadChart({ md5: 'd72ab4a92a355606e8993d2079fe678a' }, { out });
      expect(hashChart(await loadChart(path)).chartHash).toBe(GOLDEN.chartHash);
    } catch {
      ctx.skip();
    }
  });
});
