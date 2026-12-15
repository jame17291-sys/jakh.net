// Read-only operational insights for the admin Overview: release health from public GitHub
// Actions metadata and search performance from Google Search Console. Both sources are free,
// optional and cached; a missing credential degrades to a "not configured" state instead of failing.
import { requireAdmin } from "./admin.js";
import { json } from "./http.js";
import type { Env } from "./types.js";

export const RELEASE_REPOSITORY = "jame17291-sys/jakh.net";
const GITHUB_API = "https://api.github.com";
const RELEASE_CACHE_MS = 5 * 60 * 1000;
const SEARCH_CACHE_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// GitHub fails a job that waits for environment approval longer than 30 days.
const APPROVAL_TIMEOUT_MS = 30 * DAY_MS;
const DEFAULT_SEARCH_PROPERTY = "sc-domain:riddlearabia.com";
const SITE_ORIGIN = "https://riddlearabia.com";
// Search Console data settles about three days after the fact.
const SEARCH_DATA_LAG_DAYS = 3;

/** Pages whose titles and descriptions were rewritten on 2026-12-08 (CTR baseline 1.2–2.1%). */
export const SEARCH_WATCHLIST = {
  changedOn: "2026-12-08",
  baselineCtr: { low: 0.012, high: 0.021 },
  paths: ["/ar/alghaz/", "/ar/alghaz-saaba/", "/ar/alghaz-atfal/", "/ar/alghaz-riyadiyat/", "/ar/alghaz-arabiya/"],
} as const;

type CacheEntry = { expires: number; value?: unknown; error?: unknown };
// Failures are remembered briefly so a rate-limited or unreachable source is not hammered.
const FAILURE_CACHE_MS = 60 * 1000;
const cache = new Map<string, CacheEntry>();

/** Test hook: forget cached insight responses. */
export function clearInsightCache(): void {
  cache.clear();
}

async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) {
    if ("error" in hit) throw hit.error;
    return hit.value as T;
  }
  try {
    const value = await load();
    cache.set(key, { expires: Date.now() + ttl, value });
    return value;
  } catch (error) {
    cache.set(key, { expires: Date.now() + FAILURE_CACHE_MS, error });
    throw error;
  }
}

class InsightError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}

interface WorkflowRun {
  id: number;
  name?: string;
  status?: string;
  conclusion?: string | null;
  html_url?: string;
  head_sha?: string;
  created_at?: string;
  updated_at?: string;
}

async function github<T>(env: Env, path: string): Promise<T> {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "riddlearabia-admin",
    "x-github-api-version": "2022-11-28",
  };
  if (env.RELEASE_STATUS_TOKEN) headers.authorization = `Bearer ${env.RELEASE_STATUS_TOKEN}`;
  let response: Response;
  try {
    response = await fetch(`${GITHUB_API}${path}`, { headers, redirect: "manual", signal: AbortSignal.timeout(5_000) });
  } catch {
    throw new InsightError("unreachable");
  }
  if (response.status === 403 || response.status === 429) throw new InsightError("rate_limited");
  if (!response.ok) throw new InsightError("unavailable");
  return response.json() as Promise<T>;
}

function runSummary(run: WorkflowRun | undefined) {
  if (!run) return null;
  return {
    name: run.name || null,
    status: run.status || null,
    conclusion: run.conclusion ?? null,
    url: run.html_url || null,
    commit: run.head_sha || null,
    createdAt: run.created_at || null,
    updatedAt: run.updated_at || null,
  };
}

/** Docs-only and Markdown-only changes do not start a release, so they never make the site "behind". */
export function isReleasableFile(filename: string): boolean {
  return !filename.startsWith("docs/") && !filename.toLowerCase().endsWith(".md");
}

async function loadReleaseHealth(env: Env) {
  const repo = `/repos/${RELEASE_REPOSITORY}`;
  const [branch, releases, waiting, siteRuns, apiRuns] = await Promise.all([
    github<{ protected?: boolean; commit?: { sha?: string; commit?: { message?: string; committer?: { date?: string } } } }>(env, `${repo}/branches/main`),
    github<{ workflow_runs?: WorkflowRun[] }>(env, `${repo}/actions/workflows/release-on-merge.yml/runs?branch=main&per_page=1`),
    github<{ workflow_runs?: WorkflowRun[] }>(env, `${repo}/actions/runs?status=waiting&per_page=10`),
    github<{ workflow_runs?: WorkflowRun[] }>(env, `${repo}/actions/workflows/static-site.yml/runs?branch=main&status=success&per_page=1`),
    github<{ workflow_runs?: WorkflowRun[] }>(env, `${repo}/actions/workflows/api-deploy.yml/runs?branch=main&status=success&per_page=1`),
  ]);
  const mainSha = branch.commit?.sha || null;
  const siteSha = siteRuns.workflow_runs?.[0]?.head_sha || null;
  let behind: { commits: number; releasable: boolean } | null = null;
  if (mainSha && siteSha) {
    if (mainSha === siteSha) behind = { commits: 0, releasable: false };
    else {
      const comparison = await github<{ ahead_by?: number; files?: { filename: string }[] }>(env, `${repo}/compare/${siteSha}...${mainSha}`);
      behind = {
        commits: Number(comparison.ahead_by) || 0,
        releasable: (comparison.files || []).some((file) => isReleasableFile(file.filename)),
      };
    }
  }
  return {
    main: {
      commit: mainSha,
      protected: branch.protected === true,
      committedAt: branch.commit?.commit?.committer?.date || null,
      title: (branch.commit?.commit?.message || "").split("\n")[0]?.slice(0, 140) || null,
    },
    lastRelease: runSummary(releases.workflow_runs?.[0]),
    pendingApprovals: (waiting.workflow_runs || []).map((run) => ({
      ...runSummary(run),
      expiresAt: run.created_at ? new Date(Date.parse(run.created_at) + APPROVAL_TIMEOUT_MS).toISOString() : null,
    })),
    deployed: {
      site: runSummary(siteRuns.workflow_runs?.[0]),
      api: runSummary(apiRuns.workflow_runs?.[0]),
    },
    behind,
  };
}

export async function adminReleaseHealth(request: Request, env: Env): Promise<Response> {
  await requireAdmin(request, env, "overview:read");
  const checkedAt = new Date().toISOString();
  try {
    const health = await cached("release-health", RELEASE_CACHE_MS, () => loadReleaseHealth(env));
    return json({ available: true, repository: RELEASE_REPOSITORY, tokenConfigured: Boolean(env.RELEASE_STATUS_TOKEN), checkedAt, ...health });
  } catch (error) {
    const reason = error instanceof InsightError ? error.reason : "unavailable";
    return json({ available: false, reason, repository: RELEASE_REPOSITORY, tokenConfigured: Boolean(env.RELEASE_STATUS_TOKEN), checkedAt });
  }
}

// ---------------------------------------------------------------------------------------------
// Search Console

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

function base64Url(bytes: ArrayBuffer | Uint8Array | string): string {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

export function parseServiceAccountKey(raw: string | undefined): ServiceAccountKey | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ServiceAccountKey>;
    if (typeof parsed.client_email !== "string" || typeof parsed.private_key !== "string") return null;
    if (!parsed.private_key.includes("BEGIN PRIVATE KEY")) return null;
    return { client_email: parsed.client_email, private_key: parsed.private_key };
  } catch {
    return null;
  }
}

async function googleAccessToken(key: ServiceAccountKey): Promise<string> {
  const pem = key.private_key.replace(/-----(BEGIN|END) PRIVATE KEY-----/gu, "").replace(/\s+/gu, "");
  const der = Uint8Array.from(atob(pem), (character) => character.charCodeAt(0));
  const signingKey = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64Url(JSON.stringify({
    iss: key.client_email,
    scope: "https://www.googleapis.com/auth/webmasters.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }))}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signingKey, new TextEncoder().encode(unsigned));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${base64Url(signature)}` }),
    redirect: "manual",
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new InsightError("auth_failed");
  const body = await response.json() as { access_token?: string };
  if (!body.access_token) throw new InsightError("auth_failed");
  return body.access_token;
}

interface SearchRow {
  keys?: string[];
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
}

function day(offsetDays: number, from = Date.now()): string {
  return new Date(from - offsetDays * DAY_MS).toISOString().slice(0, 10);
}

function totals(row: SearchRow | undefined) {
  const clicks = Number(row?.clicks) || 0;
  const impressions = Number(row?.impressions) || 0;
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: row?.position ? Number(row.position) : null };
}

async function loadSearchPerformance(env: Env, key: ServiceAccountKey, property: string) {
  const token = await googleAccessToken(key);
  const query = async (body: Record<string, unknown>): Promise<SearchRow[]> => {
    const response = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
    });
    if (response.status === 403 || response.status === 404) throw new InsightError("no_access");
    if (!response.ok) throw new InsightError("unavailable");
    return ((await response.json()) as { rows?: SearchRow[] }).rows || [];
  };
  const end = day(SEARCH_DATA_LAG_DAYS);
  const start = day(SEARCH_DATA_LAG_DAYS + 6);
  const previousEnd = day(SEARCH_DATA_LAG_DAYS + 7);
  const previousStart = day(SEARCH_DATA_LAG_DAYS + 13);
  const changedAt = Date.parse(`${SEARCH_WATCHLIST.changedOn}T00:00:00Z`);
  const beforeStart = day(28, changedAt);
  const beforeEnd = day(1, changedAt);
  const pageFilter = {
    dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "includingRegex", expression: `^${SITE_ORIGIN.replace(/\./gu, "\\.")}(${SEARCH_WATCHLIST.paths.map((path) => path.replace(/[.]/gu, "\\.")).join("|")})$` }] }],
  };
  const afterAvailable = end >= SEARCH_WATCHLIST.changedOn;
  const [current, previous, before, after] = await Promise.all([
    query({ startDate: start, endDate: end }),
    query({ startDate: previousStart, endDate: previousEnd }),
    query({ startDate: beforeStart, endDate: beforeEnd, dimensions: ["page"], rowLimit: 25, ...pageFilter }),
    afterAvailable ? query({ startDate: SEARCH_WATCHLIST.changedOn, endDate: end, dimensions: ["page"], rowLimit: 25, ...pageFilter }) : Promise.resolve([]),
  ]);
  const byPage = (rows: SearchRow[]) => new Map(rows.map((row) => [new URL(row.keys?.[0] || SITE_ORIGIN).pathname, totals(row)]));
  const beforePages = byPage(before);
  const afterPages = byPage(after);
  return {
    week: { start, end, ...totals(current[0]) },
    previousWeek: { start: previousStart, end: previousEnd, ...totals(previous[0]) },
    watchlist: {
      changedOn: SEARCH_WATCHLIST.changedOn,
      baselineCtr: SEARCH_WATCHLIST.baselineCtr,
      before: { start: beforeStart, end: beforeEnd },
      after: afterAvailable ? { start: SEARCH_WATCHLIST.changedOn, end } : null,
      pages: SEARCH_WATCHLIST.paths.map((path) => ({
        path,
        before: beforePages.get(path) || totals(undefined),
        after: afterAvailable ? afterPages.get(path) || totals(undefined) : null,
      })),
    },
  };
}

export async function adminSearchPerformance(request: Request, env: Env): Promise<Response> {
  await requireAdmin(request, env, "overview:read");
  const property = env.SEARCH_CONSOLE_PROPERTY || DEFAULT_SEARCH_PROPERTY;
  const key = parseServiceAccountKey(env.SEARCH_CONSOLE_KEY);
  if (!key) {
    return json({ configured: false, reason: env.SEARCH_CONSOLE_KEY ? "invalid_key" : "not_configured", property, watchlist: SEARCH_WATCHLIST });
  }
  try {
    const performance = await cached(`search:${property}`, SEARCH_CACHE_MS, () => loadSearchPerformance(env, key, property));
    return json({ configured: true, available: true, property, ...performance });
  } catch (error) {
    const reason = error instanceof InsightError ? error.reason : "unavailable";
    return json({ configured: true, available: false, reason, property, watchlist: SEARCH_WATCHLIST });
  }
}
