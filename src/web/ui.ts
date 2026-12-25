import openBrowser from 'open';
import { startServer } from './server.ts';

export type UiOptions = { port: number; openBrowser: boolean };

/** Starts the local web app, opens the browser, and blocks until Ctrl-C. */
export async function startUi(opts: UiOptions): Promise<number> {
  let handle;
  try {
    handle = await startServer({ port: opts.port });
  } catch (err) {
    // Already running (or port squatted): fall back to any free port rather than dying --
    // double-clicking the binary twice must not look like "nothing happened".
    if (!isAddrInUse(err)) throw err;
    console.log(`Port ${opts.port} is busy; picking a free port instead.`);
    handle = await startServer({ port: 0 });
  }

  const url = `http://localhost:${handle.port}`;
  console.log(`chsync UI running at ${url}  (Ctrl-C to stop)`);

  if (opts.openBrowser) {
    await openBrowser(url).catch(() => {
      console.log(`(couldn't launch a browser automatically — open ${url} manually)`);
    });
  }

    let closing = false;
  const close = (): void => {
    if (closing) return;
    closing = true;
    void handle.close().then(() => process.exit(0));
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);

  // Block until a signal closes us; the listening server keeps the loop alive.
  await new Promise<void>(() => {});
  return 0;
}

function isAddrInUse(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === 'EADDRINUSE'
  );
}
