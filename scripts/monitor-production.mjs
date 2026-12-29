import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { loadProductionQuarantine } from "./publication-quarantine.mjs";
import {
  PRESERVED_GAME_SLUGS,
  RIDDLE_ARABIA_GAME_CATALOG,
  RIDDLE_ARABIA_PUZZLE_CATALOG,
  RIDDLE_ARABIA_SEO_PAGES,
} from "./riddlearabia-seo.mjs";
import {
  RENAMED_GAME_ROUTE_REDIRECTS,
  RENAMED_GAME_ROUTES,
  RETIRED_SEO_ROUTE_REDIRECTS,
} from "../site-worker/src/seo-route-migrations.js";
import { RETIRED_TOPIC_REDIRECTS, arabicTopicPath, englishTopicPath } from "../site-worker/src/topic-route-migrations.js";
import { kidsRoutePairs, kidsSearchRoutePairs } from "./generate-kids-pages.mjs";

export const PRIMARY_SITE_ORIGIN = "https://riddlearabia.com";
export const PRIMARY_API_ORIGIN = "https://api.riddlearabia.com";
// Retired domains do not participate in Riddle Arabia's availability contract.
// Explicit legacySiteOrigins remains available for a separately requested check.
export const LEGACY_SITE_ORIGINS = Object.freeze([]);
const DEFAULT_SITE_ORIGIN = PRIMARY_SITE_ORIGIN;
const DEFAULT_API_ORIGIN = PRIMARY_API_ORIGIN;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_SITE_MAX_MS = 5_000;
const DEFAULT_API_MAX_MS = 5_000;
const DISALLOWED_ORIGIN = "https://example.invalid";
const DEFAULT_MAX_CHECK_ATTEMPTS = 2;
const DEFAULT_RETRY_DELAY_MS = 0;
const WORKER_VERSION_ID = /^[0-9A-Za-z][0-9A-Za-z._-]{5,127}$/u;
const RETIRED_SEO_REDIRECT_QUERY = "retired_seo_redirect_probe=riddlearabia";
const RENAMED_GAME_REDIRECT_QUERY = "renamed_game_redirect_probe=riddlearabia";
// Public inventories of earlier releases: 51 topics with 3,825 cards before
// the 2026-10-25 card audit (PR #175) and 3,798 cards after it, then 48 topics
// with 3,704 cards after the topic merges (PR #177) and 3,286 cards after the
// phase-2 content pass (PR #179), then 3,360 cards after the Spacetoon and
// kids-riddles additions (PR #184), then 3,398 cards after the 2026-11-27
// riddle additions (PR #224), before the 2026-12-19 Ramadan riddles.
// Only the exact-version release baseline may still serve one of these
// inventories, and only as a coherent pair.
const PREDECESSOR_INVENTORIES = Object.freeze([
  Object.freeze({ publicQuestions: 3_825, publicCategories: 51 }),
  Object.freeze({ publicQuestions: 3_798, publicCategories: 51 }),
  Object.freeze({ publicQuestions: 3_704, publicCategories: 48 }),
  Object.freeze({ publicQuestions: 3_286, publicCategories: 48 }),
  Object.freeze({ publicQuestions: 3_360, publicCategories: 48 }),
  Object.freeze({ publicQuestions: 3_398, publicCategories: 48 }),
]);
export const PUBLIC_CATEGORY_TOTAL = 48;
const FRIENDSHIP_ARCADE_SLUGS = new Set(["secret-word-impostor", "panic-mode", "friendship-court"]);
const PARTY_GAME_SLUGS = new Set(["most-likely-to", "how-well-do-you-know-me", ...FRIENDSHIP_ARCADE_SLUGS]);
// The expanded bilingual sitemap includes alternate-language links for every
// Kids activity. Bound the full XML response while accommodating that inventory.
const SITEMAP_MAX_BYTES = 1_000_000;

const checkedPublicationQuarantine = loadProductionQuarantine();

export const CONTENT_PUBLICATION_CONTRACT = Object.freeze({
  state: "safety-quarantine-active",
  quarantinedCategories: Object.freeze([...checkedPublicationQuarantine.categorySlugs]),
  quarantinedQuestions: checkedPublicationQuarantine.manifest.totalCards,
  publicQuestions: 3_428,
  manifestSha256: checkedPublicationQuarantine.policySha256,
});

export const API_RELEASE_CONTRACT = Object.freeze({
  service: "jakh-api",
  version: "1.5.0",
  schema: "11",
  targetSchema: "11",
  compatibleSchemas: ["8", "9", "10", "11"],
  features: {
    registration: true,
    accountRecovery: true,
    accountDeletion: true,
    contentStudio: true,
    adminMfa: true,
    agentKeys: true,
    timedSuspensions: true,
  },
  contentPublication: CONTENT_PUBLICATION_CONTRACT,
});

class RetryableCheckError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "RetryableCheckError";
  }
}

export const PRE_NAVIGATION_HTML_ROUTES = [
  { name: "Home", path: "/", marker: "<title>Riddle Arabia", bilingualMarker: 'id="langSelect"' },
  { name: "Mind Lab", path: "/mind-lab", marker: "<title>Mind Lab", bilingualMarker: 'id="langSelect"' },
  { name: "Collections", path: "/collections", marker: "<title>Discover Riddles &amp; Brain Games", bilingualMarker: 'hreflang="ar"' },
  { name: "Riddles", path: "/riddles", marker: "<title>50 Riddles With Answers", baselineMarker: "<title>30 Riddles With Answers", olderBaselineMarkers: ["<title>Riddles With Answers"], bilingualMarker: 'hreflang="ar"' },
  { name: "Arabic riddles", path: "/ar/alghaz/", marker: '<html lang="ar" dir="rtl">', bilingualMarker: 'hreflang="en"' },
  { name: "Brain Games", path: "/brain-games", marker: "<title>Free Brain Games Online", bilingualMarker: 'hreflang="ar"' },
  { name: "Arabic science topic", path: "/ar/topics/science/", marker: '<html lang="ar" dir="rtl">', bilingualMarker: 'hreflang="en"' },
  { name: "About", path: "/about", marker: "<title>About Riddle Arabia", bilingualMarker: 'hreflang="ar"' },
  { name: "Privacy Centre", path: "/privacy", marker: "<title>Privacy Centre", bilingualMarker: "privacy-consent.js" },
  { name: "Game Hub", path: "/play", marker: "<title>Akshifha &amp; Free Browser Games", bilingualMarker: 'id="langSelect"' },
  { name: "Science category", path: "/science", marker: "<title>Science | Riddle Arabia", bilingualMarker: 'id="langSelect"' },
  { name: "Chess", path: "/chess", marker: "<title>Chess — Free Browser Game", bilingualMarker: "game-i18n.js" },
  { name: "Code Breaker", path: "/code-breaker", marker: "<title>Code Breaker Online", baselineMarker: "<title>Mastermind Online", bilingualMarker: "game-i18n.js" },
  { name: "Go", path: "/go", marker: "<title>Go Online", bilingualMarker: "game-i18n.js" },
  { name: "Reversi", path: "/reversi", marker: "<title>Reversi Online", bilingualMarker: "game-i18n.js" },
  { name: "Spy Words", path: "/spy-words", marker: "<title>Spy Words Online", baselineMarker: "<title>Codenames Online", bilingualMarker: "game-i18n.js" },
  { name: "Island Traders", path: "/island-traders", marker: "<title>Island Traders Online", baselineMarker: "<title>Catan Lite Online", bilingualMarker: "game-i18n.js" },
  { name: "Backgammon", path: "/backgammon", marker: "<title>Backgammon — Free Browser Game", bilingualMarker: "game-i18n.js" },
  { name: "Triple Match", path: "/triple-match", marker: "<title>Triple Match Online", baselineMarker: "<title>SET Online", bilingualMarker: "game-i18n.js" },
  { name: "Fireworks", path: "/fireworks", marker: "<title>Fireworks Online", baselineMarker: "<title>Hanabi Online", bilingualMarker: "game-i18n.js" },
  { name: "Alliances", path: "/alliances", marker: "<title>Alliances Online", baselineMarker: "<title>Diplomacy Lite Online", bilingualMarker: "game-i18n.js" },
];

const NAVIGATION_ROUTE_UPDATES = {
  // baselineMarker is the title the immediately preceding release served; olderBaselineMarkers
  // keep earlier exact-version generations (the pre-navigation homepage was titled "Riddle Arabia").
  "/": { marker: "<title>Arabic Riddles With Answers, Trivia &amp; Free Games | Riddle Arabia", baselineMarker: "<title>Arabic Riddles, Trivia &amp; Games | Riddle Arabia", olderBaselineMarkers: ["<title>Riddle Arabia"], bilingualMarker: 'class="language-route-link"' },
  "/mind-lab": { name: "Riddles & Quizzes", marker: "<title>Riddles, Trivia &amp; Quizzes in Arabic &amp; English", baselineMarker: "<title>Riddles &amp; Quizzes", bilingualMarker: 'class="language-route-link"' },
  "/collections": { marker: "<title>Short Riddle &amp; Quiz Collections" },
  "/brain-games": { marker: "<title>Play Free Brain Games", baselineMarker: "<title>Free Brain Games in Arabic &amp; English" },
  "/play": { name: "Games", marker: "<title>Free Arabic &amp; English Puzzle Games", baselineMarker: "<title>Free Arabic Games Online", bilingualMarker: 'class="language-route-link"' },
  "/science": { bilingualMarker: 'class="language-route-link"' },
};

const PRE_CLARITY_PARTY_ARABIC_TITLES = {
  "most-likely-to": "مَن الأكثر احتمالًا؟",
  "how-well-do-you-know-me": "كم تعرفني؟",
  "secret-word-impostor": "المحتال صاحب الكلمة السرية",
  "panic-mode": "وضع الذعر: خمس ثوانٍ",
};

export const PARTY_GAME_HTML_ROUTES = RIDDLE_ARABIA_GAME_CATALOG
  .filter((game) => PARTY_GAME_SLUGS.has(game.slug))
  .flatMap((game) => [
    { name: game.names.en, path: `/${game.slug}`, marker: `<title>${game.names.en}`, ...(game.slug === 'most-likely-to' ? { baselineMarker: '<title>Most Likely To' } : {}), bilingualMarker: 'hreflang="ar"', partyGame: true, friendshipArcade: FRIENDSHIP_ARCADE_SLUGS.has(game.slug) },
    { name: `Arabic ${game.names.en}`, path: `/ar/games/${game.slug}/`, marker: `<title>${game.names.ar}`, ...(PRE_CLARITY_PARTY_ARABIC_TITLES[game.slug] ? { baselineMarker: `<title>${PRE_CLARITY_PARTY_ARABIC_TITLES[game.slug]}` } : {}), bilingualMarker: 'hreflang="en"', partyGame: true, friendshipArcade: FRIENDSHIP_ARCADE_SLUGS.has(game.slug) },
  ]);

export const HTML_ROUTES = [
  ...PRE_NAVIGATION_HTML_ROUTES.map((route) => ({ ...route, ...NAVIGATION_ROUTE_UPDATES[route.path] })),
  { name: "Shuffle Challenge", path: "/daily", marker: "<title>Shuffle Challenge", baselineMarker: "<title>Daily Challenge", bilingualMarker: 'hreflang="ar"' },
  { name: "Arabic Shuffle Challenge", path: "/ar/daily/", marker: "<title>تحدي الخلطة", baselineMarker: "<title>التحدي اليومي", bilingualMarker: 'hreflang="en"' },
  ...PARTY_GAME_HTML_ROUTES,
];

// A domain cutover proves the predecessor before the new brand and curated
// routes exist. Keep the stable entry points and all publication/version checks;
// the candidate must still pass the complete current-site contract after deploy.
const LEGACY_BASELINE_HTML_ROUTES = PRE_NAVIGATION_HTML_ROUTES.filter(({ path }) => (
  !["/riddles", "/ar/alghaz/", "/brain-games"].includes(path)
));

// The sitemap is intentionally a curated surface rather than a generated
// inventory of every runtime category. Keep production monitoring tied to the
// same source-of-truth as the static generator, so an old mass-indexing URL
// cannot quietly return after the cutover.
export const PRE_PUZZLE_SITEMAP_PATHS = Object.freeze([
  "/",
  "/ar/",
  "/mind-lab",
  "/ar/mind-lab/",
  "/collections",
  "/ar/collections/",
  "/play",
  "/ar/play/",
  "/daily",
  "/ar/daily/",
  "/about",
  "/ar/about/",
  "/privacy",
  "/ar/privacy/",
  ...RIDDLE_ARABIA_SEO_PAGES.filter((page) => !page.sitemapGeneration).flatMap((page) => [page.paths.en, page.paths.ar]),
  ...RIDDLE_ARABIA_GAME_CATALOG.filter((game) => !PARTY_GAME_SLUGS.has(game.slug)).flatMap((game) => [
    `/${game.slug}`,
    `/ar/games/${game.slug}/`,
  ]),
  ...PRESERVED_GAME_SLUGS.flatMap((slug) => [
    `/${slug}`,
    `/ar/games/${slug}/`,
  ]),
]);

export const PRE_KIDS_SITEMAP_PATHS = Object.freeze([
  ...PRE_PUZZLE_SITEMAP_PATHS,
  ...RIDDLE_ARABIA_PUZZLE_CATALOG.flatMap((puzzle) => [puzzle.paths.en, puzzle.paths.ar]),
]);

export const PRE_PARTY_SITEMAP_PATHS = Object.freeze([
  ...PRE_KIDS_SITEMAP_PATHS,
  ...kidsRoutePairs().flatMap((page) => [page.en, page.ar]),
]);

// The production predecessor already includes the first two party games. A
// release that introduces the friendship arcade must prove that exact state
// before the new six routes can be deployed.
export const PRE_FRIENDSHIP_ARCADE_SITEMAP_PATHS = Object.freeze([
  ...PRE_PARTY_SITEMAP_PATHS,
  ...PARTY_GAME_HTML_ROUTES.filter((route) => !route.friendshipArcade).map(({ path }) => path),
]);

// Production before the 2026-11 collection expansion lists every route except the
// Math riddles and Hard riddles pairs. A release that introduces them must prove
// that exact predecessor before the four new URLs can be deployed.
export const PRE_COLLECTION_EXPANSION_SITEMAP_PATHS = Object.freeze([
  ...PRE_PARTY_SITEMAP_PATHS,
  ...PARTY_GAME_HTML_ROUTES.map(({ path }) => path),
]);

// Collection pages are added in generations. Each generation's inventory is an
// accepted exact-version release baseline, so a release introducing the next
// generation proves the previous one before the new URLs can be deployed.
export const COLLECTION_GENERATIONS = Object.freeze(["collections-2026-11", "collections-2026-11b", "collections-2026-11c", "collections-2026-11d", "collections-2026-12", "collections-2026-12b"]);

const collectionPathsFor = (generation) => RIDDLE_ARABIA_SEO_PAGES
  .filter((page) => page.sitemapGeneration === generation).flatMap((page) => [page.paths.en, page.paths.ar]);

for (const page of RIDDLE_ARABIA_SEO_PAGES) {
  if (page.sitemapGeneration && !COLLECTION_GENERATIONS.includes(page.sitemapGeneration)) {
    throw new Error(`Unknown sitemapGeneration "${page.sitemapGeneration}" on ${page.key}; add it to COLLECTION_GENERATIONS.`);
  }
}

export const COLLECTION_EXPANSION_SITEMAP_PATHS = Object.freeze(collectionPathsFor(COLLECTION_GENERATIONS[0]));

// Inventories at each generation boundary, oldest first; the last is current.
export const COLLECTION_GENERATION_SITEMAP_PATHS = Object.freeze(COLLECTION_GENERATIONS.reduce((layers, generation) => {
  const previous = layers.length ? layers[layers.length - 1] : PRE_COLLECTION_EXPANSION_SITEMAP_PATHS;
  return [...layers, Object.freeze([...previous, ...collectionPathsFor(generation)])];
}, []));

// Until 28 Dec 2026 the sitemap also listed every single kids activity. The
// collection generations above keep that full inventory, so all of them are now
// predecessors that only an exact-version release baseline may still serve.
export const PRE_KIDS_ACTIVITY_REMOVAL_SITEMAP_PATHS = COLLECTION_GENERATION_SITEMAP_PATHS[COLLECTION_GENERATION_SITEMAP_PATHS.length - 1];
const KIDS_SEARCH_PATHS = new Set(kidsSearchRoutePairs().flatMap((page) => [page.en, page.ar]));
export const KIDS_ACTIVITY_PATHS = Object.freeze(kidsRoutePairs().flatMap((page) => [page.en, page.ar]).filter((path) => !KIDS_SEARCH_PATHS.has(path)));
const KIDS_ACTIVITY_PATH_SET = new Set(KIDS_ACTIVITY_PATHS);
export const INDEXABLE_SITEMAP_PATHS = Object.freeze(PRE_KIDS_ACTIVITY_REMOVAL_SITEMAP_PATHS.filter((path) => !KIDS_ACTIVITY_PATH_SET.has(path)));

export const PRE_NAVIGATION_SITEMAP_PATHS = Object.freeze(
  PRE_PUZZLE_SITEMAP_PATHS.filter((path) => !["/daily", "/ar/daily/"].includes(path)),
);

// Until 2026-10-25 every release served the renamed games at their former
// addresses. Only an exact-version release baseline may still do so; the
// candidate and routine checks require the new addresses and their redirects.
const PRE_RENAME_GAME_PATHS = new Map(RENAMED_GAME_ROUTES.flatMap(({ from, to }) => [
  [to.en, from.en],
  [to.ar, from.ar],
]));

export function preRenameGamePath(pathname) {
  return PRE_RENAME_GAME_PATHS.get(pathname) || pathname;
}

export const PRE_GAME_RENAME_SITEMAP_PATHS = Object.freeze(PRE_KIDS_ACTIVITY_REMOVAL_SITEMAP_PATHS.map(preRenameGamePath));

// An exact-version release baseline may still serve the label from before
// Shuffle Challenge replaced the daily question; candidates need the new one.
const PREDECESSOR_DAILY_LABELS = Object.freeze({ en: "Daily Challenge", ar: "التحدي اليومي" });

// A script marker such as "game-i18n.js" also matches the content-hashed name
// the static build publishes ("/game-i18n.0123456789abcdef.js"), so the
// monitor accepts both the current release and a pre-fingerprint baseline.
export function htmlHasBilingualMarker(html, marker) {
  if (html.includes(marker)) return true;
  const script = /^([a-z0-9-]+)\.js$/u.exec(marker);
  return Boolean(script) && new RegExp(`(?<![A-Za-z0-9_.-])${script[1]}\\.[a-f0-9]{16}\\.js`, "u").test(html);
}

function expectSharedNavigation(html, pathname, { includeKids = true, allowPredecessorDaily = false } = {}) {
  const isAr = pathname.startsWith("/ar/");
  const navs = [...html.matchAll(/<nav\b[^>]*class="[^"]*\bprimary-navigation\b[^"]*"[^>]*>([\s\S]*?)<\/nav>/giu)];
  expect(navs.length === 1, "page must expose exactly one shared primary navigation landmark");
  const links = [...navs[0][1].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/giu)].map(([, attributes, label]) => ({
    ...Object.fromEntries([...attributes.matchAll(/([\w-]+)="([^"]*)"/gu)].map(([, key, value]) => [key, value])),
    label: label.trim(),
  }));
  const expected = [
    ["home", isAr ? "/ar/" : "/", isAr ? "الرئيسية" : "Home"],
    ["library", isAr ? "/ar/mind-lab/" : "/mind-lab", isAr ? "ألغاز واختبارات" : "Riddles &amp; Quizzes"],
    ...(includeKids ? [["kids", isAr ? "/ar/topics/kids-riddles/" : "/kids-riddles", isAr ? "الأطفال" : "Kids"]] : []),
    ["games", isAr ? "/ar/play/" : "/play", isAr ? "الألعاب" : "Games"],
    ["daily", isAr ? "/ar/daily/" : "/daily", isAr ? "تحدي الخلطة" : "Shuffle Challenge"],
  ];
  expect(links.length === expected.length, `primary navigation must contain ${expected.length} destination links`);
  expected.forEach(([key, href, label], index) => {
    const predecessorLabel = allowPredecessorDaily && key === "daily"
      && links[index]?.label === PREDECESSOR_DAILY_LABELS[isAr ? "ar" : "en"];
    expect(links[index]?.["data-nav"] === key && links[index]?.href === href && (links[index]?.label === label || predecessorLabel),
      `primary navigation ${key} destination or label is incorrect`);
  });
  expect(/<a\b[^>]*class="[^"]*\blanguage-route-link\b[^"]*"[^>]*href="[^"]+"[^>]*hreflang="(?:en|ar)"/iu.test(html),
    "page lacks the explicit equivalent-language link");
  expect(/<a\b[^>]*data-site-profile[^>]*href="(?:\/mind-lab|\/ar\/mind-lab\/)\?profile=1"/iu.test(html),
    "page lacks the usable Profile fallback link");
  expect(/<script\b[^>]*src="\/site-navigation(?:\.[a-f0-9]{16})?\.js"/iu.test(html),
    "page lacks the shared navigation runtime");
}

export const UNAUTHENTICATED_API_GET_ROUTES = [
  { name: "profile", path: "/api/user/profile" },
  { name: "privacy preferences", path: "/api/user/privacy" },
  { name: "account export", path: "/api/user/export" },
  { name: "admin overview", path: "/api/admin/overview" },
];

export const QUARANTINED_CATEGORY_SLUGS = CONTENT_PUBLICATION_CONTRACT.quarantinedCategories;

export const QUARANTINED_SITE_ROUTES = Object.freeze(
  [
    ...QUARANTINED_CATEGORY_SLUGS.flatMap((slug) => [
      { name: `${slug} canonical page`, path: `/${slug}` },
      { name: `${slug} legacy HTML page`, path: `/${slug}.html` },
      { name: `${slug} question data`, path: `/data/${slug}.json` },
      { name: `${slug} Arabic page`, path: `/ar/topics/${slug}/` },
      { name: `${slug} Arabic HTML alias`, path: `/ar/topics/${slug}.html` },
    ]),
    { name: "percent-encoded canonical page", path: "/%73urvival" },
    { name: "percent-encoded legacy extension", path: "/survival%2ehtml" },
    { name: "percent-encoded Arabic page", path: "/ar/topics/%73urvival/" },
    { name: "percent-encoded Arabic HTML alias", path: "/ar/topics/survival%2ehtml" },
    { name: "percent-encoded data slug", path: "/data/%73urvival.json" },
    { name: "percent-encoded data extension", path: "/data/survival%2ejson" },
    { name: "data path suffix", path: "/data/survival.json/archive" },
    { name: "encoded data path suffix", path: "/data/survival.json%2farchive" },
    { name: "recursively encoded canonical page", path: "/%2573urvival" },
  ],
);

export function retiredSeoRedirectProbeDefinitions(siteOrigin) {
  if (siteOrigin !== PRIMARY_SITE_ORIGIN) return [];
  return RETIRED_SEO_ROUTE_REDIRECTS.map(({ from, to }) => ({
    name: `Site: retired SEO ${from} direct redirect`,
    url: new URL(`${from}?${RETIRED_SEO_REDIRECT_QUERY}`, siteOrigin).href,
    location: new URL(`${to}?${RETIRED_SEO_REDIRECT_QUERY}`, siteOrigin).href,
  }));
}

// Topics retired by the 2026-10-25 merges redirect to their successor and keep
// a shared card link. Only the current release serves these redirects, so the
// exact-version predecessor baseline is not probed for them.
export function retiredTopicRedirectProbeDefinitions(siteOrigin) {
  if (siteOrigin !== PRIMARY_SITE_ORIGIN) return [];
  return RETIRED_TOPIC_REDIRECTS.flatMap(({ slug, successor }) => {
    const query = `card=${slug}-001&${RETIRED_SEO_REDIRECT_QUERY}`;
    return [
      { from: englishTopicPath(slug), to: englishTopicPath(successor) },
      { from: arabicTopicPath(slug), to: arabicTopicPath(successor) },
    ].map(({ from, to }) => ({
      name: `Site: retired topic ${from} redirect`,
      url: new URL(`${from}?${query}`, siteOrigin).href,
      location: new URL(`${to}?${query}`, siteOrigin).href,
    }));
  });
}

export function renamedGameRedirectProbeDefinitions(siteOrigin) {
  if (siteOrigin !== PRIMARY_SITE_ORIGIN) return [];
  return RENAMED_GAME_ROUTE_REDIRECTS.map(({ from, to }) => ({
    name: `Site: renamed game ${from} direct redirect`,
    url: new URL(`${from}?${RENAMED_GAME_REDIRECT_QUERY}`, siteOrigin).href,
    location: new URL(`${to}?${RENAMED_GAME_REDIRECT_QUERY}`, siteOrigin).href,
  }));
}

function positiveInteger(value, fallback, label) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${label} must be a positive integer`);
  }
  return parsed;
}

function nonNegativeInteger(value, fallback, label) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
  return parsed;
}

function optionalWorkerVersion(value) {
  if (value === undefined || value === "") return null;
  if (!WORKER_VERSION_ID.test(value)) {
    throw new Error("expected Worker version must be a valid version ID");
  }
  return value;
}

function delay(milliseconds) {
  return milliseconds > 0
    ? new Promise((resolve) => setTimeout(resolve, milliseconds))
    : Promise.resolve();
}

function origin(value, label) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be an absolute URL`);
  }
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error(`${label} must not include a path, query, or fragment`);
  }
  return parsed.origin;
}

function legacyOrigins(value, fallback) {
  if (typeof value === "string" && value.trim().toLowerCase() === "none") return [];
  const rawOrigins = value === undefined
    ? fallback
    : Array.isArray(value)
      ? value
      : String(value).split(",");
  const normalized = rawOrigins
    .map((candidate) => String(candidate).trim())
    .filter(Boolean)
    .map((candidate) => origin(candidate, "legacy site origin"));
  return [...new Set(normalized)];
}

// A release baseline may serve any marker a previous exact-version release used.
export function includesPredecessorMarker(route, text) {
  return [route?.baselineMarker, ...(route?.olderBaselineMarkers || [])]
    .some((marker) => typeof marker === "string" && marker.length > 0 && text.includes(marker));
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectStatus(response, status) {
  if (response.status === status) return;
  const message = `expected HTTP ${status}, received ${response.status}`;
  if (response.status === 429 || (response.status >= 500 && response.status <= 599)) {
    throw new RetryableCheckError(message);
  }
  throw new Error(message);
}

function expectContentType(response, pattern) {
  const value = response.headers.get("content-type") || "";
  expect(pattern.test(value), `unexpected Content-Type "${value || "missing"}"`);
}

function expectCors(response, expectedOrigin) {
  expect(
    response.headers.get("access-control-allow-origin") === expectedOrigin,
    `missing Access-Control-Allow-Origin for ${expectedOrigin}`,
  );
  expect(
    response.headers.get("access-control-allow-credentials") === "true",
    "missing Access-Control-Allow-Credentials",
  );
  const vary = (response.headers.get("vary") || "")
    .split(",")
    .map((token) => token.trim().toLowerCase());
  expect(vary.includes("*") || vary.includes("origin"), "Vary does not include Origin");
}

function expectApiSecurityHeaders(response) {
  expect(
    response.headers.get("x-content-type-options") === "nosniff",
    "missing X-Content-Type-Options: nosniff",
  );
  expect(
    response.headers.get("referrer-policy") === "no-referrer",
    "missing Referrer-Policy: no-referrer",
  );
}

function expectApiQuarantine(resource, allowedOrigin) {
  expectStatus(resource.response, 503);
  expectContentType(resource.response, /application\/json/iu);
  expectCors(resource.response, allowedOrigin);
  expectApiSecurityHeaders(resource.response);
  expect(resource.response.headers.get("cache-control") === "no-store", "API quarantine response is cacheable");
  expect(resource.response.headers.get("retry-after") === "86400", "API quarantine Retry-After is missing");
  const payload = parseJson(resource);
  expect(payload.code === "CATEGORY_QUARANTINED", "API quarantine code is missing");
  expect(payload.code !== "BATTLE_CREATE_FAILED", "held Battle request reached room allocation");
}

function decodeBody(buffer) {
  return new TextDecoder().decode(buffer);
}

async function fetchResource(fetchImpl, url, timeoutMs, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = new Headers(options.headers);
  headers.set("user-agent", "jakh-production-monitor/1.0");
  const startedAt = performance.now();

  try {
    const response = await fetchImpl(url, {
      ...options,
      headers,
      redirect: options.redirect || "follow",
      signal: controller.signal,
    });
    const body = await response.arrayBuffer();
    return {
      response,
      body,
      text: decodeBody(body),
      elapsedMs: performance.now() - startedAt,
    };
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new RetryableCheckError(`request timed out after ${timeoutMs}ms`, { cause: error });
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new RetryableCheckError(message, { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(resource) {
  try {
    return JSON.parse(resource.text);
  } catch {
    throw new Error("response is not valid JSON");
  }
}

function assertBudget(resource, maxMs, maxBytes) {
  if (maxBytes) {
    expect(
      resource.body.byteLength <= maxBytes,
      `response is ${resource.body.byteLength} bytes (budget ${maxBytes} bytes)`,
    );
  }
  if (resource.elapsedMs > maxMs) {
    throw new RetryableCheckError(
      `response took ${Math.round(resource.elapsedMs)}ms (budget ${maxMs}ms)`,
    );
  }
}

function formatBytes(bytes) {
  if (bytes < 1_024) return `${bytes} B`;
  return `${(bytes / 1_024).toFixed(1)} KiB`;
}

function loadConfig(options) {
  const env = options.env || process.env;
  const scope = options.scope || env.JAKH_MONITOR_SCOPE || "all";
  if (!new Set(["all", "api", "site", "pages"]).has(scope)) {
    throw new Error("monitor scope must be all, api, site, or pages");
  }
  const siteOrigin = origin(options.siteOrigin || env.JAKH_SITE_ORIGIN || DEFAULT_SITE_ORIGIN, "site origin");
  const apiOrigin = origin(options.apiOrigin || env.JAKH_API_ORIGIN || DEFAULT_API_ORIGIN, "API origin");
  const expectedWorkerVersion = optionalWorkerVersion(
    options.expectedWorkerVersion || env.JAKH_MONITOR_EXPECTED_WORKER_VERSION,
  );
  const siteContract = options.siteContract || env.JAKH_MONITOR_SITE_CONTRACT || "current";
  if (!new Set(["current", "legacy-cutover", "release-baseline"]).has(siteContract)) {
    throw new Error("site contract must be current, legacy-cutover, or release-baseline");
  }
  if (siteContract === "legacy-cutover" && (
    scope !== "site" || siteOrigin !== "https://jakh.net"
    || apiOrigin !== "https://api.jakh.net" || !expectedWorkerVersion
  )) {
    throw new Error("legacy-cutover requires site scope, the legacy site/API origins, and an exact predecessor Worker version");
  }
  if (siteContract === "release-baseline" && (
    scope !== "site" || siteOrigin !== PRIMARY_SITE_ORIGIN
    || apiOrigin !== PRIMARY_API_ORIGIN || !expectedWorkerVersion
  )) {
    throw new Error("release-baseline requires site scope, the production site/API origins, and an exact predecessor Worker version");
  }
  const defaultLegacyOrigins = siteOrigin === PRIMARY_SITE_ORIGIN ? LEGACY_SITE_ORIGINS : [];
  return {
    siteOrigin,
    apiOrigin,
    siteContract,
    legacySiteOrigins: legacyOrigins(
      options.legacySiteOrigins ?? env.JAKH_MONITOR_LEGACY_SITE_ORIGINS,
      defaultLegacyOrigins,
    ),
    timeoutMs: positiveInteger(
      options.timeoutMs ?? env.JAKH_MONITOR_TIMEOUT_MS,
      DEFAULT_TIMEOUT_MS,
      "timeout",
    ),
    siteMaxMs: positiveInteger(
      options.siteMaxMs ?? env.JAKH_SITE_MAX_MS,
      DEFAULT_SITE_MAX_MS,
      "site performance budget",
    ),
    apiMaxMs: positiveInteger(
      options.apiMaxMs ?? env.JAKH_API_MAX_MS,
      DEFAULT_API_MAX_MS,
      "API performance budget",
    ),
    allowCompatibleSchema:
      options.allowCompatibleSchema === true
      || env.JAKH_MONITOR_ALLOW_COMPATIBLE_SCHEMA === "true",
    expectedWorkerVersion,
    maxCheckAttempts: positiveInteger(
      options.maxCheckAttempts ?? env.JAKH_MONITOR_MAX_ATTEMPTS,
      DEFAULT_MAX_CHECK_ATTEMPTS,
      "maximum check attempts",
    ),
    retryDelayMs: nonNegativeInteger(
      options.retryDelayMs ?? env.JAKH_MONITOR_RETRY_DELAY_MS,
      DEFAULT_RETRY_DELAY_MS,
      "retry delay",
    ),
    scope,
  };
}

export async function runProductionMonitor(options = {}) {
  const config = loadConfig(options);
  const legacyBaseline = config.siteContract === "legacy-cutover";
  let navigationLayout = legacyBaseline ? "legacy-cutover" : "current";
  let includeKidsNavigation = true;
  let partyGameInventory = "current";
  let gameRouteInventory = "current";
  let privacyScriptFingerprint = null;
  let privacyScriptPath = null;
  let sitePublicQuestions = CONTENT_PUBLICATION_CONTRACT.publicQuestions;
  let sitePublicCategories = PUBLIC_CATEGORY_TOTAL;
  const sourceFetchImpl = options.fetchImpl || globalThis.fetch;
  // Check the serving Worker before parsing its content contract. During
  // propagation a predecessor can legitimately have a different sitemap or
  // page title; that response must reach the bounded version retry instead
  // of failing the candidate's content assertion first. Content failures from
  // the expected Worker and missing/invalid identities remain strict.
  const fetchImpl = config.expectedWorkerVersion && config.scope !== "pages"
    ? async (input, init) => {
      const response = await sourceFetchImpl(input, init);
      const url = new URL(input);
      if (url.origin === config.siteOrigin && !url.pathname.startsWith("/api/")) {
        const workerVersionId = response.headers.get("x-jakh-worker-version");
        if (WORKER_VERSION_ID.test(workerVersionId || "") && workerVersionId !== config.expectedWorkerVersion) {
          // The retry does not consume this response; release its stream.
          await response.body?.cancel();
          throw new RetryableCheckError(
            `served Worker ${workerVersionId}, expected ${config.expectedWorkerVersion}`,
          );
        }
      }
      return response;
    }
    : sourceFetchImpl;
  const logger = options.logger || console;
  const results = [];
  const failures = [];

  async function check(name, run) {
    const checkScope = name.startsWith("API") ? "api" : "site";
    const selectedScope = config.scope === "pages" ? "site" : config.scope;
    if (selectedScope !== "all" && selectedScope !== checkScope) return;
    for (let attempt = 1; attempt <= config.maxCheckAttempts; attempt += 1) {
      try {
        const resource = await run();
        if (config.scope === "pages" && checkScope === "site") {
          expect(
            resource.response.headers.get("x-jakh-site-version") === null,
            "legacy Pages probe unexpectedly reached the jakh-site Worker",
          );
          expect(
            resource.response.headers.get("x-jakh-worker-version") === null,
            "legacy Pages probe unexpectedly received a Worker runtime identity",
          );
        }
        const headerWorkerVersionId = resource.response.headers.get("x-jakh-worker-version");
        if (checkScope === "api") {
          expect(WORKER_VERSION_ID.test(headerWorkerVersionId || ""), "API response lacks a valid Worker version ID");
          if (resource.workerVersionId) {
            expect(resource.workerVersionId === headerWorkerVersionId, "API response body and header Worker versions differ");
          }
        }
        const workerVersionId = resource.workerVersionId || headerWorkerVersionId || null;
        if (checkScope === "site" && config.scope !== "pages") {
          expect(WORKER_VERSION_ID.test(workerVersionId || ""), "site response lacks a valid Worker version ID");
        }
        if (
          config.scope !== "pages"
          && config.expectedWorkerVersion
          && workerVersionId !== config.expectedWorkerVersion
        ) {
          throw new RetryableCheckError(
            `served Worker ${workerVersionId || "missing"}, expected ${config.expectedWorkerVersion}`,
          );
        }
        results.push({
          name,
          status: resource.response.status,
          elapsedMs: resource.elapsedMs,
          bytes: resource.body.byteLength,
          attempts: attempt,
          workerVersionId,
          ...(Number.isInteger(resource.publicQuestions) ? { publicQuestions: resource.publicQuestions } : {}),
        });
        return;
      } catch (error) {
        if (error instanceof RetryableCheckError && attempt < config.maxCheckAttempts) {
          await delay(config.retryDelayMs);
          continue;
        }
        failures.push({
          name,
          message: error instanceof Error ? error.message : String(error),
          attempts: attempt,
        });
        return;
      }
    }
  }

  if (config.siteContract === "release-baseline") {
    await check("Site: version-bound navigation baseline", async () => {
      const resource = await fetchResource(fetchImpl, new URL("/", config.siteOrigin), config.timeoutMs);
      expectStatus(resource.response, 200);
      expectContentType(resource.response, /^text\/html\b/iu);
      expect(
        resource.text.includes(NAVIGATION_ROUTE_UPDATES["/"].marker)
          || includesPredecessorMarker(NAVIGATION_ROUTE_UPDATES["/"], resource.text),
        "baseline homepage is not Riddle Arabia",
      );
      if (resource.text.includes('class="primary-navigation"')) {
        // Only the exact-version baseline can establish the previous four-link
        // navigation. Every remaining HTML probe must use that same generation.
        const navigation = resource.text.match(/<nav\b[^>]*class="primary-navigation"[^>]*>([\s\S]*?)<\/nav>/iu)?.[1] || "";
        includeKidsNavigation = /\bdata-nav="kids"/u.test(navigation);
        expectSharedNavigation(resource.text, "/", { includeKids: includeKidsNavigation, allowPredecessorDaily: true });
        navigationLayout = "current";
      } else {
        expect(resource.text.includes('id="langSelect"'), "unrecognized predecessor navigation");
        navigationLayout = "pre-navigation";
      }
      assertBudget(resource, config.siteMaxMs, 150_000);
      return resource;
    });
  }
  await check("Site: sitemap", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/sitemap.xml", config.siteOrigin),
      config.timeoutMs,
    );
    expectStatus(resource.response, 200);
    expectContentType(resource.response, /(?:application|text)\/xml/iu);
    const urls = [...resource.text.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((match) => match[1]);
    // A predecessor from before the 2026-10-25 game renames lists every former
    // game address and none of the new ones. Only the exact-version baseline
    // (or the superseded legacy cutover) may be such a predecessor; its known
    // inventories are then compared in their former spelling. A mix of old and
    // new addresses matches no inventory and fails.
    const preRenameGameInventory = (config.siteContract === "release-baseline" || legacyBaseline)
      && [...PRE_RENAME_GAME_PATHS.values()].every((pathname) => urls.includes(new URL(pathname, config.siteOrigin).href))
      && [...PRE_RENAME_GAME_PATHS.keys()].every((pathname) => !urls.includes(new URL(pathname, config.siteOrigin).href));
    const inventoryPaths = (paths) => (preRenameGameInventory ? paths.map(preRenameGamePath) : paths);
    // Only the exact-version predecessor gate may use a complete earlier
    // inventory. Candidate/routine checks require all game and kids URLs;
    // partial rollouts and different same-size sitemaps are never valid baselines.
    // check() also verifies this response's Worker identity before it can pass.
    const predecessorUrls = inventoryPaths(PRE_PUZZLE_SITEMAP_PATHS).map((pathname) => new URL(pathname, config.siteOrigin).href);
    const isPuzzlePredecessor = config.siteContract === "release-baseline"
      && navigationLayout === "current"
      && urls.length === predecessorUrls.length
      && predecessorUrls.every((url) => urls.includes(url));
    const prePartyUrls = inventoryPaths(PRE_PARTY_SITEMAP_PATHS).map((pathname) => new URL(pathname, config.siteOrigin).href);
    const isPartyPredecessor = config.siteContract === "release-baseline"
      && navigationLayout === "current" && includeKidsNavigation
      && urls.length === prePartyUrls.length
      && prePartyUrls.every((url) => urls.includes(url));
    const preFriendshipArcadeUrls = inventoryPaths(PRE_FRIENDSHIP_ARCADE_SITEMAP_PATHS).map((pathname) => new URL(pathname, config.siteOrigin).href);
    const isFriendshipArcadePredecessor = config.siteContract === "release-baseline"
      && navigationLayout === "current" && includeKidsNavigation
      && urls.length === preFriendshipArcadeUrls.length
      && preFriendshipArcadeUrls.every((url) => urls.includes(url));
    // Every collection generation (or the inventory just before the first) still
    // listed the kids activities, so each is an exact-version predecessor.
    const collectionPredecessorPaths = config.siteContract === "release-baseline" && navigationLayout === "current" && includeKidsNavigation
      ? [PRE_COLLECTION_EXPANSION_SITEMAP_PATHS, ...COLLECTION_GENERATION_SITEMAP_PATHS].find((paths) => {
        const layerUrls = inventoryPaths(paths).map((pathname) => new URL(pathname, config.siteOrigin).href);
        return urls.length === layerUrls.length && layerUrls.every((url) => urls.includes(url));
      }) || null
      : null;
    const isCollectionExpansionPredecessor = collectionPredecessorPaths !== null;
    const expectedPaths = navigationLayout === "pre-navigation" ? PRE_NAVIGATION_SITEMAP_PATHS
      : isPuzzlePredecessor ? PRE_PUZZLE_SITEMAP_PATHS
        : isPartyPredecessor ? PRE_PARTY_SITEMAP_PATHS
          : isFriendshipArcadePredecessor ? PRE_FRIENDSHIP_ARCADE_SITEMAP_PATHS
            : isCollectionExpansionPredecessor ? collectionPredecessorPaths
              : !includeKidsNavigation ? PRE_KIDS_SITEMAP_PATHS : INDEXABLE_SITEMAP_PATHS;
    const expectedUrls = inventoryPaths(expectedPaths).map((pathname) => new URL(pathname, config.siteOrigin).href);
    if (legacyBaseline) {
      expect(urls.length > 0, "baseline sitemap is empty");
      expect(urls.includes(`${config.siteOrigin}/`), "baseline sitemap is missing the homepage");
    } else {
      expect(urls.length === expectedUrls.length, `sitemap contains ${urls.length} URLs instead of ${expectedUrls.length}`);
    }
    expect(new Set(urls).size === urls.length, "sitemap repeats a URL");
    expect(
      urls.every((url) => new URL(url).origin === config.siteOrigin),
      "sitemap contains a URL outside the monitored primary site origin",
    );
    expect(!urls.some((url) => /\.html(?:$|[?#])/u.test(url)), "sitemap contains a .html URL");
    if (!legacyBaseline) {
      expect(
        expectedUrls.every((url) => urls.includes(url)),
        "sitemap is missing one or more focused Riddle Arabia routes",
      );
    }
    expect(
      QUARANTINED_CATEGORY_SLUGS.every((slug) => (
        !urls.some((url) => {
          const pathname = new URL(url).pathname.toLowerCase();
          return pathname === `/${slug}`
            || pathname === `/${slug}.html`
            || pathname.startsWith(`/${slug}/`)
            || pathname === `/ar/topics/${slug}`
            || pathname.startsWith(`/ar/topics/${slug}/`);
        })
      )),
      "sitemap exposes a quarantined route",
    );
    // This is set only by an exact recognized inventory; failures still block
    // the report and every response remains bound to the requested Worker.
    partyGameInventory = legacyBaseline || expectedPaths === PRE_PARTY_SITEMAP_PATHS ? "none"
      : expectedPaths === PRE_FRIENDSHIP_ARCADE_SITEMAP_PATHS ? "pre-friendship-arcade" : "current";
    gameRouteInventory = preRenameGameInventory ? "pre-rename" : "current";
    assertBudget(resource, config.siteMaxMs, SITEMAP_MAX_BYTES);
    return resource;
  });

  const htmlRoutes = (legacyBaseline ? LEGACY_BASELINE_HTML_ROUTES
    : navigationLayout === "pre-navigation" ? PRE_NAVIGATION_HTML_ROUTES
      : HTML_ROUTES.filter((route) => !route.partyGame
        || partyGameInventory === "current"
        || (partyGameInventory === "pre-friendship-arcade" && !route.friendshipArcade)))
    .map((route) => (gameRouteInventory === "pre-rename" ? { ...route, path: preRenameGamePath(route.path) } : route));
  await Promise.all(htmlRoutes.map((route) =>
    check(`Site: ${route.name}`, async () => {
      const resource = await fetchResource(
        fetchImpl,
        new URL(route.path, config.siteOrigin),
        config.timeoutMs,
      );
      expectStatus(resource.response, 200);
      expectContentType(resource.response, /^text\/html\b/iu);
      if (legacyBaseline) {
        expect(/<title>[^<\r\n]+<\/title>/iu.test(resource.text), "baseline HTML lacks a nonempty page title");
      } else {
        // An exact-version release baseline may still serve the previous SEO
        // copy. Candidate and routine checks must require the current marker.
        const predecessorMarkerMatches = config.siteContract === "release-baseline"
          && includesPredecessorMarker(route, resource.text);
        expect(resource.text.includes(route.marker) || predecessorMarkerMatches, `missing page marker "${route.marker}"`);
      }
      if (route.bilingualMarker === "privacy-consent.js") {
        const script = resource.text.replace(/<!--[\s\S]*?-->/gu, "").match(
          /<script\b[^>]*\ssrc=["'](\/privacy-consent(?:\.([a-f0-9]{16}))?\.js(?:\?[^"'<>]*)?)["'][^>]*>/u,
        );
        expect(Boolean(script), `missing bilingual marker "${route.bilingualMarker}"`);
        privacyScriptPath = script[1];
        privacyScriptFingerprint = script[2] || null;
      } else {
        expect(htmlHasBilingualMarker(resource.text, route.bilingualMarker), `missing bilingual marker "${route.bilingualMarker}"`);
      }
      if (navigationLayout === "current") {
        expectSharedNavigation(resource.text, route.path, {
          includeKids: includeKidsNavigation,
          allowPredecessorDaily: config.siteContract === "release-baseline",
        });
      }
      if (navigationLayout === "pre-navigation") {
        expect(!/class="[^"]*\bprimary-navigation\b/iu.test(resource.text),
          "predecessor pages must use one coherent pre-navigation contract");
      }
      if (route.path === "/science" && !legacyBaseline) {
        expect(
          /<body\b[^>]*\bdata-page="category"/iu.test(resource.text),
          "science must retain the functional category application shell",
        );
        expect(
          /<body\b[^>]*\bdata-category="science"/iu.test(resource.text),
          "science category shell is not bound to the science dataset",
        );
        expect(resource.text.includes('id="cardGrid"'), "science category shell is missing its runtime card mount");
        expect(
          !/<article\b[^>]*class="[^"]*(?:riddle-card|seo-qa-card)/iu.test(resource.text),
          "science retains legacy static SEO card markup instead of the functional shell",
        );
      }
      assertBudget(resource, config.siteMaxMs, 150_000);
      return resource;
    }),
  ));

  const legacyRedirectQuery = "legacy_redirect_probe=riddlearabia";
  await Promise.all(config.legacySiteOrigins.map((legacyOrigin) =>
    check(`Site: legacy ${new URL(legacyOrigin).hostname} direct redirect`, async () => {
      const expectedTarget = new URL(`/science?${legacyRedirectQuery}`, config.siteOrigin).href;
      const resource = await fetchResource(
        fetchImpl,
        new URL(`/science?${legacyRedirectQuery}`, legacyOrigin),
        config.timeoutMs,
        { redirect: "manual" },
      );
      expectStatus(resource.response, 301);
      expect(
        resource.response.headers.get("location") === expectedTarget,
        `legacy redirect target is ${resource.response.headers.get("location") || "missing"}, expected ${expectedTarget}`,
      );
      assertBudget(resource, config.siteMaxMs, 10_000);
      return resource;
    }),
  ));

  await Promise.all(retiredSeoRedirectProbeDefinitions(config.siteOrigin).map((definition) =>
    check(definition.name, async () => {
      const resource = await fetchResource(
        fetchImpl,
        definition.url,
        config.timeoutMs,
        { redirect: "manual" },
      );
      expectStatus(resource.response, 301);
      expect(
        resource.response.headers.get("location") === definition.location,
        `retired SEO redirect target is ${resource.response.headers.get("location") || "missing"}, expected ${definition.location}`,
      );
      expect(
        /max-age=86400/iu.test(resource.response.headers.get("cache-control") || ""),
        "retired SEO redirect must be cacheable as a permanent redirect",
      );
      assertBudget(resource, config.siteMaxMs, 10_000);
      return resource;
    }),
  ));

  // A pre-rename baseline still serves the former game pages, so only a
  // release with the new addresses can prove the one-hop redirects.
  const renamedGameRedirectProbes = gameRouteInventory === "current"
    ? renamedGameRedirectProbeDefinitions(config.siteOrigin)
    : [];
  await Promise.all(renamedGameRedirectProbes.map((definition) =>
    check(definition.name, async () => {
      const resource = await fetchResource(
        fetchImpl,
        definition.url,
        config.timeoutMs,
        { redirect: "manual" },
      );
      expectStatus(resource.response, 301);
      expect(
        resource.response.headers.get("location") === definition.location,
        `renamed game redirect target is ${resource.response.headers.get("location") || "missing"}, expected ${definition.location}`,
      );
      expect(
        /max-age=86400/iu.test(resource.response.headers.get("cache-control") || ""),
        "renamed game redirect must be cacheable as a permanent redirect",
      );
      assertBudget(resource, config.siteMaxMs, 10_000);
      return resource;
    }),
  ));

  // Topics retired by the 2026-10-25 merges: only the current release serves
  // their redirects, so the predecessor baseline is not probed for them.
  const retiredTopicProbes = config.siteContract === "current" ? retiredTopicRedirectProbeDefinitions(config.siteOrigin) : [];
  await Promise.all(retiredTopicProbes.map((definition) =>
    check(definition.name, async () => {
      const resource = await fetchResource(
        fetchImpl,
        definition.url,
        config.timeoutMs,
        { redirect: "manual" },
      );
      expectStatus(resource.response, 301);
      expect(
        resource.response.headers.get("location") === definition.location,
        `retired topic redirect target is ${resource.response.headers.get("location") || "missing"}, expected ${definition.location}`,
      );
      expect(
        /max-age=86400/iu.test(resource.response.headers.get("cache-control") || ""),
        "retired topic redirect must be cacheable as a permanent redirect",
      );
      assertBudget(resource, config.siteMaxMs, 10_000);
      return resource;
    }),
  ));

  await check("Site: catalog data", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/data/catalog.json", config.siteOrigin),
      config.timeoutMs,
    );
    expectStatus(resource.response, 200);
    expectContentType(resource.response, /application\/json/iu);
    const catalog = parseJson(resource);
    expect(Array.isArray(catalog.categories), "catalog categories is not an array");
    expect(
      catalog.categories.every((category) => typeof category?.slug === "string" && category.slug),
      "catalog contains a category without a slug",
    );
    const categorySlugs = new Set(catalog.categories.map((category) => category.slug));
    expect(
      QUARANTINED_CATEGORY_SLUGS.every((slug) => !categorySlugs.has(slug)),
      "catalog exposes a quarantined category",
    );
    // The exact-version production baseline may still serve a pre-merge corpus.
    // Establish its one accepted inventory here; all other discovery indexes
    // must agree. Current, Pages and legacy-cutover contracts remain unchanged.
    const publicQuestions = catalog.site?.totalQuestions;
    const publicCategories = catalog.categories.length;
    const isCurrentInventory = publicQuestions === CONTENT_PUBLICATION_CONTRACT.publicQuestions
      && publicCategories === PUBLIC_CATEGORY_TOTAL;
    const isPredecessorInventory = config.siteContract === "release-baseline"
      && PREDECESSOR_INVENTORIES.some((inventory) => (
        inventory.publicQuestions === publicQuestions && inventory.publicCategories === publicCategories
      ));
    const predecessorNote = config.siteContract === "release-baseline"
      ? ` or a known predecessor (${PREDECESSOR_INVENTORIES.map((inventory) => `${inventory.publicCategories}/${inventory.publicQuestions}`).join(", ")})`
      : "";
    expect(
      isCurrentInventory || isPredecessorInventory,
      `catalog serves ${publicCategories} categories and ${publicQuestions} public questions, not ${PUBLIC_CATEGORY_TOTAL}/${CONTENT_PUBLICATION_CONTRACT.publicQuestions}${predecessorNote}`,
    );
    expect(
      catalog.site?.publication === undefined,
      "catalog exposes internal publication governance metadata",
    );
    expect(
      catalog.categories.every((category) => !Object.hasOwn(category, "reviewedQuestionCount")),
      "catalog exposes reviewer metrics",
    );
    assertBudget(resource, config.siteMaxMs, 150_000);
    sitePublicQuestions = publicQuestions;
    sitePublicCategories = publicCategories;
    resource.publicQuestions = publicQuestions;
    return resource;
  });

  await Promise.all(QUARANTINED_SITE_ROUTES.map((route) =>
    check(`Site quarantine: ${route.name}`, async () => {
      const resource = await fetchResource(
        fetchImpl,
        new URL(route.path, config.siteOrigin),
        config.timeoutMs,
      );
      if (config.scope === "pages") {
        expectStatus(resource.response, 404);
        expectContentType(resource.response, /^text\/html\b/iu);
        expect(
          [...checkedPublicationQuarantine.cardIds].every((cardId) => !resource.text.includes(cardId)),
          "Pages 404 body exposes a quarantined card",
        );
        expect(
          [...checkedPublicationQuarantine.categorySlugs].every((slug) => (
            !new RegExp(`(?:href|src)=["'][^"']*(?:/|%2f)${slug}(?:[/.?%#"']|$)`, "iu").test(resource.text)
          )),
          "Pages 404 body links to a quarantined category",
        );
      } else {
        expectStatus(resource.response, 410);
        // Held pages are a small bilingual HTML notice; held data files stay plain text.
        expectContentType(resource.response, /^text\/(?:plain|html)\b/iu);
        expect(
          /^no-store(?:, no-transform)?$/u.test(resource.response.headers.get("cache-control") || ""),
          "quarantine response is cacheable",
        );
        expect(
          [...checkedPublicationQuarantine.cardIds].every((cardId) => !resource.text.includes(cardId))
            && [...checkedPublicationQuarantine.categorySlugs].every((slug) => !resource.text.toLowerCase().includes(slug)),
          "quarantine response names a held card or category",
        );
        expect(
          resource.response.headers.get("x-jakh-content-quarantine") === "active",
          "quarantine marker header is missing",
        );
        const robots = (resource.response.headers.get("x-robots-tag") || "").toLowerCase();
        for (const directive of ["noindex", "nofollow", "noarchive", "nosnippet"]) {
          expect(robots.includes(directive), `quarantine robots policy is missing ${directive}`);
        }
        expect(
          resource.response.headers.get("clear-site-data") === '"cache"',
          "quarantine response does not clear browser caches",
        );
      }
      assertBudget(resource, config.siteMaxMs, 10_000);
      return resource;
    }),
  ));

  await check("Site: public card index", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/data/card-index.json", config.siteOrigin),
      config.timeoutMs,
    );
    expectStatus(resource.response, 200);
    expectContentType(resource.response, /application\/json/iu);
    const index = parseJson(resource);
    expect(index && typeof index === "object" && !Array.isArray(index), "card index is not an object");
    expect(Object.keys(index).length === sitePublicQuestions, `card index contains ${Object.keys(index).length} cards instead of ${sitePublicQuestions}`);
    expect(
      checkedPublicationQuarantine.cardIds.size > 0
        && [...checkedPublicationQuarantine.cardIds].every((cardId) => !Object.hasOwn(index, cardId)),
      "card index exposes a quarantined card",
    );
    assertBudget(resource, config.siteMaxMs, 300_000);
    resource.publicQuestions = sitePublicQuestions;
    return resource;
  });

  for (const language of ["en", "ar"]) {
    await check(`Site: ${language} public search index`, async () => {
      const resource = await fetchResource(
        fetchImpl,
        new URL(`/data/search-index.${language}.json`, config.siteOrigin),
        config.timeoutMs,
      );
      expectStatus(resource.response, 200);
      expectContentType(resource.response, /application\/json/iu);
      const shard = parseJson(resource);
      expect(shard.language === language, `${language} search language marker is invalid`);
      expect(shard.total === sitePublicQuestions, `${language} search total is not ${sitePublicQuestions}`);
      expect(Array.isArray(shard.categories) && shard.categories.length === sitePublicCategories, `${language} search categories are not ${sitePublicCategories}`);
      expect(Array.isArray(shard.cards) && shard.cards.length === sitePublicQuestions, `${language} search cards are not ${sitePublicQuestions}`);
      expect(
        shard.cards.every((row) => Array.isArray(row) && !checkedPublicationQuarantine.cardIds.has(row[1])),
        `${language} search exposes a quarantined card`,
      );
      assertBudget(resource, config.siteMaxMs, 800_000);
      resource.publicQuestions = sitePublicQuestions;
      return resource;
    });
  }

  await check("Site: web manifest", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/manifest.webmanifest", config.siteOrigin),
      config.timeoutMs,
    );
    expectStatus(resource.response, 200);
    expectContentType(resource.response, /(?:application\/manifest\+json|application\/json)/iu);
    const manifest = parseJson(resource);
    if (legacyBaseline) {
      expect(typeof manifest.name === "string" && manifest.name.trim().length > 0, "baseline manifest name is empty");
    } else {
      expect(manifest.name === "Riddle Arabia", "manifest name is not Riddle Arabia");
    }
    expect(manifest.start_url === "/", "manifest start_url is not /");
    expect(Array.isArray(manifest.icons) && manifest.icons.length >= 2, "manifest icons are incomplete");
    assertBudget(resource, config.siteMaxMs, 20_000);
    return resource;
  });

  await check("Site: security contact", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/.well-known/security.txt", config.siteOrigin),
      config.timeoutMs,
    );
    expectStatus(resource.response, 200);
    expectContentType(resource.response, /^text\/plain\b/iu);
    expect(
      resource.text.includes("Contact: https://github.com/jame17291-sys/jakh.net/security/advisories/new"),
      "security.txt is missing the vulnerability-reporting contact",
    );
    expect(
      resource.text.includes(`Canonical: ${config.siteOrigin}/.well-known/security.txt`),
      "security.txt is missing its canonical URL",
    );
    expect(/^Expires: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/mu.test(resource.text),
      "security.txt is missing a valid UTC expiry");
    assertBudget(resource, config.siteMaxMs, 10_000);
    return resource;
  });

  await check("Site: social preview image", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL(legacyBaseline ? "/assets/og-image.jpg" : "/assets/riddlearabia-og-image.png", config.siteOrigin),
      config.timeoutMs,
    );
    expectStatus(resource.response, 200);
    expectContentType(resource.response, legacyBaseline ? /^image\/jpeg\b/iu : /^image\/png\b/iu);
    const signature = new Uint8Array(resource.body.slice(0, 8));
    if (legacyBaseline) {
      expect(signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff,
        "baseline social preview image does not have a JPEG signature");
    } else {
      expect(
        signature[0] === 0x89 && signature[1] === 0x50 && signature[2] === 0x4e && signature[3] === 0x47
          && signature[4] === 0x0d && signature[5] === 0x0a && signature[6] === 0x1a && signature[7] === 0x0a,
        "social preview image does not have a PNG signature",
      );
    }
    assertBudget(resource, config.siteMaxMs, 400_000);
    return resource;
  });

  const assetChecks = [
    ...(navigationLayout === "current" ? [{
      name: "Shared navigation", path: "/site-navigation.js",
      type: /(?:text|application)\/javascript/iu, marker: "primary-navigation", maxBytes: 10_000,
    }] : []),
    {
      name: "JavaScript",
      path: "/app.js",
      type: /(?:text|application)\/javascript/iu,
      marker: config.apiOrigin,
      maxBytes: 350_000,
    },
    {
      name: "Static page translations",
      path: "/site-i18n.js",
      type: /(?:text|application)\/javascript/iu,
      marker: "window.JakhI18n",
      maxBytes: 50_000,
    },
    {
      name: "Game translations",
      path: "/game-i18n.js",
      type: /(?:text|application)\/javascript/iu,
      marker: "window.JakhGameI18n",
      maxBytes: 50_000,
    },
    {
      name: "Privacy consent controls",
      path: "/privacy-consent.js",
      type: /(?:text|application)\/javascript/iu,
      marker: "window.JakhPrivacy",
      maxBytes: 30_000,
    },
    {
      name: "CSS",
      path: "/styles.css",
      type: /^text\/css\b/iu,
      marker: ":root",
      maxBytes: 250_000,
    },
    {
      name: "Service worker",
      path: "/sw.js",
      type: /(?:text|application)\/javascript/iu,
      marker: "self.addEventListener('fetch'",
      maxBytes: 50_000,
    },
  ];

  await Promise.all(assetChecks.map((asset) =>
    check(`Site: ${asset.name}`, async () => {
      const resource = await fetchResource(
        fetchImpl,
        new URL(asset.path === "/privacy-consent.js" ? privacyScriptPath || asset.path : asset.path, config.siteOrigin),
        config.timeoutMs,
      );
      expectStatus(resource.response, 200);
      expectContentType(resource.response, asset.type);
      expect(resource.text.includes(asset.marker), `missing asset marker "${asset.marker}"`);
      if (asset.path === "/privacy-consent.js" && privacyScriptFingerprint) {
        expect(createHash("sha256").update(Buffer.from(resource.body)).digest("hex").startsWith(privacyScriptFingerprint),
          "privacy controls fingerprint does not match the served script bytes");
      }
      assertBudget(resource, config.siteMaxMs, asset.maxBytes);
      return resource;
    }),
  ));

  await check("Site: custom 404", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/__jakh-production-monitor-missing__.html", config.siteOrigin),
      config.timeoutMs,
    );
    expectStatus(resource.response, 404);
    expectContentType(resource.response, /^text\/html\b/iu);
    expect(resource.text.includes("<title>Page Not Found"), "custom 404 page marker is missing");
    assertBudget(resource, config.siteMaxMs, 150_000);
    return resource;
  });

  await check("API: health and allowed CORS", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/api/health", config.apiOrigin),
      config.timeoutMs,
      { headers: { origin: config.siteOrigin } },
    );
    expectStatus(resource.response, 200);
    expectContentType(resource.response, /application\/json/iu);
    expectCors(resource.response, config.siteOrigin);
    expectApiSecurityHeaders(resource.response);
    expect(resource.response.headers.get("cache-control") === "no-store", "health response is cacheable");
    const health = parseJson(resource);
    expect(health.ok === true, "health response is not ok");
    expect(WORKER_VERSION_ID.test(health.workerVersionId || ""), "API health lacks a valid Worker version ID");
    expect(
      resource.response.headers.get("x-jakh-worker-version") === health.workerVersionId,
      "API health body and response header identify different Worker versions",
    );
    resource.workerVersionId = health.workerVersionId;
    expect(
      health.service === API_RELEASE_CONTRACT.service,
      `unexpected API service "${health.service || "missing"}"`,
    );
    expect(
      health.version === API_RELEASE_CONTRACT.version,
      `unexpected API version "${health.version || "missing"}"`,
    );
    const schemaIsAllowed = config.allowCompatibleSchema
      ? API_RELEASE_CONTRACT.compatibleSchemas.includes(health.schema)
      : health.schema === API_RELEASE_CONTRACT.schema;
    expect(schemaIsAllowed, `unexpected API schema "${health.schema || "missing"}"`);
    expect(
      health.targetSchema === API_RELEASE_CONTRACT.targetSchema,
      `unexpected API target schema "${health.targetSchema || "missing"}"`,
    );
    expect(
      Array.isArray(health.compatibleSchemas)
        && health.compatibleSchemas.length === API_RELEASE_CONTRACT.compatibleSchemas.length
        && health.compatibleSchemas.every(
          (schema, index) => schema === API_RELEASE_CONTRACT.compatibleSchemas[index],
        ),
      "unexpected API compatible schema contract",
    );
    const schemaNumber = Number(health.schema);
    const expectedFeatures = config.allowCompatibleSchema
      ? {
          registration: schemaNumber >= 7,
          accountRecovery: schemaNumber >= 7,
          accountDeletion: schemaNumber >= 8,
          contentStudio: schemaNumber >= 9,
          adminMfa: schemaNumber >= 10,
          agentKeys: schemaNumber >= 11,
          timedSuspensions: schemaNumber >= 11,
        }
      : API_RELEASE_CONTRACT.features;
    expect(
      health.features
        && Object.entries(expectedFeatures).every(
          ([feature, ready]) => health.features[feature] === ready,
        ),
      config.allowCompatibleSchema
        ? "API feature readiness is inconsistent with its actual schema"
        : "one or more final-schema API features are not ready",
    );
    const publication = health.contentPublication;
    expect(publication?.state === CONTENT_PUBLICATION_CONTRACT.state, "API content quarantine is not active");
    expect(
      publication.quarantinedQuestions === CONTENT_PUBLICATION_CONTRACT.quarantinedQuestions
        && publication.publicQuestions === CONTENT_PUBLICATION_CONTRACT.publicQuestions
        && publication.manifestSha256 === CONTENT_PUBLICATION_CONTRACT.manifestSha256,
      "API content quarantine totals or policy digest differ from the release source",
    );
    const actualQuarantinedCategories = Array.isArray(publication.quarantinedCategories)
      ? [...publication.quarantinedCategories].sort()
      : [];
    const expectedQuarantinedCategories = [...CONTENT_PUBLICATION_CONTRACT.quarantinedCategories].sort();
    expect(
      actualQuarantinedCategories.length === expectedQuarantinedCategories.length
        && actualQuarantinedCategories.every(
          (slug, index) => slug === expectedQuarantinedCategories[index],
        ),
      "API quarantined categories differ from the release source",
    );
    assertBudget(resource, config.apiMaxMs, 20_000);
    return resource;
  });

  await check("API: leaderboard", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/api/leaderboard", config.apiOrigin),
      config.timeoutMs,
      { headers: { origin: config.siteOrigin } },
    );
    expectStatus(resource.response, 200);
    expectContentType(resource.response, /application\/json/iu);
    expectCors(resource.response, config.siteOrigin);
    expectApiSecurityHeaders(resource.response);
    const payload = parseJson(resource);
    expect(payload.status === "active", "server-checked public rankings are not active");
    expect(payload.scoreType === "server-checked", "leaderboard score type is not server checked");
    expect(payload.serverChecked === true, "leaderboard does not declare server-side answer checking");
    expect(payload.proctored === false, "leaderboard must not claim proctoring");
    expect(
      typeof payload.automationDisclaimer === "string" && payload.automationDisclaimer.trim().length > 0,
      "leaderboard is missing its automation disclaimer",
    );
    expect(Array.isArray(payload.leaderboard), "leaderboard response is not an array");
    expect(
      payload.leaderboard.every((entry) => entry && Number.isInteger(entry.rank)),
      "leaderboard contains an invalid ranked entry",
    );
    assertBudget(resource, config.apiMaxMs, 50_000);
    return resource;
  });

  await check("API quarantine: held leaderboard category", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/api/leaderboard?category=medical-questions", config.apiOrigin),
      config.timeoutMs,
      { headers: { origin: config.siteOrigin } },
    );
    expectApiQuarantine(resource, config.siteOrigin);
    assertBudget(resource, config.apiMaxMs, 20_000);
    return resource;
  });

  await check("API quarantine: held Battle category", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/api/battle/create", config.apiOrigin),
      config.timeoutMs,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: config.siteOrigin,
        },
        body: JSON.stringify({
          category: "medical-questions",
          difficulty: "all",
          questionCount: 5,
        }),
      },
    );
    expectApiQuarantine(resource, config.siteOrigin);
    const payload = parseJson(resource);
    expect(payload.code === "CATEGORY_QUARANTINED", "held Battle request was not denied by policy");
    expect(payload.hostId === undefined && payload.roomCode === undefined, "held Battle request allocated a room");
    assertBudget(resource, config.apiMaxMs, 20_000);
    return resource;
  });

  await Promise.all(UNAUTHENTICATED_API_GET_ROUTES.map((route) =>
    check(`API: unauthenticated ${route.name}`, async () => {
      const resource = await fetchResource(
        fetchImpl,
        new URL(route.path, config.apiOrigin),
        config.timeoutMs,
        { headers: { origin: config.siteOrigin } },
      );
      expectStatus(resource.response, 401);
      expectContentType(resource.response, /application\/json/iu);
      expectCors(resource.response, config.siteOrigin);
      expectApiSecurityHeaders(resource.response);
      expect(resource.response.headers.get("cache-control") === "no-store", "authentication error is cacheable");
      expect(resource.response.headers.get("set-cookie") === null, "unauthenticated request set a cookie");
      expect(parseJson(resource).error === "Unauthorized", "unexpected authentication error response");
      assertBudget(resource, config.apiMaxMs, 20_000);
      return resource;
    }),
  ));

  await check("API: allowed CORS preflight", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/api/user/profile", config.apiOrigin),
      config.timeoutMs,
      {
        method: "OPTIONS",
        headers: {
          origin: config.siteOrigin,
          "access-control-request-method": "GET",
        },
      },
    );
    expectStatus(resource.response, 204);
    expectCors(resource.response, config.siteOrigin);
    const methods = (resource.response.headers.get("access-control-allow-methods") || "")
      .split(",")
      .map((method) => method.trim());
    expect(methods.includes("GET"), "CORS preflight does not allow GET");
    expect(
      resource.response.headers.get("access-control-max-age") === "86400",
      "CORS preflight max age changed",
    );
    assertBudget(resource, config.apiMaxMs, 1_000);
    return resource;
  });

  await check("API: disallowed origin", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/api/health", config.apiOrigin),
      config.timeoutMs,
      { headers: { origin: DISALLOWED_ORIGIN } },
    );
    expectStatus(resource.response, 403);
    expectContentType(resource.response, /application\/json/iu);
    expectApiSecurityHeaders(resource.response);
    expect(
      resource.response.headers.get("access-control-allow-origin") === null,
      "disallowed origin received an Access-Control-Allow-Origin header",
    );
    expect(parseJson(resource).error === "Origin is not allowed", "unexpected disallowed-origin response");
    assertBudget(resource, config.apiMaxMs, 20_000);
    return resource;
  });

  await check("API: unknown route", async () => {
    const resource = await fetchResource(
      fetchImpl,
      new URL("/api/__jakh-production-monitor-missing__", config.apiOrigin),
      config.timeoutMs,
    );
    expectStatus(resource.response, 404);
    expectContentType(resource.response, /application\/json/iu);
    expectApiSecurityHeaders(resource.response);
    expect(parseJson(resource).error === "Not found", "unexpected API 404 response");
    assertBudget(resource, config.apiMaxMs, 20_000);
    return resource;
  });

  for (const result of results) {
    const retry = result.attempts > 1 ? `  recovered on attempt ${result.attempts}` : "";
    logger.log(
      `PASS  ${result.name.padEnd(36)} ${String(result.status).padEnd(3)} `
      + `${Math.round(result.elapsedMs).toString().padStart(5)}ms  ${formatBytes(result.bytes)}${retry}`,
    );
  }
  for (const failure of failures) {
    const attempts = failure.attempts > 1 ? ` after ${failure.attempts} attempts` : "";
    logger.error(`FAIL  ${failure.name}${attempts}: ${failure.message}`);
    // In GitHub Actions, also raise each failure as an annotation so it can be
    // read from the run summary and the API without downloading the job log.
    if (process.env.JAKH_MONITOR_ANNOTATE === "1") {
      const escape = (value) => String(value).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
      const title = escape(failure.name).replaceAll(":", "%3A").replaceAll(",", "%2C");
      process.stdout.write(`::error title=Monitor${title ? ` - ${title}` : ""}::${escape(`${failure.message}${attempts}`)}\n`);
    }
  }

  const summary = { config, navigationLayout, gameRouteInventory, results, failures };
  if (failures.length && options.throwOnFailure !== false) {
    throw new Error(`Production monitor failed: ${failures.length} of ${results.length + failures.length} checks failed`);
  }

  logger.log(
    `Production monitor ${failures.length ? "failed" : "passed"}: `
    + `${results.length} passed, ${failures.length} failed.`,
  );
  return summary;
}

export function buildMonitorReport(summary, generatedAt = new Date()) {
  return {
    schemaVersion: 1,
    generatedAt: generatedAt.toISOString(),
    status: summary.failures.length ? "failure" : "success",
    monitor: {
      scope: summary.config?.scope ?? null,
      siteContract: summary.config?.siteContract || "current",
      navigationLayout: summary.navigationLayout || "current",
      siteOrigin: summary.config?.siteOrigin ?? null,
      apiOrigin: summary.config?.apiOrigin ?? null,
      legacySiteOrigins: summary.config?.legacySiteOrigins ?? [],
      allowCompatibleSchema: summary.config?.allowCompatibleSchema === true,
      expectedWorkerVersion: summary.config?.expectedWorkerVersion ?? null,
    },
    totalChecks: summary.results.length + summary.failures.length,
    passedChecks: summary.results.length,
    failedChecks: summary.failures.length,
    contentPublicationContract: CONTENT_PUBLICATION_CONTRACT,
    apiReleaseContract: API_RELEASE_CONTRACT,
    results: summary.results,
    failures: summary.failures,
  };
}

export async function writeMonitorReport(path, summary, generatedAt) {
  const report = buildMonitorReport(summary, generatedAt);
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return report;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  runProductionMonitor({ throwOnFailure: false }).then(async (summary) => {
    const reportPath = process.env.JAKH_MONITOR_RESULT_PATH;
    if (reportPath) await writeMonitorReport(reportPath, summary);
    if (summary.failures.length) process.exitCode = 1;
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
