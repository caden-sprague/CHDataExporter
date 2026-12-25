import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, posix, resolve } from 'node:path';
import { scanLibrary } from '../scan.ts';
import { diffManifests, loadManifest, pullMissing } from '../sync.ts';
import { pickPath, type PickKind } from './picker.ts';

export type JobEvent = { kind: string; [key: string]: unknown };

export type Job = {
  id: number;
  kind: 'scan' | 'pull';
  status: 'running' | 'done' | 'error';
  events: JobEvent[];
  result?: Record<string, unknown>;
  error?: string;
};

const jobs = new Map<number, Job>();
let nextJobId = 1;

export type ServerHandle = {
  port: number;
  close(): Promise<void>;
};

export type StartOptions = {
  port?: number; // 0 = pick free
  publicDir?: string;
};

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function defaultPublicDir(): string {
  // Packaged exe: files embedded in the pkg snapshot next to the bundle.
  // Dev: npm scripts run at the repo root. Override everything with CHSYNC_PUBLIC_DIR.
  const candidates = [
    process.env.CHSYNC_PUBLIC_DIR,
    typeof __SNAPSHOT_PUBLIC === 'string' ? __SNAPSHOT_PUBLIC : '/snapshot/chsync/public',
    join(dirname(process.execPath), 'public'),
    join(process.cwd(), 'public'),
  ].filter((c): c is string => typeof c === 'string' && c !== '');

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[candidates.length - 1];
}

export function startServer(opts: StartOptions = {}): Promise<ServerHandle> {
  const publicDir = opts.publicDir ?? defaultPublicDir();
  const server = createServer((req, res) => {
    void route(req, res, publicDir).catch((err) => {
      json(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
  });

  return new Promise((resolveHandle, reject) => {
    server.on('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolveHandle({
        port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

// ---------------------------------------------------------------- routes

async function route(req: IncomingMessage, res: ServerResponse, publicDir: string): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;

  if (req.method === 'GET' && !path.startsWith('/api/')) {
    return serveStatic(path, res, publicDir);
  }

  if (req.method === 'POST' && path === '/api/pick') {
    const body = await readJsonBody(res, req);
    const kind = body.kind as PickKind;
    if (kind !== 'dir' && kind !== 'file' && kind !== 'save') {
      return json(res, 400, { error: 'kind must be dir, file, or save' });
    }
    try {
      // Blocks until the native dialog is closed; the FE disables the button meanwhile.
      const picked = await pickPath(kind, typeof body.title === 'string' ? body.title : 'chsync');
      return json(res, 200, { path: picked });
    } catch (err) {
      return json(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (req.method === 'GET' && path === '/api/job') {
    const job = jobs.get(Number(url.searchParams.get('id')));
    if (!job) return json(res, 404, { error: 'no such job' });
    // Events are appended by the running job; snapshot for the poll response.
    return json(res, 200, { ...job, events: [...job.events] });
  }

  if (req.method === 'POST' && path === '/api/scan') {
    const body = await readJsonBody(res, req);
    const dir = resolve(String(body.dir ?? ''));
    const out = typeof body.out === 'string' && body.out ? resolve(body.out) : undefined;
    const st = await stat(dir).catch(() => null);
    if (!st?.isDirectory()) return json(res, 400, { error: `not a directory: ${dir}` });

    const job = newJob('scan');
    runJob(job, async () => {
      const result = await scanLibrary(dir, {
        out,
        onProgress: (done, total) => job.events.push({ kind: 'progress', done, total }),
      });
      return {
        manifestPath: out ?? 'manifest.json',
        chartCount: result.manifest.charts.length,
        charts: result.manifest.charts,
        errors: result.manifest.errors,
        cacheHits: result.cacheHits,
        elapsedMs: result.elapsedMs,
      };
    });
    return json(res, 202, { jobId: job.id });
  }

  if (req.method === 'POST' && path === '/api/diff') {
    const body = await readJsonBody(res, req);
    const { mine, theirs } = await loadPairOr400(res, body);
    if (!mine || !theirs) return;

    const missing = diffManifests(mine, theirs);
    const playable = theirs.charts.filter((c) => c.playable && c.chartHash).length;
    return json(res, 200, {
      missingCount: missing.length,
      missing,
      ignored: theirs.charts.length - playable,
    });
  }

  if (req.method === 'POST' && path === '/api/pull') {
    const body = await readJsonBody(res, req);
    const { mine, theirs } = await loadPairOr400(res, body);
    if (!mine || !theirs) return;

    const outDir = resolve(String(body.out ?? '.'));
    const dryRun = body.dryRun === true;
    const job = newJob('pull');
    const missing = diffManifests(mine, theirs);
    job.events.push({ kind: 'plan', missing: missing.length });

    runJob(job, async () => {
      if (dryRun) {
        return { dryRun: true, wouldPull: missing };
      }
      const seen = new Set<string>();
      const result = await pullMissing(mine, theirs, {
        outDir,
        noVideo: body.noVideo === true,
        onDownloaded: (entry, path) => {
          if (entry.chartHash && !seen.has(entry.chartHash)) seen.add(entry.chartHash);
          job.events.push({ kind: 'downloaded', name: entry.name, path });
        },
        onProgress: (done, total) => job.events.push({ kind: 'progress', done, total }),
      });
      return {
        downloadedCount: result.downloaded.length,
        shared: result.shared,
        notFound: result.notFound,
        failed: result.failed,
      };
    });
    return json(res, 202, { jobId: job.id });
  }

  json(res, 404, { error: `no route: ${req.method} ${path}` });
}

// ---------------------------------------------------------------- jobs

function newJob(kind: Job['kind']): Job {
  const job: Job = { id: nextJobId++, kind, status: 'running', events: [] };
  jobs.set(job.id, job);
  return job;
}

function runJob(job: Job, fn: () => Promise<Record<string, unknown>>): void {
  void fn().then(
    (result) => {
      job.result = result;
      job.status = 'done';
    },
    (err: unknown) => {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : String(err);
    },
  );
}

async function loadPairOr400(
  res: ServerResponse,
  body: Record<string, unknown>,
): Promise<{ mine?: Awaited<ReturnType<typeof loadManifest>>; theirs?: Awaited<ReturnType<typeof loadManifest>> }> {
  try {
    const mine = await loadManifest(resolve(String(body.mine ?? 'manifest.json')));
    const theirs = await loadManifest(resolve(String(body.theirs ?? '')));
    return { mine, theirs };
  } catch (err) {
    json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    return {};
  }
}

// ---------------------------------------------------------------- plumbing

async function serveStatic(path: string, res: ServerResponse, publicDir: string): Promise<void> {
  const rel = path === '/' ? 'index.html' : path.slice(1);
  // pkg's virtual fs lives under /snapshot/... in posix form; resolve() would
  // drive-letter it on Windows and break every lookup.
  const snapshot = publicDir.startsWith('/snapshot/');
  const root = snapshot ? publicDir.replace(/\/+$/, '') : resolve(publicDir);
  const relPosix = posix.normalize(rel).replaceAll('\\', '/');
  if (relPosix.startsWith('..')) return json(res, 400, { error: 'bad path' });

  const file = snapshot ? `${root}/${relPosix}` : resolve(join(root, relPosix));
  if (!snapshot && !file.startsWith(root)) return json(res, 400, { error: 'bad path' });

  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    json(res, 404, { error: `not found: ${path}` });
  }
}

function json(res: ServerResponse, code: number, body: unknown): void {
  if (res.writableEnded) return;
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readJsonBody(res: ServerResponse, req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, reject) => {
    let data = '';
    req.on('data', (chunk: Buffer) => (data += chunk));
    req.on('end', () => {
      if (data.trim() === '') return resolveBody({});
      try {
        resolveBody(JSON.parse(data));
      } catch {
        json(res, 400, { error: 'invalid JSON body' });
        resolveBody({});
      }
    });
    req.on('error', reject);
  });
}

void jobs; // exported via closure; keeps ts happy if unused in some builds
