import { readFile } from 'node:fs/promises';
import { SngStream } from 'parse-sng';
import type { ChartFile } from '../types.ts';

/**
 * Unpacks a .sng file into its contained chart files.
 * `generateSongIni: true` is required: the .sng format stores metadata, not a literal
 * song.ini, and without this the metadata (and therefore the md5) comes out wrong.
 */
export async function loadSng(sngPath: string): Promise<ChartFile[]> {
  const data = await readFile(sngPath);
  const stream = new SngStream(new Blob([data]).stream(), { generateSongIni: true });

  return new Promise<ChartFile[]>((resolve, reject) => {
    const files: ChartFile[] = [];

    // `nextFile` is `null` on the last file; drain it, then resolve.
    stream.on(
      'file',
      (fileName: string, fileStream: ReadableStream<Uint8Array>, nextFile: (() => void) | null) => {
        drain(fileStream).then(
          (fileData) => {
            files.push({ fileName, data: fileData });
            if (nextFile) nextFile();
            else resolve(files);
          },
          (err: unknown) => reject(err),
        );
      },
    );
    stream.on('error', (err: unknown) => reject(err));
    stream.start();
  });
}

/** Reads a ReadableStream to completion and concatenates it into one Uint8Array. */
function drain(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    const reader = stream.getReader();
    const read = (): void => {
      reader.read().then(({ done, value }) => {
        if (done) {
          const total = chunks.reduce((n, c) => n + c.length, 0);
          const out = new Uint8Array(total);
          let offset = 0;
          for (const c of chunks) {
            out.set(c, offset);
            offset += c.length;
          }
          resolve(out);
        } else {
          chunks.push(value);
          read();
        }
      }, reject);
    };
    read();
  });
}
