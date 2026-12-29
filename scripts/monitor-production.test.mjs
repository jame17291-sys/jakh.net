import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import {
  API_RELEASE_CONTRACT,
  buildMonitorReport,
  HTML_ROUTES,
  htmlHasBilingualMarker,
  INDEXABLE_SITEMAP_PATHS,
  PARTY_GAME_HTML_ROUTES,
  PRE_KIDS_SITEMAP_PATHS,
  PRE_NAVIGATION_HTML_ROUTES,
  PRE_NAVIGATION_SITEMAP_PATHS,
  PRE_PUZZLE_SITEMAP_PATHS,
  PRE_PARTY_SITEMAP_PATHS,
  PRE_FRIENDSHIP_ARCADE_SITEMAP_PATHS,
  PRE_COLLECTION_EXPANSION_SITEMAP_PATHS,
  includesPredecessorMarker,
  COLLECTION_EXPANSION_SITEMAP_PATHS,
  COLLECTION_GENERATION_SITEMAP_PATHS,
  KIDS_ACTIVITY_PATHS,
  PRE_KIDS_ACTIVITY_REMOVAL_SITEMAP_PATHS,
  QUARANTINED_CATEGORY_SLUGS,
  QUARANTINED_SITE_ROUTES,
  PRIMARY_SITE_ORIGIN,
  PRIMARY_API_ORIGIN,
  preRenameGamePath,
  PRE_GAME_RENAME_SITEMAP_PATHS,
  renamedGameRedirectProbeDefinitions,
  retiredSeoRedirectProbeDefinitions,
  retiredTopicRedirectProbeDefinitions,
  runProductionMonitor,
  UNAUTHENTICATED_API_GET_ROUTES,
} from "./monitor-production.mjs";
import { navigationScript, siteHeader } from "./site-navigation-markup.mjs";
import { buildStaticSite } from "./build-static-site.mjs";
import { PUZZLE_ROUTES } from "../puzzle-routes.js";
import { createSiteHandler, withWorkerVersion } from "../site-worker/src/site-edge.js";
import { classifyMonitorWorkflowContext } from "./monitor-workflow-context.mjs";
import { runSmoke } from "./site-release-receipt.mjs";
import { buildVersionBoundMonitorProof } from "./runtime-monitor-proof.mjs";

const FIXTURE_WORKER_VERSION = "11111111-1111-4111-8111-111111111111";
const FIXTURE_RELEASE_SHA = "2d98494fbc9459bb449bacb4fe9e2ef3a233cc3d";

function compatibilityWorkflowEvent(overrides = {}) {
  return {
    repository: { default_branch: "main" },
    workflow_run: {
      // These fields reproduce GitHub run 36742752211, which previously
      // selected all/strict because name contained the custom run title.
      name: `API compatibility · ${FIXTURE_RELEASE_SHA}`,
      display_title: `API compatibility · ${FIXTURE_RELEASE_SHA}`,
      path: ".github/workflows/api-deploy.yml",
      head_sha: FIXTURE_RELEASE_SHA,
      head_branch: "main",
      conclusion: "success",
      ...overrides,
    },
  };
}

function quietLogger() {
  return { log() {}, error() {} };
}

function apiHeaders(origin, cacheControl = "no-store") {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": cacheControl,
    "x-content-type-options": "nosniff",
    "x-jakh-worker-version": FIXTURE_WORKER_VERSION,
    "referrer-policy": "no-referrer",
  };
  if (origin && origin !== "https://example.invalid") {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-credentials"] = "true";
    headers.vary = "Origin";
  }
  return headers;
}

// Public inventories: the current release serves 48 topics with 3,428 cards;
// the release after the 2026-11-27 riddle additions served 48 topics with 3,398 cards,
// the release after the 2026-10-25 additions served 48 topics with 3,360 cards,
// the release after the 2026-10-25 phase-2 content pass served 48 topics with
// 3,286 cards, the release after the topic merges 48 topics with 3,704 cards,
// and the releases before the merges served 51 topics.
const CURRENT_PUBLIC_QUESTIONS = 3_428;
const POST_RIDDLES_PUBLIC_QUESTIONS = 3_398;
const POST_ADDITIONS_PUBLIC_QUESTIONS = 3_360;
const POST_PHASE2_PUBLIC_QUESTIONS = 3_286;
const POST_MERGE_PUBLIC_QUESTIONS = 3_704;
const fixtureCategories = (publicQuestions) => ([CURRENT_PUBLIC_QUESTIONS, POST_RIDDLES_PUBLIC_QUESTIONS, POST_ADDITIONS_PUBLIC_QUESTIONS, POST_PHASE2_PUBLIC_QUESTIONS, POST_MERGE_PUBLIC_QUESTIONS].includes(publicQuestions) ? 48 : 51);

function staticBody(pathname, { siteOrigin, apiOrigin, legacySite = false, preNavigation = false, builtHtml = false, publicQuestions = CURRENT_PUBLIC_QUESTIONS, publicCategories = fixtureCategories(publicQuestions) }) {
  if (legacySite && ["/riddles", "/ar/alghaz/", "/brain-games"].includes(pathname)) return null;
  const route = (legacySite || preNavigation ? PRE_NAVIGATION_HTML_ROUTES : HTML_ROUTES)
    .find((candidate) => candidate.path === pathname);
  if (route) {
    if (builtHtml) {
      const relativePath = pathname === "/" ? "index.html"
        : pathname.endsWith("/") ? `${pathname.slice(1)}index.html` : `${pathname.slice(1)}.html`;
      return readFileSync(resolve(builtHtml, relativePath), "utf8");
    }
    const categoryAttributes = pathname === "/science" ? ' data-page="category" data-category="science"' : "";
    const categoryMount = pathname === "/science" ? '<div id="cardGrid"></div>' : "";
    const navigation = legacySite || preNavigation ? "" : siteHeader({
      lang: pathname.startsWith("/ar/") ? "ar" : "en",
      alternate: pathname.startsWith("/ar/") ? "/" : "/ar/",
    }) + navigationScript;
    const bilingualMarker = route.bilingualMarker === "privacy-consent.js"
      ? '<script src="/privacy-consent.js"></script>' : route.bilingualMarker;
    return `<!doctype html><html><head>${legacySite ? "<title>JAKH Riddles" : route.marker}</title></head><body${categoryAttributes}>${bilingualMarker}${navigation}${categoryMount}ok</body></html>`;
  }
  if (pathname === "/data/catalog.json") {
    return JSON.stringify({
      site: {
        totalQuestions: publicQuestions,
      },
      categories: Array.from({ length: publicCategories }, (_, index) => ({ slug: `category-${index}` })),
    });
  }
  if (pathname === "/data/card-index.json") {
    return JSON.stringify(Object.fromEntries(
      Array.from({ length: publicQuestions }, (_, index) => [`public-card-${index}`, ["category-0", "easy"]]),
    ));
  }
  if (pathname === "/data/search-index.en.json" || pathname === "/data/search-index.ar.json") {
    const language = pathname.includes(".ar.") ? "ar" : "en";
    return JSON.stringify({
      version: 2,
      language,
      total: publicQuestions,
      categories: Array.from({ length: publicCategories }, (_, index) => `category-${index}`),
      cards: Array.from({ length: publicQuestions }, (_, index) => [0, `public-card-${index}`, `q-${index}`, `a-${index}`]),
    });
  }
  if (pathname === "/manifest.webmanifest") {
    return JSON.stringify({
      name: legacySite ? "JAKH Riddles" : "Riddle Arabia",
      start_url: "/",
      icons: [{ src: "one.png" }, { src: "two.png" }],
    });
  }
  if (pathname === "/sitemap.xml") {
    const paths = legacySite ? ["/", "/science", "/en/riddles-with-answers"]
      : preNavigation ? PRE_NAVIGATION_SITEMAP_PATHS : INDEXABLE_SITEMAP_PATHS;
    const urls = paths.map((pathname) => new URL(pathname, siteOrigin).href);
    return `<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`;
  }
  if (pathname === "/.well-known/security.txt") {
    return [
      "Contact: https://github.com/jame17291-sys/jakh.net/security/advisories/new",
      "Expires: 2027-07-30T23:59:59Z",
      `Canonical: ${siteOrigin}/.well-known/security.txt`,
    ].join("\n");
  }
  if (pathname === "/assets/riddlearabia-og-image.png") {
    if (legacySite) return null;
    return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  }
  if (legacySite && pathname === "/assets/og-image.jpg") return Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  if (pathname === "/app.js") return `const endpoint = '${apiOrigin}';`;
  if (pathname === "/site-navigation.js" && !legacySite && !preNavigation) return "document.querySelector('.primary-navigation');";
  if (pathname === "/site-i18n.js") return "window.JakhI18n = {};";
  if (pathname === "/game-i18n.js") return "window.JakhGameI18n = {};";
  if (pathname === "/privacy-consent.js") return "window.JakhPrivacy = {};";
  if (pathname === "/styles.css") return ":root { color-scheme: light; }";
  if (pathname === "/sw.js") return "self.addEventListener('fetch', () => {});";
  return null;
}

async function startFixture({ brokenCors = false, homeDelayMs = 0, apiSchema = "11", pagesMode = false, legacySite = false, preNavigation = false, productionSite = false, builtHtml = false, publicQuestions = CURRENT_PUBLIC_QUESTIONS, publicCategories = fixtureCategories(publicQuestions) } = {}) {
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://fixture.test");
    const requestOrigin = request.headers.origin;

    if (url.pathname === "/" && homeDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, homeDelayMs));
    }

    if (request.method === "OPTIONS" && url.pathname === "/api/user/profile") {
      const headers = apiHeaders(brokenCors ? undefined : requestOrigin);
      response.writeHead(204, {
        ...headers,
        "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
        "access-control-allow-headers": "Content-Type",
        "access-control-max-age": "86400",
      });
      response.end();
      return;
    }

    if (url.pathname === "/api/health" && requestOrigin === "https://example.invalid") {
      response.writeHead(403, apiHeaders());
      response.end(JSON.stringify({ error: "Origin is not allowed" }));
      return;
    }

    if (url.pathname === "/api/health") {
      response.writeHead(200, apiHeaders(brokenCors ? undefined : requestOrigin));
      response.end(JSON.stringify({
        ok: true,
        workerVersionId: FIXTURE_WORKER_VERSION,
        ...API_RELEASE_CONTRACT,
        schema: apiSchema,
        features: {
          registration: Number(apiSchema) >= 7,
          accountRecovery: Number(apiSchema) >= 7,
          accountDeletion: Number(apiSchema) >= 8,
          contentStudio: Number(apiSchema) >= 9,
          adminMfa: Number(apiSchema) >= 10,
          agentKeys: Number(apiSchema) >= 11,
          timedSuspensions: Number(apiSchema) >= 11,
        },
      }));
      return;
    }

    if (
      url.pathname === "/api/leaderboard"
      && QUARANTINED_CATEGORY_SLUGS.includes(url.searchParams.get("category"))
    ) {
      response.writeHead(503, {
        ...apiHeaders(brokenCors ? undefined : requestOrigin),
        "retry-after": "86400",
      });
      response.end(JSON.stringify({
        error: "Category is temporarily unavailable",
        code: "CATEGORY_QUARANTINED",
      }));
      return;
    }

    if (url.pathname === "/api/leaderboard") {
      response.writeHead(
        200,
        apiHeaders(brokenCors ? undefined : requestOrigin, "public, max-age=30"),
      );
      response.end(JSON.stringify({
        status: "active",
        scoreType: "server-checked",
        serverChecked: true,
        proctored: false,
        automationDisclaimer: "Server checking does not prevent lookups or automation.",
        leaderboard: [],
      }));
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/battle/create") {
      response.writeHead(503, {
        ...apiHeaders(brokenCors ? undefined : requestOrigin),
        "retry-after": "86400",
      });
      response.end(JSON.stringify({
        error: "Category is temporarily unavailable",
        code: "CATEGORY_QUARANTINED",
      }));
      return;
    }

    if (UNAUTHENTICATED_API_GET_ROUTES.some(({ path }) => path === url.pathname)) {
      response.writeHead(401, apiHeaders(brokenCors ? undefined : requestOrigin));
      response.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    if (QUARANTINED_SITE_ROUTES.some(({ path }) => path === url.pathname)) {
      if (pagesMode) {
        response.writeHead(404, { "content-type": "text/html; charset=utf-8" });
        response.end("<!doctype html><title>Page Not Found | JAKH Riddles</title>");
        return;
      }
      response.writeHead(410, {
        "cache-control": "no-store",
        "clear-site-data": '"cache"',
        "content-type": "text/plain; charset=utf-8",
        "x-jakh-content-quarantine": "active",
        "x-jakh-worker-version": FIXTURE_WORKER_VERSION,
        "x-robots-tag": "noindex, nofollow, noarchive, nosnippet",
      });
      response.end("Content temporarily unavailable.\n");
      return;
    }

    if (url.pathname === "/api/__jakh-production-monitor-missing__") {
      response.writeHead(404, apiHeaders());
      response.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const fixtureOrigin = `http://${request.headers.host}`;
    const body = staticBody(url.pathname, {
      siteOrigin: legacySite ? "https://jakh.net" : productionSite ? PRIMARY_SITE_ORIGIN : fixtureOrigin,
      apiOrigin: legacySite ? "https://api.jakh.net" : productionSite ? PRIMARY_API_ORIGIN : fixtureOrigin,
      legacySite,
      preNavigation,
      builtHtml,
      publicQuestions,
      publicCategories,
    });
    if (body !== null) {
      const contentType = url.pathname.endsWith(".css")
        ? "text/css; charset=utf-8"
        : url.pathname.endsWith(".js")
          ? "text/javascript; charset=utf-8"
          : url.pathname.endsWith(".png")
            ? "image/png"
            : url.pathname.endsWith(".jpg")
              ? "image/jpeg"
            : url.pathname.endsWith(".xml")
              ? "application/xml; charset=utf-8"
              : url.pathname.endsWith(".txt")
                ? "text/plain; charset=utf-8"
          : url.pathname.endsWith(".json")
            ? "application/json; charset=utf-8"
            : url.pathname.endsWith(".webmanifest")
              ? "application/manifest+json; charset=utf-8"
              : "text/html; charset=utf-8";
      response.writeHead(200, {
        "content-type": contentType,
        ...(pagesMode ? {} : { "x-jakh-worker-version": FIXTURE_WORKER_VERSION }),
      });
      response.end(body);
      return;
    }

    response.writeHead(404, {
      "content-type": "text/html; charset=utf-8",
      ...(pagesMode ? {} : { "x-jakh-worker-version": FIXTURE_WORKER_VERSION }),
    });
    response.end("<!doctype html><title>Page Not Found | JAKH Riddles</title>");
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

async function withFixture(options, run) {
  const fixture = await startFixture(options);
  try {
    return await run(fixture.origin);
  } finally {
    await fixture.close();
  }
}

function productionFixtureOptions(fixtureOrigin, overrides = {}) {
  const redirects = new Map([
    ...retiredSeoRedirectProbeDefinitions(PRIMARY_SITE_ORIGIN),
    ...retiredTopicRedirectProbeDefinitions(PRIMARY_SITE_ORIGIN),
    ...renamedGameRedirectProbeDefinitions(PRIMARY_SITE_ORIGIN),
  ].map((definition) => [definition.url, definition.location]));
  return {
    env: {}, scope: "site", siteOrigin: PRIMARY_SITE_ORIGIN, apiOrigin: PRIMARY_API_ORIGIN,
    siteContract: "release-baseline", expectedWorkerVersion: FIXTURE_WORKER_VERSION,
    legacySiteOrigins: [], maxCheckAttempts: 1, logger: quietLogger(), throwOnFailure: false,
    fetchImpl: (input, init) => {
      const url = new URL(input);
      assert.equal(url.origin, PRIMARY_SITE_ORIGIN);
      if (redirects.has(url.href)) return Promise.resolve(new Response(null, {
        status: 301, headers: {
          location: redirects.get(url.href), "cache-control": "public, max-age=86400",
          "x-jakh-worker-version": FIXTURE_WORKER_VERSION,
        },
      }));
      return fetch(new URL(`${url.pathname}${url.search}`, fixtureOrigin), init);
    },
    ...overrides,
  };
}

test("game translation markers accept the content-hashed script the static build publishes", () => {
  for (const html of [
    '<script src="/game-i18n.js?v=2026080201"></script>',
    '<script src="game-i18n.js?v=2026080201"></script>',
    '<script src="/game-i18n.0123456789abcdef.js"></script>',
  ]) assert.equal(htmlHasBilingualMarker(html, "game-i18n.js"), true, html);
  for (const html of [
    '<script src="/game-i18n.012345.js"></script>',
    '<script src="/game-i18n-legacy.js"></script>',
    '<script src="/other-game-i18n.0123456789abcdef.js"></script>',
  ]) assert.equal(htmlHasBilingualMarker(html, "game-i18n.js"), false, html);
  assert.equal(htmlHasBilingualMarker('<a hreflang="ar">', 'hreflang="ar"'), true);
  assert.equal(htmlHasBilingualMarker('<a hreflang="en">', 'hreflang="ar"'), false);
});

test("release baseline is restricted to the exact production predecessor in site scope", async () => {
  const baseline = productionFixtureOptions("http://127.0.0.1");
  for (const change of [
    { siteOrigin: "https://jakh.net" }, { apiOrigin: "https://api.jakh.net" },
    { scope: "all" }, { scope: "pages" }, { expectedWorkerVersion: "" },
  ]) {
    await assert.rejects(runProductionMonitor({ ...baseline, ...change }), /release-baseline requires/u);
  }
});

const PUBLIC_DISCOVERY_PROBES = [
  ["/data/catalog.json", "Site: catalog data"],
  ["/data/card-index.json", "Site: public card index"],
  ["/data/search-index.en.json", "Site: en public search index"],
  ["/data/search-index.ar.json", "Site: ar public search index"],
];

test("only the exact-version production release baseline accepts a coherent pre-merge predecessor", async () => {
  for (const publicQuestions of [3_825, 3_798, POST_MERGE_PUBLIC_QUESTIONS, POST_PHASE2_PUBLIC_QUESTIONS, POST_ADDITIONS_PUBLIC_QUESTIONS, POST_RIDDLES_PUBLIC_QUESTIONS, CURRENT_PUBLIC_QUESTIONS]) {
    await withFixture({ productionSite: true, publicQuestions }, async (fixtureOrigin) => {
      const options = productionFixtureOptions(fixtureOrigin);
      const baseline = await runProductionMonitor(options);
      assert.deepEqual(baseline.failures, []);
      for (const [, name] of PUBLIC_DISCOVERY_PROBES) {
        const result = buildMonitorReport(baseline).results.find((item) => item.name === name);
        assert.equal(result?.publicQuestions, publicQuestions, `${name} records the observed inventory`);
        assert.equal(result?.workerVersionId, FIXTURE_WORKER_VERSION);
      }
      const current = await runProductionMonitor({ ...options, siteContract: "current" });
      if (publicQuestions === CURRENT_PUBLIC_QUESTIONS) assert.deepEqual(current.failures, []);
      else for (const [, name] of PUBLIC_DISCOVERY_PROBES) {
        assert.ok(current.failures.some((failure) => failure.name === name), `${name} must reject the old count outside a release baseline`);
      }
    });
  }
});

test("the release baseline rejects mixed discovery inventories in either direction", async () => {
  const inventories = [3_825, 3_798, POST_MERGE_PUBLIC_QUESTIONS, POST_PHASE2_PUBLIC_QUESTIONS, POST_ADDITIONS_PUBLIC_QUESTIONS, POST_RIDDLES_PUBLIC_QUESTIONS, CURRENT_PUBLIC_QUESTIONS];
  for (const [position, publicQuestions] of inventories.entries()) {
    await withFixture({ productionSite: true, publicQuestions }, async (fixtureOrigin) => {
      const options = productionFixtureOptions(fixtureOrigin);
      const otherCount = inventories[(position + 1) % inventories.length];
      for (const [changedPath, name] of PUBLIC_DISCOVERY_PROBES) {
        const summary = await runProductionMonitor({ ...options, fetchImpl: async (input, init) => {
          const response = await options.fetchImpl(input, init);
          if (new URL(input).pathname !== changedPath) return response;
          return new Response(staticBody(changedPath, { publicQuestions: otherCount }), {
            status: response.status, headers: response.headers,
          });
        } });
        const expectedFailures = name === "Site: catalog data" ? PUBLIC_DISCOVERY_PROBES.slice(1) : [[changedPath, name]];
        for (const [, expectedName] of expectedFailures) {
          assert.ok(summary.failures.some((failure) => failure.name === expectedName), `${expectedName} must agree with the catalog count`);
        }
      }
    });
  }
});

test("a coherent but unknown card count is never a recognized release baseline", async () => {
  for (const publicQuestions of [3_285, 3_287, 3_359, 3_361, 3_703, 3_705, 3_797, 3_799, 3_824, 3_826]) {
    await withFixture({ productionSite: true, publicQuestions }, async (fixtureOrigin) => {
      const summary = await runProductionMonitor(productionFixtureOptions(fixtureOrigin));
      for (const [, name] of PUBLIC_DISCOVERY_PROBES) {
        assert.ok(summary.failures.some((failure) => failure.name === name), `${name} rejects unexpected total ${publicQuestions}`);
      }
    });
  }
});

test("a known card total served with the wrong number of topics is never a recognized release baseline", async () => {
  for (const [publicQuestions, publicCategories] of [[3_798, 48], [3_825, 48], [POST_MERGE_PUBLIC_QUESTIONS, 51], [POST_MERGE_PUBLIC_QUESTIONS, 47], [POST_PHASE2_PUBLIC_QUESTIONS, 51], [POST_PHASE2_PUBLIC_QUESTIONS, 47], [POST_ADDITIONS_PUBLIC_QUESTIONS, 51], [POST_ADDITIONS_PUBLIC_QUESTIONS, 47], [POST_RIDDLES_PUBLIC_QUESTIONS, 51], [POST_RIDDLES_PUBLIC_QUESTIONS, 47], [CURRENT_PUBLIC_QUESTIONS, 51], [CURRENT_PUBLIC_QUESTIONS, 47]]) {
    await withFixture({ productionSite: true, publicQuestions, publicCategories }, async (fixtureOrigin) => {
      const summary = await runProductionMonitor(productionFixtureOptions(fixtureOrigin));
      assert.match(summary.failures.find((failure) => failure.name === "Site: catalog data")?.message || "", /categories and/u,
        `${publicCategories}/${publicQuestions} is not a known inventory`);
    });
  }
});

test("retired topic redirects are probed on the current release only, never on the predecessor baseline", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const baseline = await runProductionMonitor(options);
    assert.equal(baseline.results.some(({ name }) => name.startsWith("Site: retired topic ")), false);
    const current = await runProductionMonitor({ ...options, siteContract: "current" });
    assert.deepEqual(current.failures, []);
    assert.deepEqual(
      current.results.filter(({ name }) => name.startsWith("Site: retired topic ")).map(({ name }) => name).sort(),
      retiredTopicRedirectProbeDefinitions(PRIMARY_SITE_ORIGIN).map(({ name }) => name).sort(),
    );
    const broken = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: async (input, init) => {
      const url = new URL(input);
      if (url.pathname === "/coding-and-design") {
        return new Response(null, { status: 404, headers: { "x-jakh-worker-version": FIXTURE_WORKER_VERSION } });
      }
      return options.fetchImpl(input, init);
    } });
    assert.ok(broken.failures.some(({ name }) => name === "Site: retired topic /coding-and-design redirect"));
  });
});

test("predecessor inventory acceptance still requires the expected Worker on every discovery response", async () => {
  await withFixture({ productionSite: true, publicQuestions: 3_825 }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    for (const [changedPath, name] of PUBLIC_DISCOVERY_PROBES) for (const version of [null, "22222222-2222-4222-8222-222222222222"]) {
      const summary = await runProductionMonitor({ ...options, fetchImpl: async (input, init) => {
        const response = await options.fetchImpl(input, init);
        if (new URL(input).pathname !== changedPath) return response;
        const headers = new Headers(response.headers);
        if (version === null) headers.delete("x-jakh-worker-version");
        else headers.set("x-jakh-worker-version", version);
        return new Response(await response.text(), { status: response.status, headers });
      } });
      assert.match(summary.failures.find((failure) => failure.name === name)?.message || "", /lacks a valid Worker version|served Worker .* expected/u, `${name} must identify the exact Worker`);
    }
  });
});

test("predecessor totals do not bypass publication quarantine in any discovery response", async () => {
  const heldCard = JSON.parse(readFileSync(new URL("../data/medical-questions.json", import.meta.url), "utf8"))[0].id;
  await withFixture({ productionSite: true, publicQuestions: 3_825 }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    for (const [changedPath, name] of PUBLIC_DISCOVERY_PROBES) {
      const summary = await runProductionMonitor({ ...options, fetchImpl: async (input, init) => {
        const response = await options.fetchImpl(input, init);
        if (new URL(input).pathname !== changedPath) return response;
        const data = await response.json();
        if (changedPath.endsWith("/catalog.json")) data.categories[0].slug = "medical-questions";
        else if (changedPath.endsWith("/card-index.json")) {
          delete data[Object.keys(data)[0]];
          data[heldCard] = ["medical-questions", "easy"];
        } else data.cards[0][1] = heldCard;
        return new Response(JSON.stringify(data), { status: response.status, headers: response.headers });
      } });
      assert.match(summary.failures.find((failure) => failure.name === name)?.message || "", /quarantined/u, `${name} still rejects held content at the accepted predecessor count`);
    }
  });
});

test("only an explicit version-bound baseline accepts the complete predecessor layout", async () => {
  await withFixture({ preNavigation: true, productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const baseline = await runProductionMonitor(options);
    assert.deepEqual(baseline.failures, []);
    assert.equal(buildMonitorReport(baseline).monitor.navigationLayout, "pre-navigation");
    assert.equal(baseline.results.filter(({ name }) => name.startsWith("Site quarantine:")).length, QUARANTINED_SITE_ROUTES.length);
    assert.ok(baseline.results.every(({ workerVersionId }) => workerVersionId === FIXTURE_WORKER_VERSION));

    const candidate = await runProductionMonitor({ ...options, siteContract: "current" });
    for (const name of ["Site: Home", "Site: Riddles & Quizzes", "Site: Shuffle Challenge", "Site: sitemap", "Site: Shared navigation"]) {
      assert.ok(candidate.failures.some((failure) => failure.name === name), `${name} must reject the predecessor`);
    }

    const wrongVersion = await runProductionMonitor({ ...options, expectedWorkerVersion: "22222222-2222-4222-8222-222222222222" });
    assert.ok(wrongVersion.failures.some(({ name }) => name === "Site: version-bound navigation baseline"));
    const mixed = await runProductionMonitor({ ...options, fetchImpl: async (input, init) => {
      const response = await options.fetchImpl(input, init);
      if (new URL(input).pathname !== "/science") return response;
      return new Response((await response.text()) + siteHeader(), { status: response.status, headers: response.headers });
    } });
    assert.ok(mixed.failures.some(({ name, message }) => name === "Site: Science category" && /coherent/u.test(message)));

    const leaked = await runProductionMonitor({ ...options, fetchImpl: (input, init) => new URL(input).pathname === "/survival"
      ? Promise.resolve(new Response("held content", { headers: { "x-jakh-worker-version": FIXTURE_WORKER_VERSION } }))
      : options.fetchImpl(input, init) });
    assert.ok(leaked.failures.some(({ name }) => name.startsWith("Site quarantine:")));
  });
});

test("a current predecessor still requires the complete current navigation contract", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const baseline = await runProductionMonitor(options);
    assert.deepEqual(baseline.failures, []);
    assert.equal(baseline.navigationLayout, "current");
    assert.ok(baseline.results.some(({ name }) => name === "Site: Shuffle Challenge"));
    const broken = await runProductionMonitor({ ...options, fetchImpl: async (input, init) => {
      const response = await options.fetchImpl(input, init);
      if (new URL(input).pathname !== "/daily") return response;
      return new Response((await response.text()).replace('data-nav="games"', 'data-nav="broken"'), {
        status: response.status, headers: response.headers,
      });
    } });
    assert.ok(broken.failures.some(({ name, message }) => name === "Site: Shuffle Challenge" && /games destination/u.test(message)));
  });
});

test("previous SEO titles are accepted only by the version-bound release baseline", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const fetchPredecessor = async (input, init) => {
      const response = await options.fetchImpl(input, init);
      const route = HTML_ROUTES.find(({ path }) => path === new URL(input).pathname);
      if (!route?.baselineMarker) return response;
      return new Response((await response.text()).replace(route.marker, route.baselineMarker), {
        status: response.status, headers: response.headers,
      });
    };
    const baseline = await runProductionMonitor({ ...options, fetchImpl: fetchPredecessor });
    assert.deepEqual(baseline.failures, []);
    assert.equal(baseline.navigationLayout, "current");

    const candidate = await runProductionMonitor({
      ...options, siteContract: "current", fetchImpl: fetchPredecessor,
    });
    for (const name of HTML_ROUTES.filter(route => route.baselineMarker).map(route => route.name)) {
      assert.ok(candidate.failures.some((failure) => failure.name === `Site: ${name}`),
        `${name} must require current SEO metadata after deployment`);
    }
  });
});

test("the Daily Challenge menu label is accepted only by the version-bound release baseline", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const fetchPredecessor = async (input, init) => {
      const response = await options.fetchImpl(input, init);
      if (!response.headers.get("content-type")?.startsWith("text/html")) return response;
      const html = (await response.text())
        .replace(/(data-nav="daily"[^>]*>)Shuffle Challenge</gu, "$1Daily Challenge<")
        .replace(/(data-nav="daily"[^>]*>)تحدي الخلطة</gu, "$1التحدي اليومي<");
      return new Response(html, { status: response.status, headers: response.headers });
    };
    const baseline = await runProductionMonitor({ ...options, fetchImpl: fetchPredecessor });
    assert.deepEqual(baseline.failures, []);
    const candidate = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: fetchPredecessor });
    for (const name of ["Site: Home", "Site: Arabic Shuffle Challenge"]) {
      assert.match(candidate.failures.find((failure) => failure.name === name)?.message || "", /daily destination or label/u, name);
    }
  });
});

test("only an exact-version release baseline accepts coherent pre-kids navigation and its complete sitemap", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const predecessor = ({ paths = PRE_KIDS_SITEMAP_PATHS, mixedRoute = "", workerVersion = FIXTURE_WORKER_VERSION } = {}) => async (input, init) => {
      const pathname = new URL(input).pathname;
      if (pathname === "/sitemap.xml") return new Response(`<urlset>${paths.map((path) => `<url><loc>${PRIMARY_SITE_ORIGIN}${path}</loc></url>`).join("")}</urlset>`, {
        headers: { "content-type": "application/xml", "x-jakh-worker-version": workerVersion },
      });
      const response = await options.fetchImpl(input, init);
      if (!response.headers.get("content-type")?.startsWith("text/html") || pathname === mixedRoute) return response;
      return new Response((await response.text()).replace(/<a\b[^>]*data-nav="kids"[^>]*>[\s\S]*?<\/a>/gu, ""), {
        status: response.status, headers: response.headers,
      });
    };
    const baseline = await runProductionMonitor({ ...options, fetchImpl: predecessor() });
    assert.deepEqual(baseline.failures, []);
    assert.equal(baseline.navigationLayout, "current");
    assert.ok(baseline.results.every(({ workerVersionId }) => workerVersionId === FIXTURE_WORKER_VERSION));

    const candidate = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: predecessor() });
    assert.match(candidate.failures.find(({ name }) => name === "Site: Home")?.message || "", /5 destination links/u);
    assert.match(candidate.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /78 URLs instead of 244/u);

    const mixed = await runProductionMonitor({ ...options, fetchImpl: predecessor({ mixedRoute: "/ar/daily/" }) });
    assert.match(mixed.failures.find(({ name }) => name === "Site: Arabic Shuffle Challenge")?.message || "", /4 destination links/u);

    for (const paths of [
      [...PRE_KIDS_SITEMAP_PATHS.slice(1), "/unexpected-indexable-route"],
      [...PRE_KIDS_SITEMAP_PATHS, "/kids-riddles"],
      INDEXABLE_SITEMAP_PATHS,
    ]) {
      const partial = await runProductionMonitor({ ...options, fetchImpl: predecessor({ paths }) });
      assert.ok(partial.failures.some(({ name }) => name === "Site: sitemap"), "The four-link predecessor requires its complete earlier inventory");
    }
    const wrongVersion = await runProductionMonitor({ ...options, fetchImpl: predecessor({ workerVersion: "22222222-2222-4222-8222-222222222222" }) });
    assert.match(wrongVersion.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /served Worker .* expected/u);
    const missingVersion = await runProductionMonitor({ ...options, fetchImpl: predecessor({ workerVersion: "" }) });
    assert.match(missingVersion.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /lacks a valid Worker version/u);
  });
});

test("only an exact-version release baseline accepts the complete 52-URL pre-puzzle sitemap", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const withSitemap = (paths, workerVersion = FIXTURE_WORKER_VERSION) => async (input, init) => {
      if (new URL(input).pathname !== "/sitemap.xml") return options.fetchImpl(input, init);
      return new Response(`<urlset>${paths.map((path) => `<url><loc>${PRIMARY_SITE_ORIGIN}${path}</loc></url>`).join("")}</urlset>`, {
        headers: { "content-type": "application/xml", "x-jakh-worker-version": workerVersion },
      });
    };
    const fetchPredecessor = withSitemap(PRE_PUZZLE_SITEMAP_PATHS);
    const baseline = await runProductionMonitor({ ...options, fetchImpl: fetchPredecessor });
    assert.deepEqual(baseline.failures, []);
    assert.equal(baseline.results.find(({ name }) => name === "Site: sitemap")?.workerVersionId, FIXTURE_WORKER_VERSION);

    const candidate = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: fetchPredecessor });
    assert.match(candidate.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /52 URLs instead of 244/u);

    for (const paths of [
      [...PRE_PUZZLE_SITEMAP_PATHS.slice(1), "/unexpected-indexable-route"],
      [...PRE_PUZZLE_SITEMAP_PATHS, PUZZLE_ROUTES[0].paths.en],
    ]) {
      const partial = await runProductionMonitor({ ...options, fetchImpl: withSitemap(paths) });
      assert.ok(partial.failures.some(({ name }) => name === "Site: sitemap"), "Only the exact predecessor inventory is accepted");
    }

    const mismatched = await runProductionMonitor({
      ...options, fetchImpl: withSitemap(PRE_PUZZLE_SITEMAP_PATHS, "22222222-2222-4222-8222-222222222222"),
    });
    assert.match(mismatched.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /served Worker .* expected/u);
    const unidentified = await runProductionMonitor({ ...options, fetchImpl: withSitemap(PRE_PUZZLE_SITEMAP_PATHS, "") });
    assert.match(unidentified.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /lacks a valid Worker version/u);
  });
});

test("the exact-version pre-party release is a rollback target while current checks require every party game", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const gamePaths = new Set(PARTY_GAME_HTML_ROUTES.map(({ path }) => path));
    const requestedGames = [];
    const withPredecessor = (paths = PRE_PARTY_SITEMAP_PATHS, version = FIXTURE_WORKER_VERSION) => async (input, init) => {
      const pathname = new URL(input).pathname;
      if (pathname === "/sitemap.xml") return new Response(`<urlset>${paths.map(path => `<url><loc>${PRIMARY_SITE_ORIGIN}${path}</loc></url>`).join("")}</urlset>`, {
        headers: { "content-type": "application/xml", "x-jakh-worker-version": version },
      });
      if (gamePaths.has(pathname)) {
        requestedGames.push(pathname);
        return new Response("Not found", { status: 404, headers: { "content-type": "text/html", "x-jakh-worker-version": FIXTURE_WORKER_VERSION } });
      }
      return options.fetchImpl(input, init);
    };
    const predecessorFetch = withPredecessor();
    const baseline = await runProductionMonitor({ ...options, fetchImpl: predecessorFetch });
    assert.deepEqual(baseline.failures, []);
    assert.deepEqual(requestedGames, [], "The verified predecessor predates these routes");
    const deployment = { versions: [{ version_id: FIXTURE_WORKER_VERSION, percentage: 100 }] };
    const proof = buildVersionBoundMonitorProof({
      targetVersion: FIXTURE_WORKER_VERSION, deploymentBefore: deployment, deploymentAfter: deployment,
      monitorReport: buildMonitorReport(baseline), scope: "site", siteContract: "release-baseline",
    });
    assert.equal(proof.safe, true, JSON.stringify(proof));

    const current = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: predecessorFetch });
    assert.match(current.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /1166 URLs instead of 244/u);
    for (const route of PARTY_GAME_HTML_ROUTES) {
      assert.ok(current.failures.some(({ name }) => name === `Site: ${route.name}`), `${route.path} must work on the candidate`);
    }
    await assert.rejects(runProductionMonitor({ ...options, expectedWorkerVersion: "", fetchImpl: predecessorFetch }), /exact predecessor Worker/u);
    for (const paths of [
      [...PRE_PARTY_SITEMAP_PATHS, PARTY_GAME_HTML_ROUTES[0].path],
      [...PRE_PARTY_SITEMAP_PATHS.slice(1), "/unknown-indexable-route"],
      [...PRE_PARTY_SITEMAP_PATHS.slice(1), PRE_PARTY_SITEMAP_PATHS[1]],
    ]) {
      const mixed = await runProductionMonitor({ ...options, fetchImpl: withPredecessor(paths) });
      assert.ok(mixed.failures.some(({ name }) => name === "Site: sitemap"), "Only the complete known predecessor is accepted");
    }
    for (const version of ["", "22222222-2222-4222-8222-222222222222"]) {
      const drift = await runProductionMonitor({ ...options, fetchImpl: withPredecessor(PRE_PARTY_SITEMAP_PATHS, version) });
      assert.match(drift.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /lacks a valid Worker version|served Worker .* expected/u);
      assert.equal(buildVersionBoundMonitorProof({
        targetVersion: FIXTURE_WORKER_VERSION, deploymentBefore: deployment, deploymentAfter: deployment,
        monitorReport: buildMonitorReport(drift), scope: "site", siteContract: "release-baseline",
      }).safe, false);
    }
    const leaked = await runProductionMonitor({ ...options, fetchImpl: (input, init) => new URL(input).pathname === "/survival"
      ? Promise.resolve(new Response("held content", { headers: { "x-jakh-worker-version": FIXTURE_WORKER_VERSION } }))
      : predecessorFetch(input, init) });
    assert.ok(leaked.failures.some(({ name }) => name.startsWith("Site quarantine:")));
  });
});

test("the exact-version pre-friendship-arcade release permits the existing party games only", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const newGamePaths = new Set(PARTY_GAME_HTML_ROUTES.filter(({ friendshipArcade }) => friendshipArcade).map(({ path }) => path));
    const requestedNewGames = [];
    const predecessor = async (input, init) => {
      const pathname = new URL(input).pathname;
      if (pathname === "/sitemap.xml") return new Response(`<urlset>${PRE_FRIENDSHIP_ARCADE_SITEMAP_PATHS.map(path => `<url><loc>${PRIMARY_SITE_ORIGIN}${path}</loc></url>`).join("")}</urlset>`, {
        headers: { "content-type": "application/xml", "x-jakh-worker-version": FIXTURE_WORKER_VERSION },
      });
      if (newGamePaths.has(pathname)) {
        requestedNewGames.push(pathname);
        return new Response("Not found", { status: 404, headers: { "content-type": "text/html", "x-jakh-worker-version": FIXTURE_WORKER_VERSION } });
      }
      return options.fetchImpl(input, init);
    };
    const baseline = await runProductionMonitor({ ...options, fetchImpl: predecessor });
    assert.deepEqual(baseline.failures, []);
    assert.deepEqual(requestedNewGames, [], "The verified predecessor predates only the new friendship arcade routes");
    const current = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: predecessor });
    assert.match(current.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /1170 URLs instead of 244/u);
    for (const route of PARTY_GAME_HTML_ROUTES.filter(({ friendshipArcade }) => friendshipArcade)) {
      assert.ok(current.failures.some(({ name }) => name === `Site: ${route.name}`), `${route.path} must work on the candidate`);
    }
  });
});

test("the release baseline accepts the homepage title the previous release actually served", async () => {
  // Static release 42480760524 failed because production still served the 2026-10-25 homepage
  // title, which neither the current marker nor the pre-navigation "Riddle Arabia" marker matched.
  const previousTitle = "<title>Arabic Riddles, Trivia &amp; Games | Riddle Arabia</title>";
  const homeRoute = HTML_ROUTES.find(({ path }) => path === "/");
  const currentTitle = `${homeRoute.marker}</title>`;
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const predecessor = async (input, init) => {
      const response = await options.fetchImpl(input, init);
      if (new URL(input).pathname !== "/") return response;
      const text = (await response.text()).replace(currentTitle, previousTitle);
      assert.ok(text.includes(previousTitle), "fixture homepage must carry the previous title");
      return new Response(text, { status: response.status, headers: response.headers });
    };
    const baseline = await runProductionMonitor({ ...options, fetchImpl: predecessor });
    assert.deepEqual(baseline.failures, []);
    const current = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: predecessor });
    assert.ok(current.failures.some(({ name, message }) => /\bHome\b/u.test(name) && /missing page marker/u.test(message)),
      "the candidate itself must still carry the current homepage title");
  });
  assert.ok(includesPredecessorMarker(homeRoute, "<title>Riddle Arabia</title>"), "pre-navigation generation stays accepted");
  assert.equal(includesPredecessorMarker(homeRoute, "<title>Something else</title>"), false);
});

test("the exact-version pre-collection-expansion release predates only the Math and Hard riddles pairs", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const newCollectionPaths = new Set(COLLECTION_EXPANSION_SITEMAP_PATHS);
    assert.deepEqual([...newCollectionPaths].sort(), ["/ar/alghaz-riyadiyat/", "/ar/alghaz-saaba/", "/hard-riddles", "/math-riddles"]);
    const requestedNewCollections = [];
    const predecessor = async (input, init) => {
      const pathname = new URL(input).pathname;
      if (pathname === "/sitemap.xml") return new Response(`<urlset>${PRE_COLLECTION_EXPANSION_SITEMAP_PATHS.map(path => `<url><loc>${PRIMARY_SITE_ORIGIN}${path}</loc></url>`).join("")}</urlset>`, {
        headers: { "content-type": "application/xml", "x-jakh-worker-version": FIXTURE_WORKER_VERSION },
      });
      if (newCollectionPaths.has(pathname)) {
        requestedNewCollections.push(pathname);
        return new Response("Not found", { status: 404, headers: { "content-type": "text/html", "x-jakh-worker-version": FIXTURE_WORKER_VERSION } });
      }
      return options.fetchImpl(input, init);
    };
    const baseline = await runProductionMonitor({ ...options, fetchImpl: predecessor });
    assert.deepEqual(baseline.failures, []);
    assert.deepEqual(requestedNewCollections, [], "The verified predecessor predates only the new collection routes");
    const current = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: predecessor });
    assert.match(current.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /1176 URLs instead of 244/u);
    for (const paths of [
      [...PRE_COLLECTION_EXPANSION_SITEMAP_PATHS, "/math-riddles"],
      [...PRE_COLLECTION_EXPANSION_SITEMAP_PATHS.slice(1), "/hard-riddles"],
    ]) {
      const mixed = await runProductionMonitor({ ...options, fetchImpl: async (input, init) => (new URL(input).pathname === "/sitemap.xml"
        ? new Response(`<urlset>${paths.map(path => `<url><loc>${PRIMARY_SITE_ORIGIN}${path}</loc></url>`).join("")}</urlset>`, {
          headers: { "content-type": "application/xml", "x-jakh-worker-version": FIXTURE_WORKER_VERSION },
        })
        : predecessor(input, init)) });
      assert.ok(mixed.failures.some(({ name }) => name === "Site: sitemap"), "a partial collection rollout is not an accepted predecessor");
    }
  });
});

test("every collection generation, which still listed the kids activities, is an exact-version predecessor", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const [firstGeneration, secondGeneration, thirdGeneration, fourthGeneration, fifthGeneration, sixthGeneration] = COLLECTION_GENERATION_SITEMAP_PATHS;
    const secondGenerationPaths = new Set(secondGeneration.filter((path) => !firstGeneration.includes(path)));
    assert.deepEqual([...secondGenerationPaths].sort(), [
      "/ar/alam-alduwal/", "/ar/asila-ilmiya/", "/ar/asila-jughrafiya/", "/ar/asila-kurat-alqadam/",
      "/flags-quiz", "/football-quiz", "/geography-quiz", "/science-trivia",
    ]);
    const thirdGenerationPaths = new Set(thirdGeneration.filter((path) => !secondGeneration.includes(path)));
    assert.deepEqual([...thirdGenerationPaths].sort(), [
      "/animal-quiz", "/anime-quiz", "/ar/asila-an-alfadaa/", "/ar/asila-an-alhayawanat/",
      "/ar/asila-anime/", "/ar/asila-tarikhiya/", "/history-quiz", "/space-quiz",
    ]);
    const fourthGenerationPaths = new Set(fourthGeneration.filter((path) => !thirdGeneration.includes(path)));
    assert.deepEqual([...fourthGenerationPaths].sort(), [
      "/ar/asila-ilm-alnafs/", "/ar/asila-musalsalat/", "/psychology-quiz", "/tv-quiz",
    ]);
    const fifthGenerationPaths = new Set(fifthGeneration.filter((path) => !fourthGeneration.includes(path)));
    assert.deepEqual([...fifthGenerationPaths].sort(), ["/ar/fawazir-ramadan/", "/ramadan-riddles"]);
    const sixthGenerationPaths = new Set(sixthGeneration.filter((path) => !fifthGeneration.includes(path)));
    assert.deepEqual([...sixthGenerationPaths].sort(), ["/ar/alghaz-qissiya/", "/story-riddles"]);
    const serveSitemap = (paths) => async (input, init) => {
      const pathname = new URL(input).pathname;
      if (pathname === "/sitemap.xml") return new Response(`<urlset>${paths.map(path => `<url><loc>${PRIMARY_SITE_ORIGIN}${path}</loc></url>`).join("")}</urlset>`, {
        headers: { "content-type": "application/xml", "x-jakh-worker-version": FIXTURE_WORKER_VERSION },
      });
      if (!paths.includes(pathname) && (secondGenerationPaths.has(pathname) || thirdGenerationPaths.has(pathname) || fourthGenerationPaths.has(pathname) || fifthGenerationPaths.has(pathname) || sixthGenerationPaths.has(pathname))) {
        return new Response("Not found", { status: 404, headers: { "content-type": "text/html", "x-jakh-worker-version": FIXTURE_WORKER_VERSION } });
      }
      return options.fetchImpl(input, init);
    };
    // Production at the first generation (1,180 URLs), the second (1,188), the third (1,196), the fourth (1,200),
    // the fifth (1,202) or the sixth (1,204) is accepted as the release baseline.
    for (const generation of COLLECTION_GENERATION_SITEMAP_PATHS) {
      const baseline = await runProductionMonitor({ ...options, fetchImpl: serveSitemap(generation) });
      assert.deepEqual(baseline.failures, [], `${generation.length} URLs`);
    }
    // The same production fails the current contract, naming the missing count.
    const asCurrent = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: serveSitemap(fifthGeneration) });
    assert.match(asCurrent.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /1202 URLs instead of 244/u);
    // So does the last inventory with the kids activities: a candidate must drop them.
    const withActivities = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: serveSitemap(sixthGeneration) });
    assert.match(withActivities.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /1204 URLs instead of 244/u);
    // A sitemap that drops only some of the activities is neither.
    for (const siteContract of ["release-baseline", "current"]) {
      const half = await runProductionMonitor({ ...options, siteContract, fetchImpl: serveSitemap([...INDEXABLE_SITEMAP_PATHS, ...KIDS_ACTIVITY_PATHS.slice(0, 480)]) });
      assert.ok(half.failures.some(({ name }) => name === "Site: sitemap"), siteContract);
    }
    // A partial sixth generation is neither a predecessor nor current.
    const partial = await runProductionMonitor({ ...options, fetchImpl: serveSitemap([...fifthGeneration, "/story-riddles"]) });
    assert.ok(partial.failures.some(({ name }) => name === "Site: sitemap"));
  });
});

test("privacy controls require a real script source and verify immutable filenames against the fetched bytes", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin, { siteContract: "current" });
    const scriptBytes = staticBody("/privacy-consent.js", {});
    const fingerprint = createHash("sha256").update(scriptBytes).digest("hex").slice(0, 16);
    const immutable = `/privacy-consent.${fingerprint}.js`;
    const checkPrivacy = (script, unavailable = false) => runProductionMonitor({ ...options, fetchImpl: async (input, init) => {
      const pathname = new URL(input).pathname;
      if (/^\/privacy-consent\.[^.]+\.js$/u.test(pathname)) {
        const stable = await options.fetchImpl(new URL("/privacy-consent.js", PRIMARY_SITE_ORIGIN), init);
        return new Response(scriptBytes, { status: unavailable ? 404 : 200, headers: stable.headers });
      }
      const response = await options.fetchImpl(input, init);
      if (pathname !== "/privacy") return response;
      return new Response((await response.text()).replace('<script src="/privacy-consent.js"></script>', script), {
        status: response.status, headers: response.headers,
      });
    } });
    const valid = await checkPrivacy(`<script src="${immutable}"></script>`);
    assert.deepEqual(valid.failures, []);
    for (const script of [
      '<script src="/privacy-consent.not-a-fingerprint.js"></script>',
      `<script data-src="${immutable}"></script>`,
      `<!-- <script src="${immutable}"></script> -->`,
      '<p>privacy-consent.js</p>',
    ]) {
      const invalid = await checkPrivacy(script);
      assert.ok(invalid.failures.some(({ name }) => name === "Site: Privacy Centre"), "Unrelated text and malformed asset names cannot satisfy the privacy marker");
    }
    const altered = await checkPrivacy('<script src="/privacy-consent.0000000000000000.js"></script>');
    assert.match(altered.failures.find(({ name }) => name === "Site: Privacy consent controls")?.message || "", /fingerprint does not match/u);
    const missing = await checkPrivacy(`<script src="${immutable}"></script>`, true);
    assert.match(missing.failures.find(({ name }) => name === "Site: Privacy consent controls")?.message || "", /expected HTTP 200, received 404/u);
  });
});

test("the actual generated sitemap fits its budget while oversized, altered and unidentified responses fail", async () => {
  const sitemap = readFileSync(new URL("../sitemap.xml", import.meta.url), "utf8");
  const actualBytes = Buffer.byteLength(sitemap);
  assert.match(sitemap, /xhtml:link/u, "Include the real alternate-language markup, not a minimal fixture");
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin, { siteContract: "current" });
    const withSitemap = (body, version = FIXTURE_WORKER_VERSION) => async (input, init) => {
      if (new URL(input).pathname !== "/sitemap.xml") return options.fetchImpl(input, init);
      return new Response(body, { headers: {
        "content-type": "application/xml",
        ...(version ? { "x-jakh-worker-version": version } : {}),
      } });
    };
    const summary = await runProductionMonitor({ ...options, fetchImpl: withSitemap(sitemap) });
    assert.deepEqual(summary.failures, []);
    assert.equal(summary.results.find(({ name }) => name === "Site: sitemap")?.bytes, actualBytes);
    assert.equal(summary.results.find(({ name }) => name === "Site: sitemap")?.workerVersionId, FIXTURE_WORKER_VERSION);

    // A sitemap past the former 300 kB budget is still accepted.
    const expanded = sitemap + `<!--${" ".repeat(400_000 - actualBytes)}-->`;
    assert.ok(Buffer.byteLength(expanded) > 300_000);
    const large = await runProductionMonitor({ ...options, fetchImpl: withSitemap(expanded) });
    assert.deepEqual(large.failures, []);

    // Preserve all valid URLs and alternate links while exceeding the byte cap
    // by exactly one byte, so only the response-size guard can reject this XML.
    const oversized = sitemap + `<!--${" ".repeat(1_000_001 - actualBytes - 7)}-->`;
    assert.equal(Buffer.byteLength(oversized), 1_000_001);
    const tooLarge = await runProductionMonitor({ ...options, fetchImpl: withSitemap(oversized) });
    assert.match(tooLarge.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /1000001 bytes \(budget 1000000 bytes\)/u);

    const held = sitemap.replace(`<loc>${PRIMARY_SITE_ORIGIN}/</loc>`, `<loc>${PRIMARY_SITE_ORIGIN}/medical-questions</loc>`);
    assert.notEqual(held, sitemap);
    const leaked = await runProductionMonitor({ ...options, fetchImpl: withSitemap(held) });
    assert.ok(leaked.failures.some(({ name }) => name === "Site: sitemap"), "An expanded sitemap still rejects held routes");
    for (const version of ["", "22222222-2222-4222-8222-222222222222"]) {
      const wrongIdentity = await runProductionMonitor({ ...options, fetchImpl: withSitemap(sitemap, version) });
      assert.match(wrongIdentity.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /lacks a valid Worker version|served Worker .* expected/u);
    }
  });
});

test("the complete site monitor passes the real edge handler and every byte of a fresh production build", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "riddlearabia-monitor-artifact-"));
  try {
    const outputDirectory = join(temporary, "dist");
    const manifest = await buildStaticSite({
      sourceRoot: resolve(import.meta.dirname, ".."), outputDirectory,
      manifestPath: join(temporary, "manifest.json"), manifestModulePath: join(temporary, "manifest.mjs"),
      adminApiOrigin: "https://api.riddlearabia.com/api", adminEnvironment: "production",
    });
    assert.match(manifest.fingerprints["/site-navigation.js"], /^\/site-navigation\.[a-f0-9]{16}\.js$/u);
    const handler = createSiteHandler({
      siteManifest: manifest,
      mtaStsPolicy: readFileSync(new URL("../site-worker/assets/mta-sts.txt", import.meta.url), "utf8"),
    });
    const contentTypes = {
      html: "text/html", js: "text/javascript", css: "text/css", json: "application/json",
      webmanifest: "application/manifest+json", xml: "application/xml", txt: "text/plain",
      png: "image/png", jpg: "image/jpeg",
    };
    const env = { ASSETS: { async fetch(request) {
      const pathname = new URL(request.url).pathname;
      assert.ok(manifest.files[pathname], `The edge handler requested an unlisted asset: ${pathname}`);
      return new Response(readFileSync(join(outputDirectory, pathname.slice(1))), {
        headers: { "content-type": contentTypes[pathname.split('.').at(-1)] || "application/octet-stream" },
      });
    } } };
    // index.js adds Cloudflare's runtime identity to every edge response.
    const fetchImpl = async (input, init) => withWorkerVersion(
      await handler.fetch(new Request(input, init), env),
      FIXTURE_WORKER_VERSION,
    );
    // Exercise release smoke against the same real edge responses as the
    // monitor, rather than reproducing its expected headers in a fixture.
    const smoke = await runSmoke({
      expectedBuildId: manifest.buildId, expectedWorkerVersionId: FIXTURE_WORKER_VERSION,
      attempts: 1, fetchImpl,
    });
    assert.deepEqual(smoke.errors, []);
    assert.equal(smoke.ok, true);
    assert.equal(smoke.probes.find(probe => probe.name === "not-found")?.headers["cache-control"], "no-store, no-transform");
    for (const siteContract of ["current", "release-baseline"]) {
      const summary = await runProductionMonitor({
        env: {}, scope: "site", siteOrigin: PRIMARY_SITE_ORIGIN, apiOrigin: PRIMARY_API_ORIGIN,
        siteContract, expectedWorkerVersion: FIXTURE_WORKER_VERSION, maxCheckAttempts: 1,
        fetchImpl, logger: quietLogger(), throwOnFailure: false,
      });
      assert.deepEqual(summary.failures, []);
      assert.equal(summary.navigationLayout, "current");
      for (const route of HTML_ROUTES) {
        assert.ok(summary.results.some(({ name }) => name === `Site: ${route.name}`), `${route.path} must be tested`);
      }
      for (const [pathname, name] of [
        ["/sitemap.xml", "Site: sitemap"], ["/data/catalog.json", "Site: catalog data"],
        ["/data/card-index.json", "Site: public card index"],
        ["/data/search-index.en.json", "Site: en public search index"],
        ["/data/search-index.ar.json", "Site: ar public search index"],
        ["/app.js", "Site: JavaScript"], ["/styles.css", "Site: CSS"],
      ]) {
        assert.equal(summary.results.find(result => result.name === name)?.bytes, manifest.files[pathname].bytes,
          `${name} must validate the complete deployed bytes`);
      }
    }

    // The same monitor, as a real visitor through Cloudflare sees it: the
    // header is rewritten to "br, gzip", the visitor's own value sits in
    // request.cf, HTML arrives as the stored brotli or gzip copy, and the
    // client decodes it. Alternate visitors so both copies are exercised.
    const encodedResponses = { br: 0, gzip: 0 };
    let visitor = 0;
    const visitorFetchImpl = async (input, init) => {
      const request = new Request(input, init);
      request.headers.set("accept-encoding", "br, gzip");
      const clientAcceptEncoding = visitor++ % 2 === 0 ? "gzip, deflate, br, zstd" : "gzip, deflate";
      Object.defineProperty(request, "cf", { value: { clientAcceptEncoding } });
      const response = withWorkerVersion(await handler.fetch(request, env), FIXTURE_WORKER_VERSION);
      const encoding = response.headers.get("content-encoding");
      if (!encoding) return response;
      encodedResponses[encoding] += 1;
      const bytes = Buffer.from(await response.arrayBuffer());
      const headers = new Headers(response.headers);
      headers.delete("content-encoding");
      return new Response(encoding === "br" ? brotliDecompressSync(bytes) : gunzipSync(bytes), {
        status: response.status, headers,
      });
    };
    const visitorSmoke = await runSmoke({
      expectedBuildId: manifest.buildId, expectedWorkerVersionId: FIXTURE_WORKER_VERSION,
      attempts: 1, fetchImpl: visitorFetchImpl,
    });
    assert.deepEqual(visitorSmoke.errors, []);
    const visitorSummary = await runProductionMonitor({
      env: {}, scope: "site", siteOrigin: PRIMARY_SITE_ORIGIN, apiOrigin: PRIMARY_API_ORIGIN,
      siteContract: "current", expectedWorkerVersion: FIXTURE_WORKER_VERSION, maxCheckAttempts: 1,
      fetchImpl: visitorFetchImpl, logger: quietLogger(), throwOnFailure: false,
    });
    assert.deepEqual(visitorSummary.failures, []);
    assert.ok(encodedResponses.br > 10 && encodedResponses.gzip > 10, `compressed HTML was exercised: ${JSON.stringify(encodedResponses)}`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("cutover baseline accepts the old brand and sitemap while retaining version and quarantine checks", async () => {
  await withFixture({ legacySite: true }, async (fixtureOrigin) => {
    const baselineOptions = {
      env: {},
      scope: "site",
      siteContract: "legacy-cutover",
      siteOrigin: "https://jakh.net",
      apiOrigin: "https://api.jakh.net",
      expectedWorkerVersion: FIXTURE_WORKER_VERSION,
      maxCheckAttempts: 1,
      logger: quietLogger(),
      throwOnFailure: false,
      fetchImpl: (input, init) => {
        const url = new URL(input);
        assert.equal(url.origin, "https://jakh.net");
        return fetch(new URL(`${url.pathname}${url.search}`, fixtureOrigin), init);
      },
    };
    const baseline = await runProductionMonitor(baselineOptions);
    assert.deepEqual(baseline.failures, []);
    assert.equal(buildMonitorReport(baseline).monitor.siteContract, "legacy-cutover");
    assert.equal(baseline.results.filter(({ name }) => name.startsWith("Site quarantine:")).length, QUARANTINED_SITE_ROUTES.length);
    assert.ok(baseline.results.every(({ workerVersionId }) => workerVersionId === FIXTURE_WORKER_VERSION));

    const candidate = await runProductionMonitor({ ...baselineOptions, siteContract: "current" });
    assert.ok(candidate.failures.some(({ name }) => name === "Site: Home"));
    assert.ok(candidate.failures.some(({ name }) => name === "Site: sitemap"));
    assert.ok(candidate.failures.some(({ name }) => name === "Site: social preview image"));

    const wrongVersion = await runProductionMonitor({
      ...baselineOptions,
      expectedWorkerVersion: "22222222-2222-4222-8222-222222222222",
    });
    assert.ok(wrongVersion.failures.some(({ message }) => message.includes("expected 22222222")));

    const leaked = await runProductionMonitor({
      ...baselineOptions,
      fetchImpl: (input, init) => new URL(input).pathname === "/survival"
        ? new Response("held content", { headers: { "x-jakh-worker-version": FIXTURE_WORKER_VERSION } })
        : baselineOptions.fetchImpl(input, init),
    });
    assert.ok(leaked.failures.some(({ name }) => name.startsWith("Site quarantine:")));
  });
});

test("legacy baseline mode refuses candidate hosts, mixed scopes and unbound versions", async () => {
  const baselineOptions = {
    env: {}, scope: "site", siteContract: "legacy-cutover", siteOrigin: "https://jakh.net",
    apiOrigin: "https://api.jakh.net", expectedWorkerVersion: FIXTURE_WORKER_VERSION,
  };
  for (const change of [
    { siteOrigin: "https://riddlearabia.com" },
    { apiOrigin: "https://api.riddlearabia.com" },
    { scope: "all" },
    { scope: "pages" },
    { expectedWorkerVersion: "" },
  ]) {
    await assert.rejects(runProductionMonitor({ ...baselineOptions, ...change }), /legacy-cutover requires/u);
  }
});

test("production monitor passes all deterministic checks", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
    });

    assert.equal(summary.failures.length, 0);
    assert.equal(summary.results.length, HTML_ROUTES.length + 27 + QUARANTINED_SITE_ROUTES.length);
  });
});

test("production monitor scopes API and site release checks without cross-surface requests", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    const api = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      scope: "api",
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
    });
    assert.ok(api.results.length > 0);
    assert.ok(api.results.every(({ name }) => name.startsWith("API")));
    assert.ok(api.results.some(({ name }) => name === "API quarantine: held Battle category"));

    const site = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      scope: "site",
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
    });
    assert.ok(site.results.length > 0);
    assert.ok(site.results.every(({ name }) => name.startsWith("Site")));
    assert.ok(site.results.some(({ name }) => name === "Site quarantine: recursively encoded canonical page"));
  });
});

test("production monitor requires one-hop legacy redirects to the new primary site", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    const legacyOrigins = ["https://jakh.net", "https://www.jakh.net"];
    const fetchImpl = async (input, options) => {
      const url = new URL(input);
      if (legacyOrigins.includes(url.origin)) {
        return new Response(null, {
          status: 301,
          headers: {
            "cache-control": "public, max-age=86400",
            "location": `${fixtureOrigin}${url.pathname}${url.search}`,
            "x-jakh-worker-version": FIXTURE_WORKER_VERSION,
          },
        });
      }
      return fetch(input, options);
    };
    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      legacySiteOrigins: legacyOrigins,
      scope: "site",
      fetchImpl,
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      logger: quietLogger(),
    });

    assert.equal(summary.failures.length, 0);
    assert.equal(
      summary.results.filter(({ name }) => name.includes("direct redirect")).length,
      legacyOrigins.length,
    );
  });
});

test("independent production defaults pass when retired jakh domains cannot resolve", async () => {
  await withFixture({ productionSite: true }, async fixtureOrigin => {
    const options = productionFixtureOptions(fixtureOrigin);
    delete options.legacySiteOrigins;
    const fixtureFetch = options.fetchImpl;
    const seenOrigins = new Set();
    options.fetchImpl = (input, init) => {
      const url = new URL(input);
      seenOrigins.add(url.origin);
      if (url.hostname === "jakh.net" || url.hostname.endsWith(".jakh.net")) {
        throw new Error("retired DNS hostname is unavailable");
      }
      return fixtureFetch(input, init);
    };
    const summary = await runProductionMonitor(options);
    assert.equal(summary.failures.length, 0, JSON.stringify(summary.failures));
    assert.deepEqual(summary.config.legacySiteOrigins, []);
    assert.equal(summary.results.some(({ name }) => /legacy .*direct redirect/u.test(name)), false);
    assert.deepEqual([...seenOrigins], [PRIMARY_SITE_ORIGIN]);
  });
});

test("production monitor reserves route-migration probes for the production Riddle Arabia host", () => {
  assert.deepEqual(retiredSeoRedirectProbeDefinitions("http://127.0.0.1:8787"), []);
  assert.deepEqual(retiredTopicRedirectProbeDefinitions("http://127.0.0.1:8787"), []);
  const topics = retiredTopicRedirectProbeDefinitions(PRIMARY_SITE_ORIGIN);
  assert.equal(topics.length, 6);
  assert.deepEqual(topics[0], {
    name: "Site: retired topic /physical-and-life-sciences redirect",
    url: "https://riddlearabia.com/physical-and-life-sciences?card=physical-and-life-sciences-001&retired_seo_redirect_probe=riddlearabia",
    location: "https://riddlearabia.com/science?card=physical-and-life-sciences-001&retired_seo_redirect_probe=riddlearabia",
  });
  assert.deepEqual(topics.at(-1), {
    name: "Site: retired topic /ar/topics/civil-engineering/ redirect",
    url: "https://riddlearabia.com/ar/topics/civil-engineering/?card=civil-engineering-001&retired_seo_redirect_probe=riddlearabia",
    location: "https://riddlearabia.com/ar/topics/infrastructure-systems/?card=civil-engineering-001&retired_seo_redirect_probe=riddlearabia",
  });
  const definitions = retiredSeoRedirectProbeDefinitions(PRIMARY_SITE_ORIGIN);
  assert.equal(definitions.length, 12);
  assert.deepEqual(definitions[0], {
    name: "Site: retired SEO /en/riddles-with-answers direct redirect",
    url: "https://riddlearabia.com/en/riddles-with-answers?retired_seo_redirect_probe=riddlearabia",
    location: "https://riddlearabia.com/riddles?retired_seo_redirect_probe=riddlearabia",
  });
  assert.deepEqual(definitions.at(-1), {
    name: "Site: retired SEO /ar/ikhtibar-qawanin-korat-alqadam direct redirect",
    url: "https://riddlearabia.com/ar/ikhtibar-qawanin-korat-alqadam?retired_seo_redirect_probe=riddlearabia",
    location: "https://riddlearabia.com/ar/topics/football/?retired_seo_redirect_probe=riddlearabia",
  });
});

test("production monitor probes every renamed game address on the production host only", () => {
  assert.deepEqual(renamedGameRedirectProbeDefinitions("http://127.0.0.1:8787"), []);
  const definitions = renamedGameRedirectProbeDefinitions(PRIMARY_SITE_ORIGIN);
  assert.equal(definitions.length, 14);
  assert.deepEqual(definitions[0], {
    name: "Site: renamed game /catan direct redirect",
    url: "https://riddlearabia.com/catan?renamed_game_redirect_probe=riddlearabia",
    location: "https://riddlearabia.com/island-traders?renamed_game_redirect_probe=riddlearabia",
  });
  assert.deepEqual(definitions.at(-1), {
    name: "Site: renamed game /ar/games/connections/ direct redirect",
    url: "https://riddlearabia.com/ar/games/connections/?renamed_game_redirect_probe=riddlearabia",
    location: "https://riddlearabia.com/ar/games/four-groups/?renamed_game_redirect_probe=riddlearabia",
  });
  assert.equal(preRenameGamePath("/triple-match"), "/set");
  assert.equal(preRenameGamePath("/ar/games/fireworks/"), "/ar/games/hanabi/");
  assert.equal(preRenameGamePath("/chess"), "/chess");
});

test("the exact-version pre-rename release keeps its former game addresses while current checks require the new ones", async () => {
  await withFixture({ productionSite: true }, async (fixtureOrigin) => {
    const options = productionFixtureOptions(fixtureOrigin);
    const renamedRoutes = HTML_ROUTES.filter((route) => preRenameGamePath(route.path) !== route.path);
    assert.deepEqual(renamedRoutes.map(({ path }) => path).sort(), [
      "/alliances", "/code-breaker", "/fireworks", "/island-traders", "/spy-words", "/triple-match",
    ]);
    const formerPages = new Map(renamedRoutes.map((route) => [preRenameGamePath(route.path), route]));
    const newPaths = new Set(INDEXABLE_SITEMAP_PATHS.filter((path) => preRenameGamePath(path) !== path));
    const newPathByFormer = new Map([...newPaths].map((path) => [preRenameGamePath(path), path]));
    const requestedNewPaths = [];
    const predecessor = (paths = PRE_GAME_RENAME_SITEMAP_PATHS) => async (input, init) => {
      const url = new URL(input);
      if (url.pathname === "/sitemap.xml") return new Response(`<urlset>${paths.map((path) => `<url><loc>${PRIMARY_SITE_ORIGIN}${path}</loc></url>`).join("")}</urlset>`, {
        headers: { "content-type": "application/xml", "x-jakh-worker-version": FIXTURE_WORKER_VERSION },
      });
      if (newPaths.has(url.pathname)) {
        requestedNewPaths.push(url.pathname);
        return new Response("Not found", { status: 404, headers: { "content-type": "text/html", "x-jakh-worker-version": FIXTURE_WORKER_VERSION } });
      }
      const newPath = newPathByFormer.get(url.pathname);
      if (!newPath) return options.fetchImpl(input, init);
      // The predecessor served the same page directly, under its former title.
      const response = await options.fetchImpl(new URL(newPath, PRIMARY_SITE_ORIGIN).href, init);
      const former = formerPages.get(url.pathname);
      const html = await response.text();
      return new Response(former ? html.replace(former.marker, former.baselineMarker) : html, {
        status: response.status, headers: response.headers,
      });
    };

    const baseline = await runProductionMonitor({ ...options, fetchImpl: predecessor() });
    assert.deepEqual(baseline.failures, []);
    assert.equal(baseline.gameRouteInventory, "pre-rename");
    assert.deepEqual(requestedNewPaths, [], "The verified predecessor predates the new addresses");
    for (const route of renamedRoutes) assert.ok(baseline.results.some(({ name }) => name === `Site: ${route.name}`), route.name);
    assert.equal(baseline.results.some(({ name }) => name.startsWith("Site: renamed game ")), false);

    const current = await runProductionMonitor({ ...options, siteContract: "current", fetchImpl: predecessor() });
    assert.equal(current.gameRouteInventory, "current");
    assert.match(current.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /1204 URLs instead of 244/u);
    for (const route of renamedRoutes) {
      assert.ok(current.failures.some(({ name }) => name === `Site: ${route.name}`), `${route.path} must work on the candidate`);
    }
    for (const { name } of renamedGameRedirectProbeDefinitions(PRIMARY_SITE_ORIGIN)) {
      assert.ok(current.failures.some((failure) => failure.name === name), `${name} must redirect on the candidate`);
    }

    for (const paths of [
      PRE_GAME_RENAME_SITEMAP_PATHS.map((path) => (path === "/mastermind" ? "/code-breaker" : path)),
      [...PRE_GAME_RENAME_SITEMAP_PATHS, "/code-breaker"],
      [...PRE_GAME_RENAME_SITEMAP_PATHS.slice(1), "/unexpected-indexable-route"],
    ]) {
      const mixed = await runProductionMonitor({ ...options, fetchImpl: predecessor(paths) });
      assert.ok(mixed.failures.some(({ name }) => name === "Site: sitemap"), "Old and new game addresses never mix");
    }

    const candidate = await runProductionMonitor(options);
    assert.deepEqual(candidate.failures, []);
    assert.equal(candidate.gameRouteInventory, "current");
    assert.equal(candidate.results.filter(({ name }) => name.startsWith("Site: renamed game ")).length, 14);
  });
});

test("production monitor follows the focused sitemap inventory", () => {
  assert.equal(INDEXABLE_SITEMAP_PATHS.length, 244);
  assert.equal(PRE_COLLECTION_EXPANSION_SITEMAP_PATHS.length, 1176);
  assert.equal(COLLECTION_EXPANSION_SITEMAP_PATHS.length, 4);
  assert.deepEqual(COLLECTION_GENERATION_SITEMAP_PATHS.map((paths) => paths.length), [1180, 1188, 1196, 1200, 1202, 1204]);
  assert.equal(PRE_PARTY_SITEMAP_PATHS.length, 1166);
  assert.equal(PRE_FRIENDSHIP_ARCADE_SITEMAP_PATHS.length, 1170);
  assert.equal(new Set(INDEXABLE_SITEMAP_PATHS).size, INDEXABLE_SITEMAP_PATHS.length);
  const actualUrls = [...readFileSync(new URL("../sitemap.xml", import.meta.url), "utf8").matchAll(/<loc>([^<]+)<\/loc>/gu)]
    .map(([, url]) => url);
  assert.deepEqual([...INDEXABLE_SITEMAP_PATHS].map((path) => `${PRIMARY_SITE_ORIGIN}${path}`).sort(), actualUrls.sort(),
    "The live monitor inventory must match the actual generated sitemap, not only its own fixtures");
  assert.equal(PRE_PUZZLE_SITEMAP_PATHS.length, 52);
  assert.equal(PRE_KIDS_SITEMAP_PATHS.length, 78);
  assert.equal(PRE_NAVIGATION_SITEMAP_PATHS.length, 50);
  assert.deepEqual(PRE_NAVIGATION_SITEMAP_PATHS, PRE_PUZZLE_SITEMAP_PATHS.filter((path) => !["/daily", "/ar/daily/"].includes(path)));
  for (const route of PUZZLE_ROUTES) for (const path of Object.values(route.paths)) {
    assert.ok(INDEXABLE_SITEMAP_PATHS.includes(path));
    assert.ok(!PRE_PUZZLE_SITEMAP_PATHS.includes(path));
    assert.ok(!PRE_NAVIGATION_SITEMAP_PATHS.includes(path));
  }
  assert.ok(INDEXABLE_SITEMAP_PATHS.includes("/riddles"));
  assert.ok(INDEXABLE_SITEMAP_PATHS.includes("/ar/alghaz/"));
  assert.ok(INDEXABLE_SITEMAP_PATHS.includes("/brain-games"));
  assert.deepEqual(
    INDEXABLE_SITEMAP_PATHS.filter((path) => ["/akshifha", "/chess", "/backgammon"].includes(path)),
    ["/akshifha", "/chess", "/backgammon"],
  );
  assert.ok(INDEXABLE_SITEMAP_PATHS.includes("/code-breaker"));
  assert.ok(INDEXABLE_SITEMAP_PATHS.includes("/ar/games/four-groups/"));
  for (const path of ["/mastermind", "/catan", "/ar/games/catan/", "/connections", "/ar/games/connections/"]) {
    assert.ok(!INDEXABLE_SITEMAP_PATHS.includes(path), `${path} is a former address`);
    assert.ok(PRE_GAME_RENAME_SITEMAP_PATHS.includes(path), `${path} remains in the pre-rename predecessor inventory`);
  }
  assert.equal(PRE_KIDS_ACTIVITY_REMOVAL_SITEMAP_PATHS.length, 1204);
  assert.equal(PRE_GAME_RENAME_SITEMAP_PATHS.length, PRE_KIDS_ACTIVITY_REMOVAL_SITEMAP_PATHS.length);
  assert.equal(PRE_GAME_RENAME_SITEMAP_PATHS.filter((path, index) => path !== PRE_KIDS_ACTIVITY_REMOVAL_SITEMAP_PATHS[index]).length, 14);
  assert.equal(KIDS_ACTIVITY_PATHS.length, 960);
  assert.ok(KIDS_ACTIVITY_PATHS.every((path) => /\/kids-riddles\/activities\/kids-[^/]+\/$/u.test(path)));
  assert.deepEqual([...INDEXABLE_SITEMAP_PATHS, ...KIDS_ACTIVITY_PATHS].sort(), [...PRE_KIDS_ACTIVITY_REMOVAL_SITEMAP_PATHS].sort(),
    "Only the single kids activities left the sitemap");
  for (const path of ["/kids-riddles/activities/", "/ar/topics/kids-riddles/activities/"]) assert.ok(INDEXABLE_SITEMAP_PATHS.includes(path));
  for (const path of ["/kids-riddles", "/ar/topics/kids-riddles/", "/kids-riddles/ages/3-4/", "/ar/topics/kids-riddles/printables/"]) {
    assert.ok(INDEXABLE_SITEMAP_PATHS.includes(path));
    assert.ok(!PRE_KIDS_SITEMAP_PATHS.includes(path));
  }
  assert.ok(!INDEXABLE_SITEMAP_PATHS.some((path) => path.endsWith("/toolkit/")), "Device-only toolkits remain outside the indexable sitemap");
  assert.equal(INDEXABLE_SITEMAP_PATHS.some((path) => path.startsWith("/en/")), false);
  assert.equal(INDEXABLE_SITEMAP_PATHS.some((path) => /\/page\/\d+\//u.test(path)), false);
});

test("production monitor reports a legacy redirect that does not target the primary site", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    const fetchImpl = async (input, options) => {
      const url = new URL(input);
      if (url.origin === "https://jakh.net") {
        return new Response(null, {
          status: 301,
          headers: {
            "cache-control": "public, max-age=86400",
            "location": "https://www.jakh.net/science",
            "x-jakh-worker-version": FIXTURE_WORKER_VERSION,
          },
        });
      }
      return fetch(input, options);
    };
    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      legacySiteOrigins: ["https://jakh.net"],
      scope: "site",
      fetchImpl,
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      logger: quietLogger(),
      throwOnFailure: false,
    });

    assert.match(
      summary.failures.find(({ name }) => name.includes("legacy jakh.net direct redirect"))?.message || "",
      /legacy redirect target/u,
    );
  });
});

test("legacy Pages mode proves the exact projection while accepting content-safe 404 holds", async () => {
  await withFixture({ pagesMode: true }, async (fixtureOrigin) => {
    const pages = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      scope: "pages",
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
    });
    assert.equal(pages.failures.length, 0);
    assert.ok(pages.results.length > QUARANTINED_SITE_ROUTES.length);
    assert.ok(pages.results.every(({ name }) => name.startsWith("Site")));
    assert.ok(pages.results.some(({ name, status }) => (
      name === "Site quarantine: medical-questions question data" && status === 404
    )));
    assert.ok(pages.results.some(({ name }) => name === "Site: public card index"));
    assert.ok(pages.results.some(({ name }) => name === "Site: ar public search index"));
  });
});

test("monitor classifies API release identity by workflow path despite dynamic run names", () => {
  const expected = { scope: "api", allowCompatibleSchema: true };
  assert.deepEqual(classifyMonitorWorkflowContext("workflow_run", compatibilityWorkflowEvent()), expected);
  assert.deepEqual(classifyMonitorWorkflowContext("workflow_run", compatibilityWorkflowEvent({
    name: "Deploy API", path: ".github/workflows/api-deploy.yml@refs/heads/main",
  })), expected);
});

test("monitor never grants compatibility from a title alone or an unproven phase", () => {
  for (const overrides of [
    { path: ".github/workflows/static-site.yml" },
    { path: ".github/workflows/other-api-deploy.yml" },
    { path: undefined },
  ]) {
    assert.deepEqual(classifyMonitorWorkflowContext("workflow_run", compatibilityWorkflowEvent(overrides)),
      { scope: "all", allowCompatibleSchema: false });
  }
  for (const overrides of [
    { display_title: `API migrate-final · ${FIXTURE_RELEASE_SHA}` },
    { display_title: `API compatibility · ${"a".repeat(40)}` },
    { display_title: `API compatibility · ${FIXTURE_RELEASE_SHA} extra` },
    { display_title: undefined },
    { head_sha: "invalid" },
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { head_branch: "release-candidate" },
  ]) {
    assert.deepEqual(classifyMonitorWorkflowContext("workflow_run", compatibilityWorkflowEvent(overrides)),
      { scope: "api", allowCompatibleSchema: false });
  }
});

test("scheduled and manual monitors retain full strict checks and Pages uses its workflow path", () => {
  for (const eventName of ["schedule", "workflow_dispatch", "push"]) {
    assert.deepEqual(classifyMonitorWorkflowContext(eventName, compatibilityWorkflowEvent()),
      { scope: "all", allowCompatibleSchema: false });
  }
  assert.deepEqual(classifyMonitorWorkflowContext("workflow_run", compatibilityWorkflowEvent({
    name: "Legacy Pages retired after Riddle Arabia cutover",
    path: ".github/workflows/pages.yml",
  })), { scope: "pages", allowCompatibleSchema: false });
});

test("monitor event file produces the scope and compatibility outputs consumed by the workflow", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "jakh-monitor-event-"));
  try {
    const eventPath = join(temporary, "event.json");
    const outputPath = join(temporary, "outputs");
    await writeFile(eventPath, JSON.stringify(compatibilityWorkflowEvent()), "utf8");
    execFileSync(process.execPath, [resolve("scripts/monitor-workflow-context.mjs")], {
      env: { ...process.env, GITHUB_EVENT_NAME: "workflow_run", GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: outputPath },
      stdio: "pipe",
    });
    assert.equal(await readFile(outputPath, "utf8"), "scope=api\nallow-compatible-schema=true\n");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("a newer monitor workflow classifies an older release checkout without changing its monitor contract", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "jakh-monitor-old-release-"));
  try {
    const workflow = await readFile(new URL("../.github/workflows/production-monitor.yml", import.meta.url), "utf8");
    const classifierPath = workflow.match(/id: context\n\s+run: node ([^\s]+)/u)?.[1];
    const productionPath = workflow.match(/id: production[\s\S]+?\n\s+run: node ([^\s]+)/u)?.[1];
    assert.equal(classifierPath, ".monitor-workflow/scripts/monitor-workflow-context.mjs");
    assert.equal(productionPath, "scripts/monitor-production.mjs");
    await mkdir(join(temporary, "scripts"));
    await mkdir(join(temporary, ".monitor-workflow/scripts"), { recursive: true });
    const releaseContract = 'process.stdout.write("older-release-contract");\n';
    await writeFile(join(temporary, productionPath), releaseContract);
    await writeFile(join(temporary, classifierPath),
      await readFile(new URL("./monitor-workflow-context.mjs", import.meta.url)));
    const eventPath = join(temporary, "event.json");
    const outputPath = join(temporary, "outputs");
    await writeFile(eventPath, JSON.stringify(compatibilityWorkflowEvent()));
    await assert.rejects(readFile(join(temporary, "scripts/monitor-workflow-context.mjs")), { code: "ENOENT" });

    execFileSync(process.execPath, [classifierPath], {
      cwd: temporary,
      env: { ...process.env, GITHUB_EVENT_NAME: "workflow_run", GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: outputPath },
      stdio: "pipe",
    });
    assert.equal(await readFile(outputPath, "utf8"), "scope=api\nallow-compatible-schema=true\n");
    assert.equal(execFileSync(process.execPath, [productionPath], { cwd: temporary, encoding: "utf8" }), "older-release-contract");
    assert.equal(await readFile(join(temporary, productionPath), "utf8"), releaseContract);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the real compatibility event selects API-only checks and accepts supported pre-migration schemas", async () => {
  for (const apiSchema of ["8", "9"]) await withFixture({ apiSchema }, async (fixtureOrigin) => {
    const compatibility = await runProductionMonitor({
      ...classifyMonitorWorkflowContext("workflow_run", compatibilityWorkflowEvent()),
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
    });
    assert.equal(compatibility.failures.length, 0);
    assert.equal(compatibility.results.length, 11);
    assert.ok(compatibility.results.every(({ name }) => name.startsWith("API")));

    const strict = await runProductionMonitor({
      ...classifyMonitorWorkflowContext("workflow_run", compatibilityWorkflowEvent({
        display_title: `API migrate-final · ${FIXTURE_RELEASE_SHA}`,
      })),
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
      throwOnFailure: false,
    });
    assert.ok(strict.failures.some(({ name }) => name === "API: health and allowed CORS"));
  });
});

test("production monitor emits a stable structured report for alert routing", () => {
  const summary = {
    config: {
      scope: "all",
      siteOrigin: "https://riddlearabia.com",
      apiOrigin: "https://api.riddlearabia.com",
      legacySiteOrigins: ["https://jakh.net", "https://www.jakh.net"],
      allowCompatibleSchema: false,
      expectedWorkerVersion: null,
    },
    results: [{
      name: "Site: Home",
      status: 200,
      elapsedMs: 42,
      bytes: 100,
      attempts: 1,
      workerVersionId: FIXTURE_WORKER_VERSION,
    }],
    failures: [{ name: "API: health", message: "expected HTTP 200, received 503", attempts: 2 }],
  };
  const report = buildMonitorReport(summary, new Date("2026-08-01T08:00:00.000Z"));

  assert.deepEqual(report, {
    schemaVersion: 1,
    generatedAt: "2026-08-01T08:00:00.000Z",
    status: "failure",
    monitor: {
      scope: "all",
      siteContract: "current",
      navigationLayout: "current",
      siteOrigin: "https://riddlearabia.com",
      apiOrigin: "https://api.riddlearabia.com",
      legacySiteOrigins: ["https://jakh.net", "https://www.jakh.net"],
      allowCompatibleSchema: false,
      expectedWorkerVersion: null,
    },
    totalChecks: 2,
    passedChecks: 1,
    failedChecks: 1,
    contentPublicationContract: API_RELEASE_CONTRACT.contentPublication,
    apiReleaseContract: API_RELEASE_CONTRACT,
    results: summary.results,
    failures: summary.failures,
  });
});

test("production monitor reports broken CORS without hiding other results", async () => {
  await withFixture({ brokenCors: true }, async (fixtureOrigin) => {
    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
      throwOnFailure: false,
    });

    assert.ok(summary.failures.length >= 4);
    assert.ok(summary.failures.some(({ name }) => name === "API: health and allowed CORS"));
    assert.ok(summary.failures.some(({ name }) => name === "API: allowed CORS preflight"));
    assert.ok(summary.results.some(({ name }) => name === "API: disallowed origin"));
  });
});

test("production monitor recovers once from transient network, status, and latency failures", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    const attempts = new Map();
    const fetchImpl = async (input, options) => {
      const pathname = new URL(input).pathname;
      const attempt = (attempts.get(pathname) || 0) + 1;
      attempts.set(pathname, attempt);

      if (pathname === "/data/catalog.json" && attempt === 1) {
        throw new TypeError("simulated connection reset");
      }
      if (pathname === "/assets/riddlearabia-og-image.png" && attempt === 1) {
        return new Response("temporarily unavailable", { status: 503 });
      }
      if (pathname === "/" && attempt === 1) {
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      return fetch(input, options);
    };

    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      fetchImpl,
      timeoutMs: 2_000,
      siteMaxMs: 30,
      apiMaxMs: 1_000,
      logger: quietLogger(),
    });

    assert.equal(summary.failures.length, 0);
    assert.equal(attempts.get("/"), 2);
    assert.equal(attempts.get("/data/catalog.json"), 2);
    assert.equal(attempts.get("/assets/riddlearabia-og-image.png"), 2);
    assert.equal(summary.results.find(({ name }) => name === "Site: Home")?.attempts, 2);
    assert.equal(summary.results.find(({ name }) => name === "Site: catalog data")?.attempts, 2);
    assert.equal(summary.results.find(({ name }) => name === "Site: social preview image")?.attempts, 2);
  });
});

test("production monitor waits for every API route to converge on the expected Worker version", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    const attempts = new Map();
    const staleWorkerVersion = "22222222-2222-4222-8222-222222222222";
    const fetchImpl = async (input, options = {}) => {
      const url = new URL(input);
      const method = options.method || "GET";
      const key = `${method} ${url.pathname}${url.search}`;
      const attempt = (attempts.get(key) || 0) + 1;
      attempts.set(key, attempt);
      const response = await fetch(input, options);
      if (!url.pathname.startsWith("/api/") || url.pathname === "/api/health" || attempt > 1) {
        return response;
      }
      const headers = new Headers(response.headers);
      headers.set("x-jakh-worker-version", staleWorkerVersion);
      const body = response.status === 204 ? null : await response.arrayBuffer();
      return new Response(body, { status: response.status, headers });
    };

    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      scope: "api",
      expectedWorkerVersion: FIXTURE_WORKER_VERSION,
      maxCheckAttempts: 3,
      retryDelayMs: 1,
      fetchImpl,
      timeoutMs: 2_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
    });

    assert.equal(summary.failures.length, 0);
    assert.ok(summary.results.some(({ attempts: resultAttempts }) => resultAttempts === 2));
    assert.ok(summary.results.every(({ workerVersionId }) => workerVersionId === FIXTURE_WORKER_VERSION));
  });
});

test("production monitor waits for every static route to converge on the expected Worker version", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    const attempts = new Map();
    const staleWorkerVersion = "22222222-2222-4222-8222-222222222222";
    const fetchImpl = async (input, options = {}) => {
      const url = new URL(input);
      const key = `${options.method || "GET"} ${url.pathname}${url.search}`;
      const attempt = (attempts.get(key) || 0) + 1;
      attempts.set(key, attempt);
      const response = await fetch(input, options);
      if (url.pathname.startsWith("/api/") || attempt > 1) return response;
      const headers = new Headers(response.headers);
      headers.set("x-jakh-worker-version", staleWorkerVersion);
      const body = await response.arrayBuffer();
      return new Response(body, { status: response.status, headers });
    };

    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      scope: "site",
      expectedWorkerVersion: FIXTURE_WORKER_VERSION,
      maxCheckAttempts: 3,
      retryDelayMs: 1,
      fetchImpl,
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      logger: quietLogger(),
    });

    assert.equal(summary.failures.length, 0);
    assert.ok(summary.results.every(({ attempts: resultAttempts }) => resultAttempts === 2));
    assert.ok(summary.results.every(({ workerVersionId }) => workerVersionId === FIXTURE_WORKER_VERSION));
  });
});

test("a predecessor sitemap retries its Worker identity before candidate content assertions", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    let sitemapAttempts = 0;
    const fetchImpl = async (input, options) => {
      const url = new URL(input);
      assert.equal(url.searchParams.has("__riddlearabia_monitor"), false);
      if (url.pathname === "/sitemap.xml" && ++sitemapAttempts === 1) {
        return new Response(`<urlset>${PRE_FRIENDSHIP_ARCADE_SITEMAP_PATHS.map(path => `<url><loc>${fixtureOrigin}${path}</loc></url>`).join("")}</urlset>`, {
          headers: { "content-type": "application/xml", "x-jakh-worker-version": "22222222-2222-4222-8222-222222222222" },
        });
      }
      return fetch(input, options);
    };

    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      expectedWorkerVersion: FIXTURE_WORKER_VERSION,
      maxCheckAttempts: 2,
      fetchImpl,
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
    });

    assert.equal(summary.failures.length, 0);
    assert.equal(sitemapAttempts, 2);
    assert.equal(summary.results.find(({ name }) => name === "Site: sitemap")?.attempts, 2);
    assert.equal(summary.results.find(({ name }) => name === "Site: sitemap")?.workerVersionId, FIXTURE_WORKER_VERSION);
  });
});

test("an incomplete sitemap from the expected Worker fails without a propagation retry", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    let sitemapAttempts = 0;
    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      scope: "site",
      expectedWorkerVersion: FIXTURE_WORKER_VERSION,
      maxCheckAttempts: 3,
      throwOnFailure: false,
      fetchImpl: async (input, init) => {
        if (new URL(input).pathname !== "/sitemap.xml") return fetch(input, init);
        sitemapAttempts += 1;
        return new Response(`<urlset>${PRE_FRIENDSHIP_ARCADE_SITEMAP_PATHS.map(path => `<url><loc>${fixtureOrigin}${path}</loc></url>`).join("")}</urlset>`, {
          headers: { "content-type": "application/xml", "x-jakh-worker-version": FIXTURE_WORKER_VERSION },
        });
      },
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      logger: quietLogger(),
    });
    assert.equal(sitemapAttempts, 1);
    assert.match(summary.failures.find(({ name }) => name === "Site: sitemap")?.message || "", /1170 URLs instead of 244/u);
  });
});

test("production monitor fails after one retry when a transient status persists", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    let socialPreviewAttempts = 0;
    const fetchImpl = async (input, options) => {
      if (new URL(input).pathname === "/assets/riddlearabia-og-image.png") {
        socialPreviewAttempts += 1;
        return new Response("temporarily unavailable", { status: 503 });
      }
      return fetch(input, options);
    };

    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      fetchImpl,
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
      throwOnFailure: false,
    });

    assert.equal(socialPreviewAttempts, 2);
    assert.deepEqual(
      summary.failures.find(({ name }) => name === "Site: social preview image"),
      {
        name: "Site: social preview image",
        message: "expected HTTP 200, received 503",
        attempts: 2,
      },
    );
  });
});

test("production monitor does not retry a contract failure", async () => {
  await withFixture({}, async (fixtureOrigin) => {
    let socialPreviewAttempts = 0;
    const fetchImpl = async (input, options) => {
      if (new URL(input).pathname === "/assets/riddlearabia-og-image.png") {
        socialPreviewAttempts += 1;
        return new Response("not a jpeg", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      return fetch(input, options);
    };

    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      fetchImpl,
      timeoutMs: 2_000,
      siteMaxMs: 1_000,
      apiMaxMs: 1_000,
      logger: quietLogger(),
      throwOnFailure: false,
    });

    assert.equal(socialPreviewAttempts, 1);
    assert.match(
      summary.failures.find(({ name }) => name === "Site: social preview image")?.message || "",
      /unexpected Content-Type/u,
    );
  });
});

test("production monitor enforces its response-time budget", async () => {
  await withFixture({ homeDelayMs: 80 }, async (fixtureOrigin) => {
    const summary = await runProductionMonitor({
      siteOrigin: fixtureOrigin,
      apiOrigin: fixtureOrigin,
      timeoutMs: 2_000,
      siteMaxMs: 30,
      apiMaxMs: 1_000,
      logger: quietLogger(),
      throwOnFailure: false,
    });

    const homeFailure = summary.failures.find(({ name }) => name === "Site: Home");
    assert.match(homeFailure?.message || "", /response took \d+ms \(budget 30ms\)/u);
  });
});
