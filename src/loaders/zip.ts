import { unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import type { ChartFile } from '../types.ts';

const CHART_MARKERS = ['notes.chart', 'notes.mid', 'song.ini'];
const JUNK = ['__MACOSX/', '.DS_Store', 'Thumbs.db'];

/**
 * Unzips a .zip into memory and returns the files of the chart folder it contains
 * (the directory holding `notes.chart`, `notes.mid`, or `song.ini`), stripped to bare names.
 * Errors if the zip contains more than one chart (multi-chart zips are post-MVP).
 */
export function loadZip(zipPath: string): ChartFile[] {
  const entries = unzipSync(new Uint8Array(readFileSync(zipPath)));

  // Normalize: drop directory entries and junk, keep "path" -> bytes with forward slashes.
  const files = new Map<string, Uint8Array>();
  for (const [rawName, data] of Object.entries(entries)) {
    const name = rawName.replaceAll('\\', '/');
    if (name.endsWith('/')) continue; // directory entry
    if (JUNK.some((j) => name === j || name.startsWith(j))) continue;
    files.set(name, data);
  }

  // Every directory that directly contains a chart marker file is a candidate chart folder.
  const candidates = new Set<string>();
  for (const name of files.keys()) {
    const slash = name.lastIndexOf('/');
    const dir = slash === -1 ? '' : name.slice(0, slash);
    const base = slash === -1 ? name : name.slice(slash + 1);
    if (CHART_MARKERS.includes(base.toLowerCase())) candidates.add(dir);
  }

  if (candidates.size === 0) {
    throw new Error('zip contains no chart folder (no notes.chart, notes.mid, or song.ini)');
  }
  if (candidates.size > 1) {
    throw new Error(`zip contains ${candidates.size} charts`);
  }
  const chartDir = [...candidates][0];
  const prefix = chartDir === '' ? '' : `${chartDir}/`;

  return [...files.entries()]
    .filter(([name]) => name.startsWith(prefix) && !name.slice(prefix.length).includes('/'))
    .map(([name, data]) => ({ fileName: name.slice(prefix.length), data }));
}
