import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { loadChartFolder } from './folder.ts';
import { loadSng } from './sng.ts';
import { loadZip } from './zip.ts';
import type { LoadedChart } from '../types.ts';

export { loadChartFolder, loadSng, loadZip };

/** Detects the input type (directory, .sng, .zip) and loads its chart files. */
export async function loadChart(path: string): Promise<LoadedChart> {
  const st = await stat(path);

  if (st.isDirectory()) {
    return { source: path, sourceType: 'folder', files: await loadChartFolder(path) };
  }
  if (!st.isFile()) {
    throw new Error(`not a file or directory: ${path}`);
  }

  const ext = extname(path).toLowerCase();
  switch (ext) {
    case '.sng':
      return { source: path, sourceType: 'sng', files: await loadSng(path) };
    case '.zip':
      return { source: path, sourceType: 'zip', files: loadZip(path) };
    default:
      throw new Error(`unsupported file type "${ext}" (expected .sng, .zip, or a chart folder)`);
  }
}
