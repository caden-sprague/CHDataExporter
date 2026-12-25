# CHDataExporter

A personal project that points at a songs directory, catalogs every unique song, and
links to each chart's page on enchor.us. The active component is **chsync**, a CLI for
hashing local charts and syncing libraries with friends via
[enchor.us](https://enchor.us) (Chorus Encore).

## Setup

```sh
npm install
```

All commands run through npm (the `--` passes your flags to the CLI):

```sh
npm run chsync -- <command> [arguments] [flags]
```

Angle brackets `<like this>` are placeholders — replace them with your value, without the
brackets. Square brackets `[--like this]` are optional flags; omit them to get the default.

## Commands

### `ui` — local web app (no terminal after launch)

```sh
npm run chsync -- ui [--port 7839] [--no-open]
```

Starts a tiny web server on `127.0.0.1` and opens your browser. Every path field has a
**Browse…** button that opens the real native dialog (Finder / Explorer / zenity) — the
server runs on your machine, so it can. Everything the CLI does, point-and-click, in
three steps: **scan your library → compare with a friend's manifest → pull the
difference**. The server only ever listens on localhost; paths you type are resolved
like the CLI's (relative to where you started it). `Ctrl-C` stops it.

### `hash` — identify one chart

```sh
npm run chsync -- hash <path> [--json]
```

`<path>` — the song to hash. One of:

- a `.sng` file
- a `.zip`
- an extracted chart folder: a directory *directly* containing `notes.chart`, `notes.mid`, or `song.ini` (a library root like `songs/` is not a single chart — use `scan`)

| Flag | Meaning |
|---|---|
| `--json` | Print one JSON object with every field — `source`, `sourceType`, `name`, `artist`, `charter`, `playable`, `chartHash`, `trackHashes`, `localMd5`, `files` — instead of the aligned text table. |

Prints the chart's identity:

- `chartHash` — BLAKE3 of the chart + ini modifiers. **The match key**: it is what Clone
  Hero and enchor.us key scores by, and it survives audio re-encodes.
- `localMd5` — md5 of the unpacked chart files. Note this is **not** the md5 shown on
  enchor.us; that one comes from the charter's original upload and cannot be recomputed
  from a downloaded copy.
- `trackHashes` — per instrument/difficulty note hashes. Only meaningful for local
  same-version comparisons; the API does not match on these.
- `playable` / `folderIssues` — `false` plus a list of problems when the chart can't be parsed as playable.

### `lookup` — find a local chart on enchor.us

```sh
npm run chsync -- lookup <path> [--json]
```

Takes exactly the same `<path>` as `hash` (the hash table is printed first).

| Flag | Meaning |
|---|---|
| `--json` | After the hash table, print the raw API response JSON (`found`, `data: [...]`) instead of the formatted match list. |

Then
searches the enchor.us API by `chartHash` and prints each match's name, md5, and page/download URLs.
Exits 1 if the chart isn't playable. Prints `not on Chorus Encore` when there are no matches.

### `download` — fetch one chart

```sh
npm run chsync -- download (--chart-hash <hash> | --md5 <md5>) [--out <dir>] [--no-video] [--open]
```

Give exactly one of:

| Flag | Meaning |
|---|---|
| `--chart-hash <hash>` | The 44-char base64 chart hash, e.g. from `hash`/`lookup`/a manifest. If several uploads share it, the newest is taken. |
| `--md5 <md5>` | The 32-char md5 from a chart's enchor.us page. Exact match. |

| Option | Default | Meaning |
|---|---|---|
| `--out <dir>` | current directory | Directory to save into (created if missing). |
| `--no-video` | off | Save the lighter `_novideo` copy. Only possible when the chart has a video background; otherwise the full `.sng` is saved. With video is the default. |
| `--open` | off | Don't download — just open the chart's page on enchor.us in your browser. |

The file is saved as `<artist> - <name> (<charter>).sng`, appending ` (2)`, ` (3)`, … on
collision. It streams to `<name>.sng.part` and is only renamed after the downloaded file's
`chartHash` is verified against the API's — a half-finished or wrong file never looks like a song.

### `scan` — hash a whole library

```sh
npm run chsync -- scan <dir> [--out <file>]
```

`<dir>` — the library root to walk. A manifest is written listing every chart found:

| Option | Default | Meaning |
|---|---|---|
| `--out <file>` | `manifest.json` | Where to write the manifest. The cache is written next to it as `.chsync-cache.json`. |

- Recursive: every `.sng`/`.zip` anywhere below `<dir>` is a chart, as is any directory
  directly containing `notes.chart`/`notes.mid`/`song.ini`. A chart folder is a leaf —
  subfolders inside one aren't scanned as more charts.
- The manifest entry per chart: `source` (relative path), `type`, `name`/`artist`/`charter`,
  `playable`, `chartHash`, `localMd5`. Unplayable charts are listed with `playable: false`
  instead of failing the scan; unreadable ones land in `errors`.
- Cached by `(path, size, mtime)`: rescans only re-hash files that changed. Delete the
  `.chsync-cache.json` to force a full rescan.

### `diff` — compare two manifests

```sh
npm run chsync -- diff <mine.json> <theirs.json> [--json]
```

Two positional manifest paths, in this order: first **yours**, then **theirs**.

| Flag | Meaning |
|---|---|
| `--json` | Print `{ missing, charts: [...] }` JSON instead of the human-readable list. |

Lists charts present in theirs but missing from yours, matched strictly by `chartHash`
(duplicate folders with the same hash collapse to one entry; unplayable entries can't
match and are ignored, with a note). Exit code is 0 either way — read the output.

### `pull` — download the difference

```sh
npm run chsync -- pull <theirs.json> [--mine <manifest>] [--out <dir>] [--dry-run] [--no-video]
```

`<theirs.json>` — the friend's manifest, positionally first.

| Flag | Default | Meaning |
|---|---|---|
| `--mine <file>` | `manifest.json` in the current dir | Your manifest, as written by `scan`. |
| `--out <dir>` | current directory | Download destination (created if missing). |
| `--dry-run` | off | Only list what would be pulled; download nothing. |
| `--no-video` | full video | Prefer the `_novideo` copy where it exists (see `download`). |

Everything missing is resolved with batched API lookups (50 hashes per request) and
downloaded two at a time through the same verified downloader as `download`. Where a hash
matches several uploads, your friend's charter wins, then the newest upload. The closing
summary separates:

- **downloaded** — saved and hash-verified
- **already had** — charts both manifests share
- **not on Encore** — private/obscure charts: ask your friend for the file directly
- **failed** — network/verification errors, listed with reasons

## No-terminal: standalone binaries

`npm run build` (or a `v*` git tag → GitHub Actions) produces self-contained executables
in `dist/` — Node included, nothing to install:

    chsync-macos-arm64   chsync-macos-x64
    chsync-linux-arm64   chsync-linux-x64
    chsync-windows-x64.exe

Run one with the same arguments as the CLI (`./chsync-macos-x64 ui`); the web UI is
**embedded in the binary** — no arguments at all launches the UI, so on Windows you can
just double-click the `.exe`. Prefer the `.zip` downloads on the release page: they
preserve the executable bit that browsers strip from bare downloads. Official builds are
attached to [GitHub Releases](https://github.com/caden-sprague/CHDataExporter/releases)
on every `v*` tag.

## Development

```sh
npm test          # vitest; network tests skip themselves when offline
npm run typecheck
```

See `PLAN.md` for the design notes and the original phased plan.
