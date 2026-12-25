import { main } from './cli.ts';

// Promise, not top-level await: keeps the entry bundleable to CommonJS for pkg.
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
