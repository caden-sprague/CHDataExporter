import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { dirname } from 'node:path';
import { loadChart } from './loaders/index.ts';
import { hashChart } from './hash.ts';
import { CACHE_VERSION, MANIFEST_VERSION, VERSION } from './version.ts';

/** One chart in the library manifest. Kept small: this file gets exchanged in Phase 4. */
export type ManifestEntry = {
  /** Path relative to the scanned root. */
  source: string;
  type: 'sng' | 'zip' | 'folder';
  name?: string;
  artist?: string;
  charter?: string;
  playable: boolean;
  /** The match key for sync; `null` for unplayable charts. */
  chartHash: string | null;
  localMd5: string;
};

export type Manifest = {
  version: typeof MANIFEST_VERSION;
  generatedAt: string;
  /** The root as passed to scanLibrary. */
  root: string;
  charts: ManifestEntry[];
  errors: { source: string; message: string }[];
};

type CacheEntry = { mtimeMs: number; size: number; entry?: ManifestEntry; error?: string };
type CacheMeta = { cacheVersion: number; chsync: string };
type CacheFile = { meta: CacheMeta; entries: Record<string, CacheEntry> };

const CHART_MARKERS = ['notes.chart', 'notes.mid', 'song.ini'];
const CHART_FILE_EXTS = ['.sng', '.zip'];

export type ScanOptions = {
  /** Where to write manifest.json. */
  out?: string;
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
};

export type ScanResult = {
  manifest: Manifest;
  /** Charts served from the (path, size, mtime) cache without re-hashing. */
  cacheHits: number;
  elapsedMs: number;
};

/**
 * Walks `root` recursively. Every `.sng`/`.zip` is a chart; so is every directory that
 * directly contains `notes.chart`, `notes.mid`, or `song.ini` (chart folders are leaves,
 so nested junk inside a chart folder can't be misread as more charts).
 * Results are cached by (path, size, mtime) in `.chsync-cache.json` next to the manifest,
 * so rescans only hash what changed.
 */
export async function scanLibrary(root: string, opts: ScanOptions = {}): Promise<ScanResult> {
  const started = Date.now();
  const outPath = resolveProcessPath(opts.out ?? 'manifest.json');
  const cachePath = join(dirname(outPath), '.chsync-cache.json');
  const absRoot = resolve(root);

  const found: string[] = [];
  await findCharts(absRoot, found);

  const cache = await readCache(cachePath);
  const entries: (ManifestEntry | undefined)[] = new Array(found.length);
  const errors: { source: string; message: string }[] = [];
  const errorCache: Record<string, string> = {};
  let cacheHits = 0;
  let done = 0;

  const next = { index: 0 };
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next.index++;
      if (i >= found.length) return;
      const path = found[i];
      // Manifest sources always use forward slashes, whatever the host OS prefers.
      const rel = (relative(absRoot, path) || path).replaceAll('\\', '/');
      try {
        const st = await stat(path);
        const cached = cache[rel];
        if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
          cacheHits++;
          if (cached.entry) entries[i] = cached.entry;
          if (cached.error) errors.push({ source: rel, message: cached.error });
        } else {
          const result = await scanOne(path, rel);
          if (result.entry) {
            entries[i] = result.entry;
            cache[rel] = { size: st.size, mtimeMs: st.mtimeMs, entry: result.entry };
          } else {
            errors.push({ source: rel, message: result.error! });
            errorCache[rel] = result.error!;
            cache[rel] = { size: st.size, mtimeMs: st.mtimeMs, error: result.error };
          }
        }
      } catch (err) {
        errors.push({ source: rel, message: err instanceof Error ? err.message : String(err) });
      }
      opts.onProgress?.(++done, found.length);
    }
  };

  const concurrency = Math.max(1, opts.concurrency ?? 4);
  await Promise.all(Array.from({ length: Math.min(concurrency, found.length) }, () => worker()));

  const charts = entries
    .filter((e): e is ManifestEntry => e !== undefined)
    .sort((a, b) => a.source.localeCompare(b.source, undefined, { numeric: true }));
  errors.sort((a, b) => a.source.localeCompare(b.source, undefined, { numeric: true }));

  const manifest: Manifest = { version: MANIFEST_VERSION, generatedAt: new Date().toISOString(), root, charts, errors };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(manifest, null, 2));
  await writeCache(cachePath, cache);

  return { manifest, cacheHits, elapsedMs: Date.now() - started };
}

/** Hashes one chart; failures come back as `{ error }` so one bad file can't kill a scan. */
async function scanOne(path: string, rel: string): Promise<{ entry?: ManifestEntry; error?: string }> {
  try {
    const h = hashChart(await loadChart(path));
    return {
      entry: {
        source: rel,
        type: h.sourceType,
        ...(h.name !== undefined && { name: h.name }),
        ...(h.artist !== undefined && { artist: h.artist }),
        ...(h.charter !== undefined && { charter: h.charter }),
        playable: h.playable,
        chartHash: h.chartHash,
        localMd5: h.localMd5,
      },
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function findCharts(dir: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      // A directory that IS a chart is a leaf; anything else recurses.
      if (await isChartFolder(full)) out.push(full);
      else await findCharts(full, out);
    } else if (CHART_FILE_EXTS.includes(extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
}

async function isChartFolder(dir: string): Promise<boolean> {
  const names = await readdir(dir);
  return names.some((n) => CHART_MARKERS.includes(n.toLowerCase()));
}

function resolveProcessPath(p: string): string {
  return resolve(p);
}

/** Loads the scan cache; tolerates the pre-versioned flat format and stale versions. */
async function readCache(path: string): Promise<Record<string, CacheEntry>> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Partial<CacheFile>;
    if (parsed?.entries && typeof parsed.entries === 'object') {
      const meta = parsed.meta ?? { cacheVersion: 0, chsync: 'unknown' };
      if (meta.cacheVersion !== CACHE_VERSION) return {}; // semantics changed: rehash everything
      return parsed.entries;
    }
    return (parsed ?? {}) as Record<string, CacheEntry>; // legacy flat cache
  } catch {
    return {};
  }
}

async function writeCache(path: string, entries: Record<string, CacheEntry>): Promise<void> {
  const file: CacheFile = { meta: { cacheVersion: CACHE_VERSION, chsync: VERSION }, entries };
  await writeFile(path, JSON.stringify(file));
}
