import { loadChart } from './loaders/index.ts';
import { hashChart } from './hash.ts';
import { chartPageUrl, sngUrl, searchAdvanced } from './enchor.ts';
import { DownloadError, downloadChart, type ChartRef } from './download.ts';
import { scanLibrary } from './scan.ts';
import { diffManifests, loadManifest, pullMissing } from './sync.ts';
import { startServer } from './web/server.ts';

const USAGE = `chsync — Clone Hero library sync

Usage:
  chsync hash <path> [--json]     Hash a song (.sng | .zip | chart folder)
  chsync lookup <path> [--json]   Hash a song and find it on enchor.us
  chsync download (--chart-hash <hash> | --md5 <md5>) [--out <dir>] [--no-video] [--open]
                                  Download a chart's .sng from enchor.us
  chsync scan <dir> [--out <file>]  Hash every chart under a library; writes manifest.json
  chsync diff mine.json theirs.json [--json]
                                  List their charts you don't have (by chartHash)
  chsync pull theirs.json [--mine <manifest>] [--out <dir>] [--dry-run] [--no-video]
                                  Download their missing charts from enchor.us
  chsync ui [--port <port>] [--no-open]
                                  Local web app for scan / compare / pull
  chsync --help`;

type Options = { json: boolean };

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;

  switch (command) {
    case '--help':
    case '-h':
      console.log(USAGE);
      return 0;

    case 'hash':
    case 'lookup': {
      // `<command> <path> [--json]`: the path comes first, flags after.
      const [path, ...flags] = rest;
      const opts: Options = { json: flags.includes('--json') };
      const result = await hashPath(path);
      printHash(result, opts);

      if (command === 'hash') return 0;

      if (!result.playable || result.chartHash === null) {
        console.error('error: chart is not playable; cannot look it up');
        return 1;
      }

      const res = await searchAdvanced({ chartHash: result.chartHash });
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
      } else if (res.found === 0) {
        console.log('not on Chorus Encore');
      } else {
        console.log(`Found ${res.found} match${res.found === 1 ? '' : 'es'} on Chorus Encore:`);
        for (const c of res.data) {
          console.log(`  ${c.name} — ${c.artist} (charter: ${c.charter})`);
          console.log(`    md5:      ${c.md5}`);
          console.log(`    page:     ${chartPageUrl(c.md5)}`);
          console.log(`    download: ${sngUrl(c.md5, true)}`);
        }
      }
      return 0;
    }

    case 'download': {
      const ref: ChartRef = {};
      if (flagValue(rest, '--chart-hash')) ref.chartHash = flagValue(rest, '--chart-hash');
      if (flagValue(rest, '--md5')) ref.md5 = flagValue(rest, '--md5');
      if (ref.chartHash === undefined && ref.md5 === undefined) {
        console.error('error: download needs --chart-hash or --md5\n');
        console.error(USAGE);
        return 1;
      }
      if (ref.chartHash !== undefined && ref.md5 !== undefined) {
        console.error('error: give --chart-hash or --md5, not both\n');
        console.error(USAGE);
        return 1;
      }
      const opts = {
        out: flagValue(rest, '--out'),
        noVideo: rest.includes("--no-video"),
        open: rest.includes('--open'),
      };

      try {
        const result = await downloadChart(ref, opts);
        if (opts.open) {
          console.log(`Opened ${result}`);
        } else {
          console.log(`Downloaded ${result} (chartHash verified)`);
        }
        return 0;
      } catch (err) {
        if (err instanceof DownloadError) {
          console.error(`error: ${err.message}`);
          return 1;
        }
        throw err; // unexpected: let the stack trace show
      }
    }

    case 'scan': {
      const [dir] = rest; // `scan <dir> [--out <file>]`
      if (!dir) {
        console.error('error: scan needs a directory to walk\n');
        console.error(USAGE);
        return 1;
      }
      const out = flagValue(rest, '--out') ?? 'manifest.json';

      const { manifest, cacheHits, elapsedMs } = await scanLibrary(dir, {
        out,
        onProgress: (done, total) => process.stderr.write(`\rScanning... ${done}/${total}`),
      });
      process.stderr.write('\n');

        console.log(
        `Scanned ${manifest.charts.length} charts in ${(elapsedMs / 1000).toFixed(1)}s ` +
          `(${cacheHits} from cache) -> ${out}`,
      );
      const playable = manifest.charts.filter((c) => c.playable).length;
      console.log(`playable: ${playable}, unplayable: ${manifest.charts.length - playable}`);
      if (manifest.errors.length > 0) {
        console.error(`${manifest.errors.length} chart(s) could not be read:`);
        for (const e of manifest.errors) console.error(`  ${e.source}: ${e.message}`);
      }
      return 0;
    }

    case 'diff':
    case 'pull': {
      const [mineOrTheirs, ...syncRest] = rest;
      const json = rest.includes('--json');

      if (command === 'diff') {
        const [theirsPath] = syncRest.filter((a) => !a.startsWith('--'));
        if (!mineOrTheirs || !theirsPath) {
          console.error('error: diff needs two manifests: chsync diff mine.json theirs.json\n');
          console.error(USAGE);
          return 1;
        }
        const { mine, theirs } = await loadPair(mineOrTheirs, theirsPath);
        const missing = diffManifests(mine, theirs);

        if (json) {
          console.log(JSON.stringify({ missing: missing.length, charts: missing }, null, 2));
        } else if (missing.length === 0) {
          console.log('Nothing to gain — you have all of their charts.');
        } else {
          console.log(`They have ${missing.length} chart(s) you don't:`);
          for (const c of missing) {
            console.log(`  ${c.name ?? '?'} — ${c.artist ?? '?'} (${c.charter ?? '?'})`);
            console.log(`    ${c.chartHash}`);
          }
        }
        const ignored = theirs.charts.length - theirs.charts.filter((c) => c.playable && c.chartHash).length;
        if (ignored > 0) {
          console.log(`(${ignored} unplayable ${ignored === 1 ? 'entry' : 'entries'} in theirs can't be matched, ignored)`);
        }
        return 0;
      }

      // pull
      const theirsPath = mineOrTheirs;
      const minePath = flagValue(rest, '--mine') ?? 'manifest.json';
      const outDir = flagValue(rest, '--out') ?? process.cwd();
      const dryRun = rest.includes('--dry-run');
      if (!theirsPath) {
        console.error('error: pull needs their manifest: chsync pull theirs.json --mine mine.json\n');
        console.error(USAGE);
        return 1;
      }
      const { mine, theirs } = await loadPair(minePath, theirsPath);
      const missing = diffManifests(mine, theirs);

      if (missing.length === 0) {
        console.log('Nothing to pull — you have all of their charts.');
        return 0;
      }

      if (dryRun) {
        console.log(`Would pull ${missing.length} chart(s) into ${outDir}:`);
        for (const c of missing) {
          console.log(`  ${c.name ?? '?'} — ${c.artist ?? '?'} (${c.charter ?? '?'})`);
        }
        return 0;
      }

      console.log(
        `Pulling ${missing.length} chart(s) into ${outDir} (2 at a time); lookups batched...`,
      );
      try {
        const result = await pullMissing(mine, theirs, {
          outDir,
          noVideo: rest.includes('--no-video'),
          onDownloaded: (_e, path) => console.log(`  + ${path}`),
        });

        console.log(
          `Done: ${result.downloaded.length} downloaded, ${result.shared} you already had, ` +
            `${result.notFound.length} not on Encore, ${result.failed.length} failed.`,
        );
        if (result.notFound.length > 0) {
          console.log('Not on Chorus Encore — ask your friend for the file:');
          for (const c of result.notFound) {
            console.log(`  ${c.name ?? '?'} — ${c.artist ?? '?'} (${c.charter ?? '?'}) ${c.chartHash}`);
          }
        }
        if (result.failed.length > 0) {
          console.error('Failed:');
          for (const f of result.failed) {
            console.error(`  ${f.entry.source}: ${f.message}`);
          }
          return 1;
        }
        return 0;
      } catch (err) {
        console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
        return 1;
      }
    }

    case undefined: // double-clicking the binary lands here: be the app, not a help screen
    case 'ui': {
      const port = Number(flagValue(rest, '--port') ?? 7839);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        console.error('error: --port must be a number between 0 and 65535');
        return 1;
      }
      const { startUi } = await import('./web/ui.ts');
      await startUi({ port, openBrowser: !rest.includes('--no-open') });
      return 0; // resolves on SIGINT
    }

    default: {
      if (command !== undefined) console.error(`Unknown command "${command}".`);
      console.error(USAGE);
      return command === undefined ? 0 : 1;
    }
  }
}

async function hashPath(path?: string) {
  if (!path) {
    console.error(USAGE);
    process.exit(1);
  }
  try {
    return hashChart(await loadChart(path));
  } catch (err) {
    // One clean line instead of a stack trace; the types are the interesting part, not the trace.
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

function printHash(r: ReturnType<typeof hashChart>, opts: Options): void {
  if (opts.json) {
    const { folderIssues, ...rest } = r;
    console.log(JSON.stringify({ ...rest, ...(folderIssues ? { folderIssues } : {}) }, null, 2));
    return;
  }

  console.log(`source:     ${r.source} (${r.sourceType})`);
  if (r.name !== undefined) console.log(`name:       ${r.name}`);
  if (r.artist !== undefined) console.log(`artist:     ${r.artist}`);
  if (r.charter !== undefined) console.log(`charter:    ${r.charter}`);
  console.log(`playable:   ${r.playable}`);
  console.log(`chartHash:  ${r.chartHash ?? '(none)'}`);
  console.log(`localMd5:   ${r.localMd5}  (not the enchor.us md5)`);
  for (const t of r.trackHashes) {
    console.log(`trackHash:  ${t.instrument}/${t.difficulty} ${t.hash}`);
  }
  console.log(`files:      ${r.files.join(', ')}`);
  for (const issue of r.folderIssues ?? []) {
    console.log(`issue:      ${issue.folderIssue} — ${issue.description}`);
  }
}

/** Value of `--name value` style flags. */
function flagValue(flags: string[], name: string): string | undefined {
  const i = flags.indexOf(name);
  return i === -1 || i + 1 >= flags.length ? undefined : flags[i + 1];
}

/** Loads a (mine, theirs) manifest pair with clean errors. */
async function loadPair(minePath: string, theirsPath: string) {
  try {
    return { mine: await loadManifest(minePath), theirs: await loadManifest(theirsPath) };
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

