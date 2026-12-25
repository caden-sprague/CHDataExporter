import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChartFile } from '../types.ts';

/** Reads the regular files directly inside `folderPath` (non-recursive) as bare-named `ChartFile`s. */
export async function loadChartFolder(folderPath: string): Promise<ChartFile[]> {
  const entries = await readdir(folderPath, { withFileTypes: true });
  const files = await Promise.all(
    entries
      .filter((e) => e.isFile())
      .map(async (e) => ({
        fileName: e.name,
        data: new Uint8Array(await readFile(join(folderPath, e.name))),
      })),
  );
  return files;
}
