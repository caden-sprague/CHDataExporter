import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { startServer, type ServerHandle } from '../src/web/server.ts';

import { fileURLToPath } from 'node:url';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const GOLDEN_HASH = 'TPe7CNKUhtla5wCXm-iM_3PfT4GxDeLWyQCU6YQ1pes=';

let handle: ServerHandle;
let base: string;
let dir: string;

async function post(path: string, body: unknown): Promise<{ status: number; data: any }> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

async function job(id: number): Promise<any> {
  const res = await fetch(`${base}/api/job?id=${id}`);
  return res.json();
}

async function waitDone(id: number, timeoutMs = 10_000): Promise<any> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const j = await job(id);
    if (j.status !== 'running') return j;
    if (Date.now() > end) throw new Error(`job ${id} timeout`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'chsync-web-'));
  handle = await startServer({ port: 0, publicDir: fileURLToPath(new URL('../public', import.meta.url)) });
  base = `http://localhost:${handle.port}`;
});

afterAll(async () => {
  await handle.close();
});

describe('chsync web ui', () => {
  it('serves the app shell with correct content types', async () => {
    const html = await fetch(`${base}/`).then((r) => r.text());
    expect(html).toContain('chsync');

    const js = await fetch(`${base}/app.js`);
    expect(js.headers.get('content-type')).toContain('javascript');

    const css = await fetch(`${base}/styles.css`);
    expect(css.headers.get('content-type')).toContain('css');
  });

  it('404s unknown paths and validates scan input', async () => {
    expect((await fetch(`${base}/nope.js`)).status).toBe(404);

    const bad = await post('/api/scan', { dir: 'does/not/exist' });
    expect(bad.status).toBe(400);
    expect(bad.data.error).toMatch(/not a directory/);
  });

  it('runs a scan job to completion', async () => {
    const out = join(dir, 'scan-manifest.json');
    const { status, data } = await post('/api/scan', { dir: FIXTURES, out });
    expect(status).toBe(202);

    const done = await waitDone(data.jobId);
    expect(done.status).toBe('done');
    expect(done.result.chartCount).toBe(2);
    expect(done.result.errors).toEqual([]);
    expect(done.result.manifestPath).toBe(out);

    const paradise = (done.result.charts as any[]).find((c) => c.source.endsWith('.sng'));
    expect(paradise).toMatchObject({ name: 'Paradise', chartHash: GOLDEN_HASH, playable: true });
  });

  it('diffs two manifests', async () => {
    const mine = join(dir, 'mine.json');
    const theirs = join(dir, 'theirs.json');
    await writeFile(
      mine,
      JSON.stringify({ charts: [{ playable: false, chartHash: null }] }),
    );
    await writeFile(
      theirs,
      JSON.stringify({
        charts: [
          { source: 'p', playable: true, chartHash: GOLDEN_HASH, name: 'Paradise', artist: 'INFINITE', charter: 'azn' },
          { source: 'broken', playable: false, chartHash: null },
        ],
      }),
    );

    const { status, data } = await post('/api/diff', { mine, theirs });
    expect(status).toBe(200);
    expect(data.missingCount).toBe(1);
    expect(data.missing[0].chartHash).toBe(GOLDEN_HASH);
    expect(data.ignored).toBe(1);
  });

  it('pull dry-run plans without touching the filesystem', async () => {
    const mine = join(dir, 'mine2.json');
    const theirs = join(dir, 'theirs2.json');
    await writeFile(mine, JSON.stringify({ charts: [] }));
    await writeFile(
      theirs,
      JSON.stringify({
        charts: [{ source: 'p', playable: true, chartHash: GOLDEN_HASH, name: 'Paradise', artist: 'INFINITE', charter: 'azn' }],
      }),
    );

    const { status, data } = await post('/api/pull', {
      mine,
      theirs,
      out: join(dir, 'out'),
      dryRun: true,
    });
    expect(status).toBe(202);
    const done = await waitDone(data.jobId);
    expect(done.status).toBe('done');
    expect(done.result.dryRun).toBe(true);
    expect(done.result.wouldPull).toHaveLength(1);
  });

  it('validates the picker kind', async () => {
    const { status, data } = await post('/api/pick', { kind: 'banana' });
    expect(status).toBe(400);
    expect(data.error).toMatch(/dir, file, or save/);
  });

  it('rejects pull with a missing manifest', async () => {
    const { status, data } = await post('/api/pull', { theirs: 'nope.json' });
    expect(status).toBe(400);
    expect(data.error).toMatch(/no such|not a chsync manifest|ENOENT/i);
  });
});
