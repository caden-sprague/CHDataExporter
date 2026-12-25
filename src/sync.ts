import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { searchAdvanced } from './enchor.ts';
import { fetchChartFile } from './download.ts';
import type { EnchorChart } from './enchor.ts';
import type { Manifest, ManifestEntry } from './scan.ts';

/** Hash lookups per API request; the field takes comma-separated lists. */
const BATCH_SIZE = 50;

export async function loadManifest(path: string): Promise<Manifest> {
  const parsed = JSON.parse(await readFile(path, 'utf8')) as Partial<Manifest> | null;
  if (!parsed || !Array.isArray(parsed.charts)) {
    throw new Error(`not a chsync manifest: ${path}`);
  }
  if (parsed.version !== undefined && parsed.version !== 1) {
    throw new Error(`${path}: manifest version ${parsed.version} not supported (this build reads version 1)`);
  }
  return parsed as Manifest;
}

function playableHashes(m: Manifest): Set<string> {
  return new Set(m.charts.filter((c) => c.playable && c.chartHash).map((c) => c.chartHash!));
}

/** Charts in `theirs` (by chartHash) that `mine` lacks. Unplayable charts can't match. */
export function diffManifests(mine: Manifest, theirs: Manifest): ManifestEntry[] {
  const have = playableHashes(mine);
  const missing = new Map<string, ManifestEntry>();
  for (const chart of theirs.charts) {
    if (!chart.playable || !chart.chartHash || have.has(chart.chartHash)) continue;
    if (!missing.has(chart.chartHash)) missing.set(chart.chartHash, chart);
  }
  return [...missing.values()];
}

/** Charts both sides have, counted by unique chartHash. */
export function sharedCount(mine: Manifest, theirs: Manifest): number {
  const mineHashes = playableHashes(mine);
  return new Set(theirs.charts.filter((c) => c.playable && c.chartHash && mineHashes.has(c.chartHash)).map((c) => c.chartHash!))
    .size;
}

/** Several uploads can share a chartHash (re-encodes): prefer the same charter, then newest. */
export function preferChart(candidates: EnchorChart[], wantCharter?: string): EnchorChart {
  const matching = wantCharter ? candidates.filter((c) => c.charter === wantCharter) : [];
  const pool = matching.length > 0 ? matching : candidates;
  return [...pool].sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime))[0];
}

/** Looks many chartHashes up in batches; value is `[]` when the hash isn't on Encore. */
export async function resolveChartHashes(hashes: string[]): Promise<Map<string, EnchorChart[]>> {
  const resolved = new Map<string, EnchorChart[]>();
  for (let i = 0; i < hashes.length; i += BATCH_SIZE) {
    const batch = [...new Set(hashes)].slice(i, i + BATCH_SIZE).filter((h) => !resolved.has(h));
    if (batch.length === 0) continue;
    const res = await searchAdvanced({ chartHash: batch.join(','), perPage: 100 });

    const grouped = new Map<string, EnchorChart[]>();
    for (const chart of res.data) {
      const list = grouped.get(chart.chartHash) ?? [];
      list.push(chart);
      grouped.set(chart.chartHash, list);
    }
    for (const hash of batch) resolved.set(hash, grouped.get(hash) ?? []);
  }
  return resolved;
}

export type PullResult = {
  downloaded: { entry: ManifestEntry; path: string }[];
  failed: { entry: ManifestEntry; message: string }[];
  /** On Encore by nobody — ask your friend for the file. */
  notFound: ManifestEntry[];
  /** Unique chartHashes both sides already share. */
  shared: number;
};

/**
 * Phase 4: download everything in `theirs` that `mine` lacks, into `outDir`.
 * Lookups are batched; downloads run `concurrency` at a time (small: be nice to the CDN).
 */
export async function pullMissing(
  mine: Manifest,
  theirs: Manifest,
  opts: {
    outDir: string;
    noVideo?: boolean;
    concurrency?: number;
    onDownloaded?: (entry: ManifestEntry, path: string) => void;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<PullResult> {
  const missing = diffManifests(mine, theirs);
  const shared = sharedCount(mine, theirs);
  const resolved = await resolveChartHashes(missing.map((e) => e.chartHash!));

  const notFound: ManifestEntry[] = [];
  const queue: { entry: ManifestEntry; chart: EnchorChart }[] = [];
  for (const entry of missing) {
    const candidates = resolved.get(entry.chartHash!) ?? [];
    if (candidates.length === 0) notFound.push(entry);
    else queue.push({ entry, chart: preferChart(candidates, entry.charter) });
  }

  await mkdir(opts.outDir, { recursive: true });
  const downloaded: PullResult['downloaded'] = [];
  const failed: PullResult['failed'] = [];
  let nextIndex = 0;

    const worker = async (): Promise<void> => {
    for (;;) {
      const i = nextIndex++;
      if (i >= queue.length) return;
      const { entry, chart } = queue[i];
      try {
        const path = await fetchChartFile(chart, { outDir: opts.outDir, noVideo: opts.noVideo });
        downloaded.push({ entry, path });
        opts.onDownloaded?.(entry, path);
      } catch (err) {
        failed.push({ entry, message: err instanceof Error ? err.message : String(err) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 2, queue.length) }, worker));

  return { downloaded, failed, notFound, shared };
}
