import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import handler from "../dist/index.js";
import {
  adminReleaseHealth,
  adminSearchPerformance,
  clearInsightCache,
  isReleasableFile,
  parseServiceAccountKey,
  RELEASE_REPOSITORY,
  SEARCH_WATCHLIST,
} from "../dist/admin-insights.js";

const SESSION_TOKEN = "A".repeat(43);

function request(path) {
  return new Request(`https://api.riddlearabia.com${path}`, {
    headers: { cookie: `__Host-jakh_session=${SESSION_TOKEN}`, "cf-connecting-ip": "203.0.113.90" },
  });
}

function env({ role = "ADMIN", ...extra } = {}) {
  return {
    IP_HASH_SALT: "ip-hash-salt-longer-than-24-characters",
    PASSWORD_PEPPER: "password-pepper-longer-than-24-characters",
    ALLOWED_ORIGINS: "https://riddlearabia.com",
    STATIC_ORIGIN: "https://riddlearabia.com",
    DB: {
      prepare(sql) {
        return {
          bind() { return this; },
          async first() {
            if (sql.includes("FROM sessions s") && sql.includes("JOIN users u")) {
              return { id: "actor-1", username: "admin", email: null, avatar: "👤", role, is_banned: 0, token_hash: "h", sessionCreatedAt: new Date().toISOString(), adminLastActiveAt: null };
            }
            if (sql.includes("FROM schema_meta")) return { value: "10" };
            if (sql.includes("FROM admin_totp")) return { credential_id: "c" };
            if (sql.includes("FROM admin_mfa_sessions")) return { verified_at: new Date().toISOString() };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { success: true }; },
        };
      },
    },
    ...extra,
  };
}

function mockFetch(t, routes) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, init });
    for (const [pattern, respond] of routes) {
      if (pattern.test(url)) return respond(url, init);
    }
    return new Response("not found", { status: 404 });
  };
  t.after(() => { globalThis.fetch = original; clearInsightCache(); });
  clearInsightCache();
  return calls;
}

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const run = (overrides = {}) => ({ id: 1, name: "Release on merge", status: "completed", conclusion: "success", html_url: "https://github.com/run/1", head_sha: "a".repeat(40), created_at: "2026-12-08T10:00:00Z", updated_at: "2026-12-08T10:20:00Z", ...overrides });

test("release health reports protection, last release, pending approvals and how far the site is behind", async (t) => {
  const main = "b".repeat(40);
  const deployed = "a".repeat(40);
  const calls = mockFetch(t, [
    [/\/branches\/main$/u, () => jsonResponse({ protected: true, commit: { sha: main, commit: { message: "Admin polish\n\nbody", committer: { date: "2026-12-09T09:00:00Z" } } } })],
    [/release-on-merge\.yml\/runs/u, () => jsonResponse({ workflow_runs: [run({ head_sha: main, conclusion: null, status: "waiting" })] })],
    [/actions\/runs\?status=waiting/u, () => jsonResponse({ workflow_runs: [run({ name: "Static site", status: "waiting", conclusion: null, created_at: "2026-12-09T09:05:00Z" })] })],
    [/static-site\.yml\/runs/u, () => jsonResponse({ workflow_runs: [run({ name: "Static site", head_sha: deployed })] })],
    [/api-deploy\.yml\/runs/u, () => jsonResponse({ workflow_runs: [run({ name: "API deploy", head_sha: deployed })] })],
    [/\/compare\//u, () => jsonResponse({ ahead_by: 2, files: [{ filename: "docs/notes.md" }, { filename: "admin.js" }] })],
  ]);
  const body = await (await adminReleaseHealth(request("/api/admin/release-health"), env({ RELEASE_STATUS_TOKEN: "test-token" }))).json();
  assert.equal(body.available, true);
  assert.equal(body.repository, RELEASE_REPOSITORY);
  assert.equal(body.tokenConfigured, true);
  assert.deepEqual(body.main, { commit: main, protected: true, committedAt: "2026-12-09T09:00:00Z", title: "Admin polish" });
  assert.equal(body.lastRelease.status, "waiting");
  assert.equal(body.pendingApprovals.length, 1);
  assert.equal(body.pendingApprovals[0].expiresAt, "2027-01-08T09:05:00.000Z");
  assert.equal(body.deployed.site.commit, deployed);
  assert.deepEqual(body.behind, { commits: 2, releasable: true });
  assert.ok(calls.every((call) => call.url.startsWith("https://api.github.com/repos/jame17291-sys/jakh.net/")));
  assert.equal(new Headers(calls[0].init.headers).get("authorization"), "Bearer test-token");
  assert.doesNotMatch(JSON.stringify(body), /test-token/u);

  const count = calls.length;
  await adminReleaseHealth(request("/api/admin/release-health"), env());
  assert.equal(calls.length, count, "a second request within five minutes is served from cache");
});

test("release health treats an up-to-date site as current and degrades on rate limits", async (t) => {
  const sha = "c".repeat(40);
  const calls = mockFetch(t, [
    [/\/branches\/main$/u, () => jsonResponse({ protected: false, commit: { sha } })],
    [/static-site\.yml\/runs/u, () => jsonResponse({ workflow_runs: [run({ head_sha: sha })] })],
    [/\/runs/u, () => jsonResponse({ workflow_runs: [] })],
  ]);
  const body = await (await adminReleaseHealth(request("/api/admin/release-health"), env())).json();
  assert.equal(body.tokenConfigured, false);
  assert.equal(body.main.protected, false);
  assert.equal(body.main.title, null);
  assert.equal(body.lastRelease, null);
  assert.deepEqual(body.pendingApprovals, []);
  assert.deepEqual(body.behind, { commits: 0, releasable: false });
  assert.equal(calls.some((call) => call.url.includes("/compare/")), false);
  assert.equal(new Headers(calls[0].init.headers).get("authorization"), null);

  clearInsightCache();
  globalThis.fetch = async () => new Response("rate limited", { status: 403 });
  const limited = await (await adminReleaseHealth(request("/api/admin/release-health"), env())).json();
  assert.deepEqual([limited.available, limited.reason], [false, "rate_limited"]);
  globalThis.fetch = async () => { throw new Error("offline"); };
  const cachedFailure = await (await adminReleaseHealth(request("/api/admin/release-health"), env())).json();
  assert.equal(cachedFailure.reason, "rate_limited", "a failure is remembered briefly instead of retried at once");
  clearInsightCache();
  const offline = await (await adminReleaseHealth(request("/api/admin/release-health"), env())).json();
  assert.equal(offline.reason, "unreachable");
  clearInsightCache();
  globalThis.fetch = async () => new Response("boom", { status: 500 });
  assert.equal((await (await adminReleaseHealth(request("/api/admin/release-health"), env())).json()).reason, "unavailable");
});

test("docs-only changes never count as an unreleased change", () => {
  assert.equal(isReleasableFile("docs/ADMIN-WORKSPACE.md"), false);
  assert.equal(isReleasableFile("README.MD"), false);
  assert.equal(isReleasableFile("admin.js"), true);
  assert.equal(isReleasableFile("worker/src/admin.ts"), true);
});

function serviceAccount() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return JSON.stringify({ client_email: "reader@example.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
}

test("search performance explains when no Search Console key is configured", async (t) => {
  const calls = mockFetch(t, []);
  const missing = await (await adminSearchPerformance(request("/api/admin/search-performance"), env())).json();
  assert.deepEqual([missing.configured, missing.reason, missing.property], [false, "not_configured", "sc-domain:riddlearabia.com"]);
  assert.deepEqual(missing.watchlist.paths, SEARCH_WATCHLIST.paths);
  const invalid = await (await adminSearchPerformance(request("/api/admin/search-performance"), env({ SEARCH_CONSOLE_KEY: "{not json" }))).json();
  assert.deepEqual([invalid.configured, invalid.reason], [false, "invalid_key"]);
  assert.equal(calls.length, 0);
  assert.equal(parseServiceAccountKey(JSON.stringify({ client_email: "x", private_key: "no pem" })), null);
  assert.equal(parseServiceAccountKey(JSON.stringify({ client_email: 1 })), null);
});

test("search performance signs a read-only token request and compares the changed pages", async (t) => {
  const key = serviceAccount();
  const queries = [];
  const calls = mockFetch(t, [
    [/oauth2\.googleapis\.com\/token/u, () => jsonResponse({ access_token: "access-1" })],
    [/searchAnalytics\/query/u, (_url, init) => {
      const body = JSON.parse(init.body);
      queries.push(body);
      if (!body.dimensions) return jsonResponse({ rows: [{ clicks: queries.length === 1 ? 40 : 20, impressions: 2000, ctr: 0.02, position: 9.5 }] });
      return jsonResponse({ rows: [{ keys: ["https://riddlearabia.com/ar/alghaz/"], clicks: 12, impressions: 600, ctr: 0.02, position: 7 }] });
    }],
  ]);
  const body = await (await adminSearchPerformance(request("/api/admin/search-performance"), env({ SEARCH_CONSOLE_KEY: key, SEARCH_CONSOLE_PROPERTY: "https://riddlearabia.com/" }))).json();
  assert.equal(body.configured, true);
  assert.equal(body.available, true);
  assert.equal(body.property, "https://riddlearabia.com/");
  assert.equal(body.week.clicks, 40);
  assert.equal(body.previousWeek.clicks, 20);
  assert.equal(body.week.ctr, 0.02);
  const page = body.watchlist.pages.find((row) => row.path === "/ar/alghaz/");
  assert.equal(page.before.clicks, 12);
  assert.equal(body.watchlist.pages.find((row) => row.path === "/ar/alghaz-atfal/").before.impressions, 0);
  const tokenCall = calls.find((call) => call.url.includes("oauth2"));
  const assertion = new URLSearchParams(tokenCall.init.body).get("assertion");
  const claims = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString());
  assert.equal(claims.scope, "https://www.googleapis.com/auth/webmasters.readonly");
  assert.equal(claims.iss, "reader@example.iam.gserviceaccount.com");
  assert.ok(calls.some((call) => call.url.includes(encodeURIComponent("https://riddlearabia.com/"))));
  const pageQuery = queries.find((query) => query.dimensions);
  assert.match("https://riddlearabia.com/ar/alghaz-riyadiyat/", new RegExp(pageQuery.dimensionFilterGroups[0].filters[0].expression, "u"));
  assert.doesNotMatch("https://riddlearabia.com/ar/alghaz-riyadiyat/extra", new RegExp(pageQuery.dimensionFilterGroups[0].filters[0].expression, "u"));
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE KEY|access-1/u);
});

test("search performance reports auth and access failures without exposing the key", async (t) => {
  const key = serviceAccount();
  mockFetch(t, [[/oauth2/u, () => new Response("denied", { status: 400 })]]);
  const denied = await (await adminSearchPerformance(request("/api/admin/search-performance"), env({ SEARCH_CONSOLE_KEY: key }))).json();
  assert.deepEqual([denied.configured, denied.available, denied.reason], [true, false, "auth_failed"]);
  clearInsightCache();
  globalThis.fetch = async (input) => String(input).includes("oauth2") ? jsonResponse({}) : jsonResponse({});
  assert.equal((await (await adminSearchPerformance(request("/api/admin/search-performance"), env({ SEARCH_CONSOLE_KEY: key }))).json()).reason, "auth_failed");
  clearInsightCache();
  globalThis.fetch = async (input) => String(input).includes("oauth2") ? jsonResponse({ access_token: "t" }) : new Response("no", { status: 403 });
  assert.equal((await (await adminSearchPerformance(request("/api/admin/search-performance"), env({ SEARCH_CONSOLE_KEY: key }))).json()).reason, "no_access");
  clearInsightCache();
  globalThis.fetch = async (input) => String(input).includes("oauth2") ? jsonResponse({ access_token: "t" }) : new Response("no", { status: 500 });
  const failed = await (await adminSearchPerformance(request("/api/admin/search-performance"), env({ SEARCH_CONSOLE_KEY: key }))).json();
  assert.equal(failed.reason, "unavailable");
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE KEY/u);
});

test("insight routes require an administrator and are wired into the API", async (t) => {
  mockFetch(t, []);
  await assert.rejects(adminReleaseHealth(request("/api/admin/release-health"), env({ role: "USER" })), (error) => error.status === 403);
  await assert.rejects(adminSearchPerformance(request("/api/admin/search-performance"), env({ role: "USER" })), (error) => error.status === 403);
  const response = await handler.fetch(request("/api/admin/search-performance"), env());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).configured, false);
  const health = await handler.fetch(request("/api/admin/release-health"), env());
  assert.equal(health.status, 200);
});
