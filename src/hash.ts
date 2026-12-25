import { scanChartFolder } from 'scan-chart';
import type { LoadedChart } from './types.ts';

/** Full `chsync hash` output. */
export type HashResult = {
  source: string;
  sourceType: LoadedChart['sourceType'];
  name?: string;
  artist?: string;
  charter?: string;
  playable: boolean;
  /** BLAKE3 of the chart file + ini modifiers, base64url. The key Clone Hero and enchor.us use. */
  chartHash: string | null;
  trackHashes: { instrument: string; difficulty: string; hash: string }[];
  /** MD5 over the unpacked chart files (names + bytes). NOT the md5 shown on enchor.us. */
  localMd5: string;
  /** Bare names of the chart's files. */
  files: string[];
  /** Present when the chart isn't playable. */
  folderIssues?: { folderIssue: string; description: string }[];
};

/**
 * Hashes a loaded chart with scan-chart.
 * - `chartHash`: stays stable across audio re-encodes, so it is the right match key.
 * - `localMd5`: reproducible locally, but the enchor.us md5 is computed on the charter's
 *   original upload and cannot be recomputed from a downloaded song — don't conflate them.
 */
export function hashChart(chart: LoadedChart): HashResult {
  const scan = scanChartFolder(chart.files);

  return {
    source: chart.source,
    sourceType: chart.sourceType,
    name: scan.name,
    artist: scan.artist,
    charter: scan.charter,
    playable: scan.playable,
    chartHash: scan.playable ? scan.chartHash : null,
    trackHashes: scan.playable
      ? (scan.notesData?.trackHashes ?? []).map(({ instrument, difficulty, hash }) => ({
          instrument,
          difficulty,
          hash,
        }))
      : [],
    localMd5: scan.md5,
    files: chart.files.map((f) => f.fileName).sort(),
    ...(scan.playable ? {} : { folderIssues: scan.folderIssues }),
  };
}
