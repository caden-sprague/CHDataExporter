import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createRequire } from 'node:module';
import openBrowser from 'open';
import sanitizeFilename from 'sanitize-filename';
import { chartPageUrl, sngUrl, searchAdvanced } from './enchor.ts';
import { hashChart } from './hash.ts';
import { loadChart } from './loaders/index.ts';
import type { EnchorChart } from './enchor.ts';

const { version: VERSION } = createRequire(import.meta.url)('../package.json') as { version: string };

export type ChartRef = { chartHash?: string; md5?: string };
export type DownloadOptions = { out?: string; noVideo?: boolean; open?: boolean };

/** Raised for conditions that must not be retried (e.g. HTTP 404, hash mismatch). */
export class DownloadError extends Error {}

/**
 * Finds the chart on enchor.us. `chartHash` may match several uploads (re-encodes);
 * the newest `modifiedTime` wins. `md5` is exact.
 */
export async function resolveChart(ref: ChartRef): Promise<EnchorChart> {
  const query = ref.chartHash !== undefined ? { chartHash: ref.chartHash } : { hash: ref.md5 };
  const res = await searchAdvanced(query);
  if (res.found === 0 || res.data.length === 0) {
    throw new DownloadError('not on Chorus Encore');
  }
  return [...res.data].sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime))[0];
}

/** `<md5>.sng`; the lighter `<md5>_novideo.sng` copy only when video isn't wanted and exists. */
export function pickDownloadUrl(chart: Pick<EnchorChart, 'md5' | 'hasVideoBackground'>, preferVideo: boolean): string {
  return sngUrl(chart.md5, preferVideo || !chart.hasVideoBackground);
}

/**
 * `Artist - Title (charter)` sanitized to `<name>.sng`; on collision appends ` (2)`, ` (3)`, …
 * `existing` is the directory's current file names.
 */
export function uniqueFilename(existing: string[], base: string): string {
  const clean = sanitizeFilename(`${base}.sng`);
  if (!existing.includes(clean)) return clean;
  for (let n = 2; ; n++) {
    const candidate = sanitizeFilename(`${base} (${n}).sng`);
    if (!existing.includes(candidate)) return candidate;
  }
}

/** Streams `url` to `dest`, retrying network errors and 5xx; 404 fails immediately. */
export async function downloadFile(url: string, dest: string, attempts = 3): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': `chsync/${VERSION}` } });
      if (res.status === 404) throw new DownloadError('file missing on Chorus Encore');
      if (!res.ok) {
        if (res.status < 500 || attempt === attempts) {
          throw new DownloadError(`download failed: HTTP ${res.status} for ${url}`);
        }
        await sleep(1000 * attempt);
        continue;
      }
      if (!res.body) throw new DownloadError(`empty response body for ${url}`);
      await pipeline(
        Readable.fromWeb(res.body as import('node:stream/web').ReadableStream),
        createWriteStream(dest),
      );
      return;
    } catch (err) {
      if (err instanceof DownloadError) throw err;
      lastError = err;
      if (attempt < attempts) await sleep(1000 * attempt);
    }
  }
  throw new Error(`download failed after ${attempts} attempts: ${url}`, { cause: lastError });
}

/**
 * Downloads the chart's .sng into `outDir` and verifies its chartHash against the one the
 * API reported. Streams to `<name>.sng.part`, so a half-finished file never looks like a
 * song; the `.part` file is promoted only once the hash check passes.
 */
export async function fetchChartFile(
  chart: EnchorChart,
  opts: { outDir: string; noVideo?: boolean },
): Promise<string> {
  const finalPath = join(
    opts.outDir,
    uniqueFilename(await dirListing(opts.outDir), `${chart.artist} - ${chart.name} (${chart.charter})`),
  );
  const partPath = `${finalPath}.part`;
  const url = pickDownloadUrl(chart, opts.noVideo !== true);

  try {
    await downloadFile(url, partPath);
    await rename(partPath, finalPath);
  } catch (err) {
    await rm(partPath, { force: true }).catch(() => {});
    throw err;
  }

  // The download is only good if its chartHash matches the one the API promised.
  const local = hashChart(await loadChart(finalPath));
  if (local.chartHash !== chart.chartHash) {
    await rm(finalPath, { force: true }).catch(() => {});
    throw new DownloadError(
      `downloaded chartHash ${local.chartHash} does not match ${chart.chartHash}; file deleted`,
    );
  }
  return finalPath;
}

/** Resolves `ref` against enchor.us, then downloads it. With `open`, just opens the page. */
export async function downloadChart(ref: ChartRef, opts: DownloadOptions = {}): Promise<string> {
  const chart = await resolveChart(ref);

  if (opts.open) {
    const url = chartPageUrl(chart.md5);
    await openBrowser(url);
    return url;
  }

  return fetchChartFile(chart, { outDir: opts.out ?? process.cwd(), noVideo: opts.noVideo });
}

async function dirListing(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    await mkdir(dir, { recursive: true }); // missing dir: let the write create it
    return [];
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
