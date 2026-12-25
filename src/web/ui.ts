import openBrowser from 'open';
import { startServer } from './server.ts';

export type UiOptions = { port: number; openBrowser: boolean };

/** Starts the local web app, opens the browser, and blocks until Ctrl-C. */
export async function startUi(opts: UiOptions): Promise<number> {
  const handle = await startServer({ port: opts.port });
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
