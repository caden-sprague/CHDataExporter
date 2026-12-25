/* chsync ui — vanilla JS, no build step */

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function setStatus(el, text, cls = "") {
  el.textContent = text;
  el.className = `status ${cls}`;
}

async function api(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

function pollJob(id, onEvent) {
  return new Promise((resolve, reject) => {
    const timer = setInterval(async () => {
      try {
        const job = await fetch(`/api/job?id=${id}`).then((r) => r.json());
        onEvent?.(job);
        if (job.status === "done") { clearInterval(timer); resolve(job); }
        if (job.status === "error") { clearInterval(timer); reject(new Error(job.error ?? "job failed")); }
      } catch (err) {
        clearInterval(timer);
        reject(err);
      }
    }, 500);
  });
}

function renderTable(table, columns, rows) {
  table.innerHTML =
    "<tr>" + columns.map(([label]) => `<th>${esc(label)}</th>`).join("") + "</tr>" +
    rows
      .map((r) => "<tr>" + columns.map(([, render]) => `<td>${render(r)}</td>`).join("") + "</tr>")
      .join("");
}

const hashCell = (h) => `<span class="hash">${esc(h ?? "—")}</span>`;
const playBadge = (playable) =>
  playable ? '<span class="badge ok">ok</span>' : '<span class="badge warn">unplayable</span>';

// ---------------------------------------------------------------- scan

$("scan-btn").onclick = async () => {
  const btn = $("scan-btn");
  btn.disabled = true;
  setStatus($("scan-status"), "Starting…");
  try {
    const { jobId } = await api("/api/scan", {
      dir: $("scan-dir").value.trim(),
      out: $("scan-out").value.trim() || undefined,
    });
    const job = await pollJob(jobId, (j) => {
      const p = [...j.events].reverse().find((e) => e.kind === "progress");
      if (p) setStatus($("scan-status"), `Scanning… ${p.done}/${p.total}`);
    });
    const r = job.result;
    setStatus(
      $("scan-status"),
      `Found ${r.chartCount} charts in ${(r.elapsedMs / 1000).toFixed(1)}s ` +
        `(${r.cacheHits} cached) → ${r.manifestPath}. Share this file!`,
      "ok",
    );
    renderTable($("scan-table"), [
      ["", (c) => playBadge(c.playable)],
      ["Song", (c) => esc(c.name ?? "?")],
      ["Artist", (c) => esc(c.artist ?? "?")],
      ["Charter", (c) => esc(c.charter ?? "?")],
      ["chartHash", (c) => hashCell(c.chartHash)],
      ["Path", (c) => esc(c.source)],
    ], r.charts);
  } catch (err) {
    setStatus($("scan-status"), `error: ${err.message}`, "err");
  } finally {
    btn.disabled = false;
  }
};

// ---------------------------------------------------------------- diff

let missingCount = 0;

$("diff-btn").onclick = async () => {
  const btn = $("diff-btn");
  btn.disabled = true;
  setStatus($("diff-status"), "Comparing…");
  try {
    const r = await api("/api/diff", {
      mine: $("mine-path").value.trim(),
      theirs: $("theirs-path").value.trim(),
    });
    missingCount = r.missingCount;
    setStatus(
      $("diff-status"),
      r.missingCount === 0
        ? "Nothing to gain — you have all of their charts."
        : `They have ${r.missingCount} chart(s) you don't.` +
            (r.ignored ? ` (${r.ignored} unplayable entries ignored)` : ""),
      r.missingCount === 0 ? "ok" : "",
    );
    renderTable($("diff-table"), [
      ["Song", (c) => esc(c.name ?? "?")],
      ["Artist", (c) => esc(c.artist ?? "?")],
      ["Charter", (c) => esc(c.charter ?? "?")],
      ["chartHash", (c) => hashCell(c.chartHash)],
    ], r.missing);
  } catch (err) {
    setStatus($("diff-status"), `error: ${err.message}`, "err");
  } finally {
    btn.disabled = false;
  }
};

// ---------------------------------------------------------------- pull

async function pull(dryRun) {
  const btn = dryRun ? $("dry-btn") : $("pull-btn");
  btn.disabled = true;
  const log = $("pull-log");
    log.hidden = false;
  log.textContent = "";
  setStatus($("pull-status"), dryRun ? "Checking…" : "Resolving and downloading…");
  $("pull-table").innerHTML = "";

  try {
    const { jobId } = await api("/api/pull", {
      theirs: $("theirs-path").value.trim(),
      mine: $("mine-path").value.trim(),
      out: $("pull-out").value.trim() || undefined,
      dryRun,
      noVideo: $("no-video").checked,
    });
    const seenCount = { n: 0 }; // events append-only: process each exactly once
    const job = await pollJob(jobId, (j) => {
      for (; seenCount.n < j.events.length; seenCount.n++) {
        const e = j.events[seenCount.n];
        if (e.kind === "downloaded") log.textContent += `+ ${e.path}\n`;
        if (e.kind === "progress") setStatus($("pull-status"), `Pulling… ${e.done}/${e.total}`);
      }
    });

    const r = job.result;
    if (r.dryRun) {
      setStatus($("pull-status"), `Would pull ${r.wouldPull.length} chart(s). No files written.`, "ok");
      renderTable($("pull-table"), [
        ["Song", (c) => esc(c.name ?? "?")],
        ["Artist", (c) => esc(c.artist ?? "?")],
        ["Charter", (c) => esc(c.charter ?? "?")],
      ], r.wouldPull);
      return;
    }

    const lines = [
      `Done: ${r.downloadedCount} downloaded, ${r.shared} you already had, ` +
        `${r.notFound.length} not on Encore, ${r.failed.length} failed.`,
    ];
    for (const f of r.failed) lines.push(`FAILED ${f.entry.source}: ${f.message}`);
    log.textContent += lines.join("\n") + "\n";
    setStatus($("pull-status"), lines[0], r.failed.length ? "err" : "ok");

    const rows = [
      ...r.notFound.map((c) => ({ state: "not on encore", ...c })),
      ...r.failed.map((f) => ({ state: `failed: ${f.message}`, ...f.entry })),
    ];
    if (rows.length) {
      renderTable($("pull-table"), [
        ["", (c) => `<span class="badge warn">${esc(c.state)}</span>`],
        ["Song", (c) => esc(c.name ?? "?")],
        ["Artist", (c) => esc(c.artist ?? "?")],
        ["Charter", (c) => esc(c.charter ?? "?")],
        ["chartHash", (c) => hashCell(c.chartHash)],
      ], rows);
    }
  } catch (err) {
    setStatus($("pull-status"), `error: ${err.message}`, "err");
  } finally {
    btn.disabled = false;
  }
}

$("pull-btn").onclick = () => pull(false);
$("dry-btn").onclick = () => pull(true);

// ---------------------------------------------------------------- native pickers

// The server pops the OS's real folder/file dialog (same machine as this page, since the
// server is localhost) and returns the absolute path; the button is disabled meanwhile.
document.querySelectorAll("button.browse").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (btn.dataset.busy) return;
    btn.dataset.busy = "1";
    const label = btn.textContent;
    btn.textContent = "…";
    try {
      const r = await api("/api/pick", { kind: btn.dataset.kind, title: btn.dataset.title });
      if (r.path) $(btn.dataset.target).value = r.path;
    } catch (err) {
      alert(`Picker failed: ${err.message}`);
    } finally {
      delete btn.dataset.busy;
      btn.textContent = label;
    }
  });
});

// ---------------------------------------------------------------- boot

$("conn").textContent = `chsync UI · served from localhost`;
$("scan-dir").focus();
