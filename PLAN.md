# Clone Hero Library Sync — Implementation Plan

Audience: implementation agents. Read **all** of section 1 before writing code. It explains why the earlier attempt failed.

---

## 1. Findings (already verified, don't re-investigate)

### 1.1 Why the earlier MD5 didn't match

The earlier attempt ran `md5(file bytes)` on the `.sng`, which gave `f57f1f35…`. That isn't how Chorus Encore computes its MD5.

Chorus Encore scans charts with the open-source library **`scan-chart`** (by Geomitron, the author of Chorus Encore and Bridge). Its `md5` works like this (from `scan-chart/src/index.ts`):

```ts
const hash = md5.create()
for (const file of _.orderBy(files, f => f.fileName)) {   // sorted by file name
  hash.update(file.fileName)   // the file NAME (UTF-8)
  hash.update(file.data)       // then the file BYTES
}
```

So the MD5 covers the **unpacked chart files**, not the `.zip` or `.sng` container.

### 1.2 Don't use the website MD5 as the match key

Using the correct algorithm on both test files gives:

| Input | md5 (scan-chart algorithm) |
|---|---|
| Extracted zip folder | `1284834dcff61b15f68e22a6067a4087` |
| `.sng` unpacked (with `generateSongIni: true`) | `1284834dcff61b15f68e22a6067a4087` |
| Website | `d72ab4a92a355606e8993d2079fe678a` |

The zip and the .sng agree with each other, but neither matches the website. **Confirmed cause:** the website's MD5 was computed on the **charter's original upload**. The API record has `driveFileName: "INFINITE - Paradise.rar"`, a .rar on the charter's Google Drive. The files you download are a repackaged copy (the audio is now `song.opus`). The MD5 is still useful as a **download ID** (`https://files.enchor.us/{md5}.sng`), but **it can't be recomputed from a downloaded song**.

### 1.3 Use `chartHash` and `trackHash` as match keys

Both are reproducible, and both test files give identical values:

```
chartHash:              TPe7CNKUhtla5wCXm-iM_3PfT4GxDeLWyQCU6YQ1pes=
trackHash guitar/expert AZ5D6a8PoubN8eXLI9OrSQopXeqtmFG1Jv6wBi63024=
trackHash guitar/hard   KXh4STD4QuOU0CkVGHaOumyiUpjjM7yuT4eUIoSHuVk=
trackHash guitar/medium zFwq8f_RVxu7iPWJIdCg7RXlgs9XwdDciCFRNshdcyI=
trackHash guitar/easy   IsmJCzFKTocdcrCOnVL-GLJhKwBXRFBLjHCgY86z6xo=
```

- **chartHash** = BLAKE3(`notes.chart`/`notes.mid` bytes + any non-default ini modifiers that affect parsing), base64url, 44 characters. This is the value Clone Hero uses to key scores. It **ignores audio and album art**, so it stays the same when audio is re-encoded.
- **trackHash** = BLAKE3 of one instrument+difficulty's parsed notes.

**Verified against the live API (2026-12-23):** `POST /v1/search/advanced {"chartHash":"TPe7CNKU…"}` returned `found: 1`, the right chart, and `md5: d72ab4a9…`.

**Don't use trackHash for API lookups.** The API's *stored* track hashes for this chart (expert: `8QT0vP9BiDPIzGff4pJLvVJWEqDOkCLP_Cxfww5TExo=`) differ from what `scan-chart@8.0.3` computes (`AZ5D6a8P…`). The track hashing algorithm was rewritten in a major scan-chart release, and this chart was last scanned in 2022. The CLI still outputs local track hashes (they're useful for comparing two local libraries scanned with the same version), but **every API lookup uses `chartHash`**.

`reference/probe.mjs` is a working script that produced every local value above.

### 1.4 API facts (from the Bridge source, `Geomitron/Bridge`)

- Base: `https://api.enchor.us`
- `POST /v1/search/advanced`, JSON body. Hash fields take comma-separated lists:
  - `hash`: md5 (32 hex characters)
  - `chartHash`: 44-character base64url BLAKE3 (**verified working**)
  - `trackHash`: base64url BLAKE3 (don't use it, see 1.3)
  - Others: `name`/`artist`/`album`/`genre`/`year`/`charter` as `{ value, exact, exclude }`, plus `page`, `per_page` (≤250)
- The response is `{ found, out_of, page, data: ChartData[] }`. Each `ChartData` has `md5`, `chartHash`, `name`, `artist`, `charter`, `hasVideoBackground`, `versionGroupId`, `modifiedTime`, `notesData.trackHashes`, `driveFileName`, and more.
- File addresses (from the official API docs), all built from fields in the search result:
  - Chart: `https://files.enchor.us/<md5>.sng`
  - Same chart without video: `https://files.enchor.us/<md5>_novideo.sng`. **This exists only when `hasVideoBackground` is `true`.**
  - Album art: `https://files.enchor.us/<albumArtMd5>.jpg`
  - Chart page on the website: `https://www.enchor.us/chart/<md5>`
- **Don't use** `https://www.enchor.us/download?md5=…&encoderVersion=…&isSng=…`. That's the website's own button route: it's undocumented and can change without notice. Bridge uses the `files.enchor.us` address too.
- Retries: on 503 or a network error, back off using the `X-Search-Backoff-Ms` or `Retry-After` headers. Fail immediately on 4xx, 500, or 504.

---

## 2. Hard rules for implementers

1. **Language: TypeScript on Node ≥ 22.** Use `scan-chart` and `parse-sng` directly. **Do not reimplement the hashes** and don't port them to Python. The track hasher builds a custom binary track format, so a port will silently drift.
2. Pin the versions: `scan-chart@8.0.3`, `parse-sng@4.0.4`. Other versions may hash differently.
3. Never hash the `.zip` or `.sng` file itself. Always unpack it to `{ fileName, data }[]` first, then call `scanChartFolder(files)`.
4. When reading a `.sng`, pass `{ generateSongIni: true }` to `SngStream`. Without it, `song.ini` is missing, and metadata and md5 come out wrong (the charter showed as `aznkirby` instead of `azn`).
5. Pass `fileName` as the **bare name** (`notes.chart`), with no folder path.
6. Only pass files at the top level of the chart folder. Ignore subdirectories.

---

## 3. MVP scope

A CLI that takes **one** song and prints its hashes.

```
chsync hash <path> [--json]
  <path> is one of:  song.sng | song.zip | an extracted chart folder
```

Output (with `--json`):

```json
{
  "source": "INFINITE - Paradise (azn)_1.sng",
  "sourceType": "sng",
  "name": "Paradise", "artist": "INFINITE", "charter": "azn",
  "playable": true,
  "chartHash": "TPe7CNKUhtla5wCXm-iM_3PfT4GxDeLWyQCU6YQ1pes=",
  "trackHashes": [ { "instrument": "guitar", "difficulty": "expert", "hash": "AZ5D…" } ],
  "localMd5": "1284834dcff61b15f68e22a6067a4087",
  "files": ["album.jpg", "notes.chart", "song.ini", "song.opus"]
}
```

Name it `localMd5`, not `md5`, so nobody mistakes it for the website value.

---

## 4. Tasks (do them in order; each has acceptance criteria)

### Task 1: Project setup
- `npm init`, TypeScript, `tsx` for running, `vitest` for tests.
- Dependencies: `scan-chart@8.0.3`, `parse-sng@4.0.4`, `fflate` (zip reading, pure JS).
- Layout:
  ```
  src/loaders/sng.ts      src/loaders/zip.ts      src/loaders/folder.ts
  src/loaders/index.ts    (detects type → returns ChartFiles)
  src/hash.ts             (ChartFiles → HashResult)
  src/cli.ts
  test/fixtures/          (the two provided files)
  ```
- Shared type: `type ChartFiles = { fileName: string; data: Uint8Array }[]`
- **Done when:** `npx tsx src/cli.ts --help` runs.

### Task 2: Loaders
- **folder.ts:** read the regular files directly inside the folder (non-recursive) into `ChartFiles`.
- **sng.ts:** wrap the file in a web `ReadableStream` and run `SngStream(stream, { generateSongIni: true })`. Collect each `file` event. After draining each file's stream, call `nextFile()`, and resolve when `nextFile` is `null`. Reject on the `error` event. See `reference/probe.mjs` → `readSng`.
- **zip.ts:** unzip into memory with `fflate.unzipSync`.
  - Drop directory entries and junk (`__MACOSX/`, `.DS_Store`, `Thumbs.db`).
  - **The chart folder** is the directory containing `notes.chart`, `notes.mid`, or `song.ini`. The test zip nests everything under `INFINITE - Paradise (azn)/`.
  - Keep only files directly in that directory, stripped to bare names.
  - If more than one chart folder is found, error with "zip contains N charts" (multi-chart zips come after the MVP).
- **index.ts:** detect the input type by stat (directory) and extension (`.sng`, `.zip`, case-insensitive).
- **Done when:** for both fixtures, the loader returns the four files `album.jpg`, `notes.chart`, `song.ini`, `song.opus` with sizes 73835, 52589, 330, 2132640.

### Task 3: Hashing
- `hash.ts` calls `scanChartFolder(files)` and maps the result to the output shape in section 3.
- If `notesData` is null, set `playable: false` and include `folderIssues` in the output instead of throwing.
- **Done when:** both fixtures produce exactly the golden values in section 1.3, and `localMd5 = 1284834dcff61b15f68e22a6067a4087`.

### Task 4: CLI and tests
- `chsync hash <path> [--json]`. The default output is a readable table.
- Vitest cases:
  1. `.sng` → golden values
  2. `.zip` → golden values
  3. Extracted folder (unzip the fixture in test setup) → golden values
  4. All three give **identical** `chartHash` and `trackHashes`
  5. A folder with no chart file → `playable: false`, no crash
- **Done when:** `npm test` passes.

### Task 5: `chsync lookup <path>`
- Hash the song (Tasks 2–3), then `POST /v1/search/advanced` with `{ "chartHash": <hash> }`.
- Print `found`, plus each result's `name`, `artist`, `charter`, `md5`, and download URL.
- Use the retry rules from 1.4. If `found: 0`, print "not on Chorus Encore" and exit 0.
- **Done when:** running it on either fixture prints the INFINITE "Paradise" chart by azn with `md5 d72ab4a92a355606e8993d2079fe678a`. Mark this test as network-only so `npm test` still passes offline.

---

## 5. After the MVP (for planning only; don't build yet)

**Phase 2, download one chart.** `chsync download`
```
chsync download --chart-hash <hash> [--out <dir>] [--video] [--open]
chsync download --md5 <md5>         [--out <dir>] [--video] [--open]
```
1. **Find the chart.** With `--chart-hash`, use the Task 5 lookup. If `found: 0`, stop with "not on Chorus Encore". If there are several results, follow the tie-break rule in Phase 4. With `--md5`, use `{ "hash": <md5> }` so you still get `name`, `artist`, `charter` and `hasVideoBackground`.
2. **`--open`:** open `https://www.enchor.us/chart/<md5>` in the default browser (`open` npm package) and stop. This is the "let me look at it first" mode.
3. **Pick the URL.** If `hasVideoBackground` is true and `--video` isn't set, use `<md5>_novideo.sng`. Otherwise use `<md5>.sng`. Never ask for `_novideo` when `hasVideoBackground` is false, because that file doesn't exist.
4. **Name the file** `<artist> - <name> (<charter>).sng`, cleaned with `sanitize-filename`. If that name is taken, add ` (2)`, ` (3)`, and so on.
5. **Download safely.** Stream to `<name>.sng.part`, then rename it when finished, so a half-finished file never looks like a song. Send a plain `User-Agent: chsync/<version>`. Don't copy the browser headers from a captured curl command.
6. **Check the download.** Hash the downloaded `.sng` with the MVP code. If its `chartHash` doesn't match the one the API returned, delete the file and report an error.
7. **Retries:** 3 attempts with backoff on network errors and 5xx. Don't retry a 404; report "file missing on Chorus Encore".
- **Done when:** `chsync download --chart-hash TPe7CNKUhtla5wCXm-iM_3PfT4GxDeLWyQCU6YQ1pes= --out /tmp/x` writes `INFINITE - Paradise (azn).sng`, and the check in step 6 passes. Network-only test.

**Phase 3, library scan.** `chsync scan <dir> → manifest.json`
- Walk the directory recursively. Every `.sng` and `.zip` is one chart. Every directory that directly contains `notes.chart`, `notes.mid`, or `song.ini` is one chart folder.
- Cache by `(path, size, mtime)` so rescans are fast. Bridge's `computeFolderHash` does the same thing.
- Process charts in parallel with a bounded pool. Some songs have large video files.

**Phase 4, sync.**
- Exchange manifests (a JSON list of `chartHash`, name, artist, and charter).
- `chsync diff mine.json theirs.json`: list the charts they have that I don't, keyed on `chartHash`.
- `chsync pull theirs.json`: look up the missing chartHashes through the API (in batches, since the field takes a comma-separated list) to get `md5`, then download each one with the Phase 2 download code into a library folder.
  - Download at most 2–3 files at a time, and print a summary at the end (downloaded / already had / not on Encore / failed).
  - `--dry-run` lists what would be downloaded without fetching anything.
- Charts not found on Encore (private or customized ones) are listed as "ask your friend for the file". There is no file hosting in this phase.
- Several API results can share one `chartHash`, for example re-uploads with different audio. Prefer the result whose `charter` matches the manifest, then the newest `modifiedTime`.

---

## 6. Pitfalls checklist

- [ ] Hashing the container file instead of its contents
- [ ] Forgetting `generateSongIni: true` for `.sng`
- [ ] Passing paths like `Folder/notes.chart` instead of `notes.chart`
- [ ] Treating `localMd5` as the website md5
- [ ] Recursing into subfolders of a chart folder
- [ ] Unpinned dependency versions
- [ ] Looking up charts on the API by trackHash (stored values come from an older algorithm, so use chartHash)
