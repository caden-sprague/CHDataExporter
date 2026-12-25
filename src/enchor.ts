/** Minimal client for the enchor.us API (behavior per the Bridge source). */

const API_BASE = 'https://api.enchor.us';

export type EnchorChart = {
  md5: string;
  chartHash: string;
  name: string;
  artist: string;
  charter: string;
  hasVideoBackground: boolean;
  modifiedTime: string;
  versionGroupId: string;
};

export type EnchorSearchResponse = {
  found: number;
  out_of: number;
  page: number;
  data: EnchorChart[];
};

export type AdvancedSearch = {
  hash?: string;
  chartHash?: string;
  trackHash?: string;
  /** Results per page (API max 250). */
  perPage?: number;
};

/** Comma-separated hash lists are accepted by the API; join arrays. */
function joinHashes(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v.join(',') : v;
}

/**
 * POST /v1/search/advanced.
 * Retries on 503 / network errors, backing off per `X-Search-Backoff-Ms` / `Retry-After`.
 * Fails immediately on other statuses (4xx, 500, 504).
 */
export async function searchAdvanced(query: AdvancedSearch, attempts = 3): Promise<EnchorSearchResponse> {
  const body = JSON.stringify({
    ...(query.hash !== undefined ? { hash: joinHashes(query.hash) } : {}),
    ...(query.chartHash !== undefined ? { chartHash: joinHashes(query.chartHash) } : {}),
    ...(query.trackHash !== undefined ? { trackHash: joinHashes(query.trackHash) } : {}),
    ...(query.perPage !== undefined ? { per_page: query.perPage } : {}),
  });

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(`${API_BASE}/v1/search/advanced`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        // A dropped connection must become a retryable error, not a silent hang.
        signal: AbortSignal.timeout(45_000),
      });
      if (res.ok) return (await res.json()) as EnchorSearchResponse;

      if (res.status === 503 && attempt < attempts) {
        await sleep(backoffMs(res));
        continue;
      }
      // 4xx, 500, 504: fail immediately with the status and body for context.
      throw new Error(`enchor API ${res.status}: ${truncate(await res.text())}`);
    } catch (err) {
      // Network errors: retry with a default backoff; everything else propagates.
      if (err instanceof Error && err.message.startsWith('enchor API')) throw err;
      lastError = err;
      if (attempt < attempts) await sleep(1000);
    }
  }
  throw new Error(`enchor API unreachable after ${attempts} attempts`, { cause: lastError });
}

function backoffMs(res: Response): number {
  const header = res.headers.get('X-Search-Backoff-Ms') ?? res.headers.get('Retry-After');
  const parsed = header === null ? Number.NaN : Number(header);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 1000;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncate(s: string): string {
  return s.length > 300 ? `${s.slice(0, 300)}…` : s;
}

export function chartPageUrl(md5: string): string {
  return `https://www.enchor.us/chart/${md5}`;
}

/** `withVideo=true` → `<md5>.sng`; otherwise the no-video copy (only exists if hasVideoBackground). */
export function sngUrl(md5: string, withVideo: boolean): string {
  return withVideo ? `https://files.enchor.us/${md5}.sng` : `https://files.enchor.us/${md5}_novideo.sng`;
}
