#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  brotliCompress,
  brotliDecompressSync,
  constants as zlibConstants,
  gunzipSync,
  gzip,
} from "node:zlib";
import { AR_COUNT, arabicCount } from "../arabic-count.js";

import {
  isQuarantinedArtifactPath,
  isQuarantinedRequestPath,
  loadProductionQuarantine,
  publicCategoryCardsProjection,
  publicCardIndexProjection,
  publicCatalogProjection,
  publicSearchArtifacts,
} from "./publication-quarantine.mjs";
import {
  isPublicSiteIdentityTextFile,
  PRIMARY_SITE_ORIGIN,
  rewritePublicSiteIdentity,
} from "./public-site-identity.mjs";
import {
  assertPublicSeoReleaseSafety,
  isGoogleVerificationAsset,
  isRetiredPublicSeoArtifactPath,
} from "./public-seo-release-contract.mjs";
import { ILLUSTRATION_WIDTHS, illustrationSrcset } from "../site-illustrations.js";

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
export const REPOSITORY_ROOT = resolve(SCRIPT_DIRECTORY, "..");
export const DEFAULT_OUTPUT_DIRECTORY = resolve(REPOSITORY_ROOT, "site-worker/dist");
export const DEFAULT_MANIFEST_PATH = resolve(REPOSITORY_ROOT, "site-worker/generated/site-manifest.json");
export const DEFAULT_MANIFEST_MODULE_PATH = resolve(REPOSITORY_ROOT, "site-worker/generated/site-manifest.js");
export const HTML_PRECOMPRESSION_CONFIG_PATH = resolve(REPOSITORY_ROOT, "site-worker/html-precompression.json");
export const FINGERPRINT_PREFIX_LENGTH = 16;

// HTML keeps `Cache-Control: no-transform` (docs/HTML-DELIVERY-POLICY.md), so
// Cloudflare will not compress it. Compressing in the Worker at request time
// was tried and rolled back (PR #161). Instead every deployable HTML file gets
// brotli and gzip copies here, and the Worker only picks a stored file.
// The copies live under an internal directory that the Worker never serves as
// a page; their names carry the SHA-256 of the HTML they decode to.
export const PRECOMPRESSED_DIRECTORY = "/__precompressed/";
export const HTML_PRECOMPRESSION_ENCODINGS = Object.freeze([
  Object.freeze({ name: "br", extension: "br" }),
  Object.freeze({ name: "gzip", extension: "gz" }),
]);
// Below this size a compressed copy saves less than a TCP packet.
export const HTML_PRECOMPRESSION_MIN_BYTES = 1_024;
// Workers Free plan static-asset limits
// (https://developers.cloudflare.com/workers/platform/limits/#static-assets).
export const STATIC_ASSET_LIMITS = Object.freeze({ files: 20_000, bytesPerFile: 25 * 1024 * 1024 });

// Dependency-free modules shared by several entry points. They are fingerprinted
// first so every importer can pin the exact release it was built with.
const SHARED_MODULES = Object.freeze(["/arabic-count.js", "/achievements.js"]);

const ILLUSTRATION_MODULES = Object.freeze(["/site-illustrations.js", "/directory-ui.js"]);

// Keep the party-game graph leaves-first so a content or rules change also
// changes the entry module referenced by all four bilingual game pages.
const PARTY_ASSETS = Object.freeze([
  "/data/party-games.json",
  "/party-games-engine.js", "/party-games-copy.js", "/party-games-markup.js",
  "/friendship-games-content.js", "/friendship-games-engine.js", "/friendship-games-copy.js", "/friendship-games-markup.js", "/friendship-games.js",
  "/party-games.css", "/party-games.js",
]);

const PUZZLE_ASSETS = Object.freeze([
  "/tv-trivia-engine.js", "/tv-trivia-copy.js", "/tv-trivia-share.js", "/tv-trivia-markup.js", "/tv-trivia.css", "/tv-trivia.js",
  "/shuffle-challenge-engine.js", "/shuffle-challenge.css", "/shuffle-challenge.js",
  "/puzzle-routes.js",
  "/puzzle-arabic-words.js", "/puzzle-hive-data.js", "/puzzle-square-data.js", "/puzzle-group-data.js",
  "/puzzle-word-data.js", "/puzzle-catalog.js", "/puzzle-daily.js",
  "/puzzle-room.css", "/puzzle-words.css", "/puzzle-logic.css", "/puzzle-duel.css",
  "/puzzle-crossword-shell.js", "/puzzle-crossword.js", "/puzzle-words.js", "/puzzle-logic.js", "/puzzle-duel.js",
  "/puzzle-room.js",
]);

// Classic page scripts that HTML still spells with hand-maintained `?v=` tags.
// The build replaces those tags with content hashes so an edit can never ship
// under an unchanged version string.
const PAGE_RUNTIME_SCRIPTS = Object.freeze(["/site-i18n.js", "/game-i18n.js", "/privacy-page.js"]);

export const FINGERPRINT_SOURCE_PATHS = Object.freeze([
  "/privacy-consent.js",
  ...PAGE_RUNTIME_SCRIPTS,
  "/content-overrides.js",
  "/data/card-index.json",
  "/auth-enhancements.js",
  "/speech-quality.js",
  "/auth-security.css", "/auth-security.js", "/profile.css",
  "/kids-learning.js", "/kids-state.js", "/kids-learning.css", "/data/kids/catalog.json",
  ...SHARED_MODULES,
  ...ILLUSTRATION_MODULES,
  ...PUZZLE_ASSETS,
  ...PARTY_ASSETS,
  "/app.js",
  "/site-navigation.js", "/account-gate.js", "/riddle-of-the-day.js",
  "/akshifha.js",
  "/akshifha-engine.js",
  "/akshifha-cases.js",
  "/akshifha-copy.js",
  "/akshifha-study.js",
  "/akshifha.css",
  "/styles.css",
  "/privacy.css",
  "/admin-config.js",
  "/admin.js",
  "/admin.css",
  "/battle-mode.js",
  "/battle-selection.js",
  "/battle-mode.css",
  "/search-leaderboard.js",
  "/search-leaderboard.css",
  "/data/search-index.en.json",
  "/data/search-index.ar.json",
  "/data/catalog.json",
]);

const HTML_FINGERPRINT_SOURCE_PATHS = new Set([
  "/privacy-consent.js",
  ...PAGE_RUNTIME_SCRIPTS,
  "/party-games.js", "/friendship-games.js", "/party-games.css",
  "/tv-trivia.css",
  "/shuffle-challenge.css",
  "/kids-learning.js", "/kids-learning.css",
  "/puzzle-room.js",
  "/puzzle-room.css",
  "/app.js",
  "/site-navigation.js", "/account-gate.js", "/riddle-of-the-day.js",
  "/akshifha.js",
  "/akshifha.css",
  "/styles.css",
  "/privacy.css",
  "/admin-config.js",
  "/admin.js",
  "/admin.css",
]);

export const DEFAULT_ADMIN_RUNTIME_CONFIG = Object.freeze({
  apiOrigin: "https://api.riddlearabia.com/api",
  environment: "production",
});

const ADMIN_RUNTIME_ENVIRONMENT_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u;
const LOOPBACK_ADMIN_API_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const LOOPBACK_CSP_SOURCE = /^(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::(?:\d+|\*))?(?:\/\S*)?$/iu;

const DEPLOYABLE_EXTENSIONS = new Set([
  ".pdf",
  ".css",
  ".gif",
  ".html",
  ".ico",
  ".jpeg",
  ".jpg",
  ".js",
  ".json",
  ".map",
  ".mjs",
  ".mp4",
  ".png",
  ".svg",
  ".txt",
  ".webmanifest",
  ".webp",
  ".woff",
  ".woff2",
  ".xml",
]);

const EXCLUDED_TOP_LEVEL = new Set([
  ".git",
  ".github",
  ".agents",
  ".codex",
  "docs",
  "node_modules",
  "scripts",
  "site-worker",
  "worker",
  "_site",
]);
const RETIRED_PUBLIC_BRAND_ASSETS = new Set([
  "assets/logo.png",
  "assets/logo.webp",
  "assets/og-image.jpg",
  "assets/riddlearabia-mark.svg",
]);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function normalizeRelativePath(value) {
  return value.split(sep).join("/").replace(/^\.\//u, "");
}

export function isDeployableFile(relativePath) {
  const normalized = normalizeRelativePath(relativePath);
  if (!normalized || normalized.startsWith("/") || normalized.includes("../")) return false;
  if (RETIRED_PUBLIC_BRAND_ASSETS.has(normalized)) return false;
  const [topLevel] = normalized.split("/");
  if (EXCLUDED_TOP_LEVEL.has(topLevel)) return false;
  if (normalized === "package.json" || normalized === "package-lock.json") return false;
  if (normalized === "CNAME" || normalized === "SECURITY.md" || normalized === ".nojekyll") return false;
  return DEPLOYABLE_EXTENSIONS.has(extname(normalized).toLowerCase());
}

export function trackedDeployableFiles(sourceRoot = REPOSITORY_ROOT) {
  const result = spawnSync("git", ["ls-files", "-z"], {
    cwd: sourceRoot,
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
  });
  invariant(result.status === 0, `git ls-files failed: ${result.stderr?.toString("utf8").trim() || "unknown error"}`);
  return result.stdout
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map(normalizeRelativePath)
    .filter(isDeployableFile)
    .sort((left, right) => left.localeCompare(right, "en"));
}

function sha256(buffer, encoding = "hex") {
  return createHash("sha256").update(buffer).digest(encoding);
}

function urlPathToRelative(urlPath) {
  invariant(/^\/[A-Za-z0-9._/-]+$/u.test(urlPath), `Unsafe artifact URL path: ${urlPath}`);
  return urlPath.slice(1);
}

function contentFingerprintedPath(stableUrlPath, bytes) {
  const extension = extname(stableUrlPath);
  invariant(extension, `Fingerprint source has no extension: ${stableUrlPath}`);
  const stem = stableUrlPath.slice(0, -extension.length);
  return `${stem}.${sha256(bytes).slice(0, FINGERPRINT_PREFIX_LENGTH)}${extension}`;
}

function replaceQuotedUrl(source, stableUrlPath, fingerprintedUrlPath) {
  const escaped = stableUrlPath.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(`(["'])${escaped}\\1`, "gu");
  let replacements = 0;
  const value = source.replace(pattern, (_match, quote) => {
    replacements += 1;
    return `${quote}${fingerprintedUrlPath}${quote}`;
  });
  return { value, replacements };
}

function rewriteSearchLeaderboard(source, fingerprints) {
  const english = fingerprints["/data/search-index.en.json"];
  const arabic = fingerprints["/data/search-index.ar.json"];
  const dynamicShard = "fetchJson(`/data/search-index.${language}.json`)";
  if (!source.includes(dynamicShard)) return source;
  invariant(english && arabic, "search-leaderboard.js requires both fingerprinted language shards");
  const replacement = `fetchJson(language === 'ar' ? '${arabic}' : '${english}')`;
  const rewritten = source.replace(dynamicShard, replacement);
  invariant(!rewritten.includes(dynamicShard), "Dynamic search shard reference was not fully rewritten");
  return rewritten;
}

function rewriteSharedModuleImports(source, fingerprints) {
  let rewritten = source;
  for (const dependency of SHARED_MODULES) {
    const target = fingerprints[dependency];
    if (!target) continue;
    rewritten = replaceQuotedUrl(rewritten, dependency, target).value;
    rewritten = replaceQuotedUrl(rewritten, `.${dependency}`, target).value;
  }
  return rewritten;
}

function rewriteApplication(source, fingerprints) {
  let rewritten = source;
  for (const dependency of [
    ...SHARED_MODULES,
    "/auth-enhancements.js",
    "/speech-quality.js",
    "/auth-security.js",
    "/tv-trivia.js",
    "/shuffle-challenge.js",
    "/directory-ui.js",
    "/battle-mode.js",
    "/battle-mode.css",
    "/search-leaderboard.js",
    "/search-leaderboard.css",
    "/data/catalog.json",
    // The public card index decides which saved progress is visible and which
    // signed-in saves may publish. Pin it per release so no browser or service
    // worker cache can keep an older question list alive.
    "/data/card-index.json",
    "/content-overrides.js",
  ]) {
    const target = fingerprints[dependency];
    if (!target) continue;
    rewritten = replaceQuotedUrl(rewritten, dependency, target).value;
  }
  return rewritten;
}

const AKSHIFHA_MODULE_DEPENDENCIES = Object.freeze([
  "/akshifha-engine.js",
  "/akshifha-cases.js",
  "/akshifha-copy.js",
  "/akshifha-study.js",
]);

function rewriteAkshifhaApplication(source, fingerprints) {
  let rewritten = source;
  for (const dependency of AKSHIFHA_MODULE_DEPENDENCIES) {
    const target = fingerprints[dependency];
    invariant(target, `akshifha.js requires fingerprinted dependency ${dependency}`);
    // Resolve both source spellings to a root-absolute, content-addressed URL.
    // Hash this rewritten entry, not the stable source: changing a puzzle,
    // translation, or rule must also change the entry referenced by the HTML.
    const absolute = replaceQuotedUrl(rewritten, dependency, target);
    const relative = replaceQuotedUrl(absolute.value, `.${dependency}`, target);
    invariant(
      absolute.replacements + relative.replacements > 0,
      `akshifha.js does not reference its declared dependency ${dependency}`,
    );
    rewritten = relative.value;
  }
  return rewritten;
}

function escapeHtmlAttribute(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function normalizeAdminRuntimeConfig({
  apiOrigin = DEFAULT_ADMIN_RUNTIME_CONFIG.apiOrigin,
  environment = DEFAULT_ADMIN_RUNTIME_CONFIG.environment,
} = {}) {
  let apiUrl;
  try {
    apiUrl = new URL(String(apiOrigin));
  } catch {
    throw new Error("Admin API origin must be an absolute URL");
  }

  const hostname = apiUrl.hostname.toLowerCase();
  const isLoopback = LOOPBACK_ADMIN_API_HOSTS.has(hostname);
  invariant(
    apiUrl.protocol === "https:" || (apiUrl.protocol === "http:" && isLoopback),
    "Admin API origin must use HTTPS, except for an explicit loopback development endpoint",
  );
  invariant(!apiUrl.username && !apiUrl.password, "Admin API origin must not contain credentials");
  invariant(!apiUrl.search && !apiUrl.hash, "Admin API origin must not contain a query string or fragment");
  const pathname = apiUrl.pathname.replace(/\/+$/u, "");
  invariant(pathname === "/api", "Admin API origin must end with /api");
  apiUrl.pathname = pathname;

  const normalizedEnvironment = String(environment).trim().toLowerCase();
  invariant(
    ADMIN_RUNTIME_ENVIRONMENT_PATTERN.test(normalizedEnvironment),
    "Admin environment must be a lowercase identifier such as production or staging",
  );
  return Object.freeze({
    apiOrigin: apiUrl.href.replace(/\/$/u, ""),
    environment: normalizedEnvironment,
  });
}

function rewriteAdminRuntimeConfig(html, runtimeConfig) {
  const replaceAttribute = (source, attribute, value) => {
    const expression = new RegExp(`\\b${attribute}\\s*=\\s*(["'])[^"']*\\1`, "iu");
    invariant(expression.test(source), `admin.html must declare ${attribute}`);
    return source.replace(expression, `${attribute}="${escapeHtmlAttribute(value)}"`);
  };
  let rewritten = replaceAttribute(html, "data-admin-api-origin", runtimeConfig.apiOrigin);
  rewritten = replaceAttribute(rewritten, "data-admin-environment", runtimeConfig.environment);

  const cspMetaPattern = /<meta\b[^>]*\bhttp-equiv\s*=\s*(["'])Content-Security-Policy\1[^>]*>/iu;
  const cspMeta = rewritten.match(cspMetaPattern)?.[0];
  invariant(cspMeta, "admin.html must declare a Content-Security-Policy meta tag");
  const contentAttribute = /\bcontent\s*=\s*(["'])(.*?)\1/iu;
  const csp = cspMeta.match(contentAttribute)?.[2];
  invariant(csp, "admin.html CSP meta tag must declare content");
  const apiUrl = new URL(runtimeConfig.apiOrigin);
  const apiSource = apiUrl.origin;
  // The source file lists the local Worker preview (port 8787) so admin.html
  // works straight from a checkout. A build for a real API origin must not
  // ship those loopback origins; a build pointed at a loopback API keeps them.
  const keepLoopbackSources = LOOPBACK_ADMIN_API_HOSTS.has(apiUrl.hostname.toLowerCase());
  const connectSourceDirective = /(^|;)(\s*connect-src\s+)([^;]*)/iu;
  invariant(connectSourceDirective.test(csp), "admin.html CSP must declare connect-src");
  const updatedCsp = csp.replace(connectSourceDirective, (_match, separator, name, sources) => {
    const configuredSources = sources.trim().split(/\s+/u).filter(Boolean)
      .filter((source) => keepLoopbackSources || !LOOPBACK_CSP_SOURCE.test(source));
    if (!configuredSources.includes(apiSource)) configuredSources.push(apiSource);
    return `${separator}${name}${configuredSources.join(" ")}`;
  });
  const updatedMeta = cspMeta.replace(contentAttribute, `content="${escapeHtmlAttribute(updatedCsp)}"`);
  rewritten = rewritten.replace(cspMeta, updatedMeta);
  return rewritten;
}

function rewriteHtmlAssetReferences(html, relativePath, fingerprints) {
  const base = new URL(normalizeRelativePath(relativePath), `${PRIMARY_SITE_ORIGIN}/`);
  return html.replace(
    /(<(?:link|script)\b[^>]*?\b(?:href|src)\s*=\s*)(["'])([^"']+)(\2)/giu,
    (match, prefix, quote, reference, closingQuote) => {
      let pathname;
      try {
        pathname = new URL(reference, base).pathname;
      } catch {
        return match;
      }
      const fingerprinted = fingerprints[pathname];
      if (!HTML_FINGERPRINT_SOURCE_PATHS.has(pathname) || !fingerprinted) return match;
      return `${prefix}${quote}${fingerprinted}${closingQuote}`;
    },
  );
}

// Generated pages take their srcset from site-illustrations.js. Hand-written
// pages, the Kids generator and older generated pages may still list only
// the 480w/960w pair; upgrade those to the shared width set at build time,
// but only when every derivative is part of this release.
const LEGACY_ILLUSTRATION_SRCSET = /(\ssrcset=")\/assets\/illustrations\/([a-z0-9-]+)-480\.webp 480w, \/assets\/illustrations\/\2-960\.webp 960w(")/gu;
// The header logo is a 1536x1024 file shown in a 132x46 box (108x40 on
// phones) with object-fit: cover, so its rendered width equals the box width.
const BRAND_LOGO_SOURCE = "/assets/riddlearabia-logo.webp";
const BRAND_LOGO_WIDTHS = Object.freeze([264, 396]);
const BRAND_LOGO_SIZES = "(max-width: 600px) 108px, 132px";

export function upgradeResponsiveImages(html, availableFiles) {
  let rewritten = html.replace(LEGACY_ILLUSTRATION_SRCSET, (match, prefix, id, suffix) => (
    ILLUSTRATION_WIDTHS.every((width) => availableFiles.has(`assets/illustrations/${id}-${width}.webp`))
      ? `${prefix}${illustrationSrcset(id)}${suffix}`
      : match
  ));
  const logoFiles = BRAND_LOGO_WIDTHS.map((width) => BRAND_LOGO_SOURCE.replace(/\.webp$/u, `-${width}.webp`));
  if (logoFiles.every((file) => availableFiles.has(file.slice(1)))) {
    const srcset = logoFiles.map((file, index) => `${file} ${BRAND_LOGO_WIDTHS[index]}w`).join(", ");
    rewritten = rewritten.replace(/<img\b[^>]*>/gu, (tag) => {
      if (!/\bclass="brand-logo"/u.test(tag) || /\bsrcset=/u.test(tag)) return tag;
      // The supplied full-size logo stays the src fallback; browsers that
      // understand width descriptors pick a header-sized file instead.
      return tag.replace(`src="${BRAND_LOGO_SOURCE}"`, `src="${BRAND_LOGO_SOURCE}" srcset="${srcset}" sizes="${BRAND_LOGO_SIZES}"`);
    });
  }
  return rewritten;
}

function hrefPathFromAnchor(anchor) {
  const href = anchor.match(/\bhref\s*=\s*["']([^"']+)["']/iu)?.[1];
  if (!href) return null;
  try {
    return new URL(href, PRIMARY_SITE_ORIGIN).pathname;
  } catch {
    return null;
  }
}

function rewritePublishedIdentity(sourceBytes) {
  for (const [relativePath, bytes] of sourceBytes) {
    if (!isPublicSiteIdentityTextFile(relativePath)) continue;
    sourceBytes.set(relativePath, Buffer.from(rewritePublicSiteIdentity(bytes.toString("utf8")), "utf8"));
  }
}

function removeQuarantinedAnchors(html, categorySlugs) {
  return html.replace(/<a\b[^>]*>[\s\S]*?<\/a\s*>/giu, (anchor) => {
    const pathname = hrefPathFromAnchor(anchor);
    return pathname && isQuarantinedRequestPath(pathname, categorySlugs) ? "" : anchor;
  });
}

function removeQuarantinedSitemapEntries(xml, categorySlugs) {
  return xml.replace(/\s*<url>[\s\S]*?<\/url>/gu, (entry) => {
    const location = entry.match(/<loc>([^<]+)<\/loc>/u)?.[1];
    if (!location) return entry;
    try {
      return isQuarantinedRequestPath(new URL(location).pathname, categorySlugs) ? "" : entry;
    } catch {
      return entry;
    }
  });
}

function rewritePublishedClaimValue(source, {
  fullCategories,
  fullQuestions,
  publicCategories,
  publicQuestions,
  directoryCategories = publicCategories,
}) {
  const fullQuestionsFormatted = Number(fullQuestions).toLocaleString("en-US");
  const publicQuestionsFormatted = Number(publicQuestions).toLocaleString("en-US");
  let rewritten = String(source)
    .replaceAll(fullQuestionsFormatted, publicQuestionsFormatted)
    .replace(new RegExp(`\\b${fullQuestions}\\b`, "gu"), String(publicQuestions))
    .replace(
      new RegExp(`\\b${fullCategories}(?=\\s+(?:(?:clear|quiz)\\s+)?(?:topics|categories)\\b|(?=-topic\\b))`, "giu"),
      String(publicCategories),
    )
    .replace(
      new RegExp(`${fullCategories}(?=\\s+(?:موضوع(?:اً|ًا)?|فئة)(?![\\p{L}\\p{M}\\p{N}]))`, "gu"),
      String(publicCategories),
    )
    .replaceAll("3,500+", `${(Math.floor(publicQuestions / 100) * 100).toLocaleString("en-US")}+`);
  rewritten = rewritten.replace(
    /(<[^>]+\bid=["']badgeCategories2?["'][^>]*>)\s*\d[\d,]*\s*(<\/[^>]+>)/giu,
    `$1${directoryCategories}$2`,
  );
  return rewritten;
}

const PUBLIC_CLAIM_KEYS = Object.freeze([
  "aboutIntro",
  "collectionsIntro",
  "description",
  "globalSearchPlaceholder",
  "metaDescription",
  "metaImageAlt",
  "mindHeroEyebrow",
  "name",
  "portalMindDesc",
  "portalMindStat",
  "socialImageAlt",
]);
const PUBLIC_TEXT_I18N_KEYS = new Set([
  "aboutIntro",
  "collectionsIntro",
  "mindHeroEyebrow",
  "portalMindDesc",
  "portalMindStat",
]);
const PUBLIC_TEXT_IDS = new Set([
  "badgeCategories",
  "badgeCategories2",
  "badgeQuestions",
  "directoryResultsLabel",
]);

function rewriteKnownScriptClaims(source, claimContext) {
  const keys = PUBLIC_CLAIM_KEYS.join("|");
  return String(source).replace(
    new RegExp(`((?:["']?)(?:${keys})(?:["']?)\\s*:\\s*)(["'])([^\\r\\n]*?)\\2`, "gu"),
    (match, prefix, quote, value) => `${prefix}${quote}${rewritePublishedClaimValue(value, claimContext)}${quote}`,
  );
}

export function rewriteKnownHtmlClaims(html, claimContext) {
  let rewritten = String(html)
    .replace(/<meta\b[^>]*>/giu, (tag) => (
      /\b(?:name|property)=["'](?:description|og:(?:description|image:alt|title)|twitter:(?:description|image:alt|title))["']/iu.test(tag)
        ? rewritePublishedClaimValue(tag, claimContext)
        : tag
    ))
    .replace(/(<title\b[^>]*>)([^<]*)(<\/title>)/giu, (_match, open, value, close) => (
      `${open}${rewritePublishedClaimValue(value, claimContext)}${close}`
    ))
    .replace(/<([a-z][a-z0-9-]*)\b([^>]*)>([^<]*)<\/\1>/giu, (match, tag, attributes, value) => {
      const i18nKey = attributes.match(/\bdata-i18n=["']([^"']+)["']/iu)?.[1];
      const id = attributes.match(/\bid=["']([^"']+)["']/iu)?.[1];
      if (!PUBLIC_TEXT_I18N_KEYS.has(i18nKey) && !PUBLIC_TEXT_IDS.has(id)) return match;
      let publishedValue = rewritePublishedClaimValue(value, claimContext);
      if (id === "badgeCategories") {
        // The Riddles & Quizzes stat counts the topic cards that page lists.
        publishedValue = String(claimContext.directoryCategories);
      } else if (id === "badgeQuestions") {
        publishedValue = Number(claimContext.publicQuestions).toLocaleString("en-US");
      }
      return `<${tag}${attributes}>${publishedValue}</${tag}>`;
    });
  rewritten = rewriteKnownScriptClaims(rewritten, claimContext);
  return rewritten;
}

function rewriteWebManifestClaims(source, claimContext) {
  const manifest = JSON.parse(String(source));
  for (const key of ["name", "short_name", "description"]) {
    if (typeof manifest[key] === "string") manifest[key] = rewritePublishedClaimValue(manifest[key], claimContext);
  }
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function escapeProjectedHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function rewritePublishedSectionTotals(html, publicCatalog) {
  const isArabic = /<html\b[^>]*\blang=["']ar["']/iu.test(html);
  const language = isArabic ? "ar" : "en";
  const listed = (publicCatalog.categories || []).filter((category) => category.listedInDirectory !== false);
  const categoriesBySlug = new Map(listed.map((category) => [category.slug, category]));
  const totalCategories = listed.length;
  let rewritten = html;
  const tabCount = (count) => isArabic ? arabicCount(count, AR_COUNT.topic) : `${count} topics`;
  const sectionCount = (count, questions) => isArabic
    ? `${arabicCount(count, AR_COUNT.topic)} · ${arabicCount(questions, AR_COUNT.question, { format: (value) => value.toLocaleString("en-US") })}`
    : `${count} topics · ${questions.toLocaleString("en-US")} questions`;

  const replaceTab = (key, count) => {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const pattern = new RegExp(
      `(<button\\b[^>]*\\bdata-cluster=["']${escapedKey}["'][^>]*>[\\s\\S]*?<span\\b[^>]*\\bclass=["'][^"']*\\bml-cluster-tab-count\\b[^"']*["'][^>]*>)[^<]*(<\\/span>)`,
      "iu",
    );
    rewritten = rewritten.replace(pattern, `$1${tabCount(count)}$2`);
  };
  replaceTab("all", totalCategories);

  for (const section of publicCatalog.sections || []) {
    const members = (section.members || []).map((slug) => categoriesBySlug.get(slug)).filter(Boolean);
    const questions = members.reduce((total, category) => total + Number(category.count || 0), 0);
    replaceTab(section.key, members.length);
    const escapedKey = section.key.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const sectionPattern = new RegExp(
      `(<section\\b[^>]*\\bid=["']section-${escapedKey}["'][^>]*>[\\s\\S]*?<div><h3>)[\\s\\S]*?(<\\/h3><p>)[\\s\\S]*?(<\\/p><\\/div>[\\s\\S]*?<p\\b[^>]*\\bclass=["'][^"']*\\bdirectory-section-count\\b[^"']*["'][^>]*>)[^<]*(<\\/p>)`,
      "iu",
    );
    rewritten = rewritten.replace(
      sectionPattern,
      `$1${escapeProjectedHtml(section.title?.[language] || section.title?.en || section.key)}`
      + `$2${escapeProjectedHtml(section.description?.[language] || section.description?.en || "")}`
      + `$3${sectionCount(members.length, questions)}$4`,
    );
  }
  return rewritten;
}

function applyPublicProjection(sourceBytes, { catalog, quarantine, sourceRoot }) {
  const publicCatalog = publicCatalogProjection(catalog, quarantine);
  const fullQuestions = Number(catalog.site?.totalQuestions || 0);
  const fullCategories = (catalog.categories || []).length;
  const publicQuestions = Number(publicCatalog.site?.totalQuestions || 0);
  const publicCategories = (publicCatalog.categories || []).length;

  invariant(fullQuestions > publicQuestions, "production quarantine did not reduce the public corpus");
  invariant(fullCategories > publicCategories, "production quarantine did not reduce public categories");
  invariant(fullQuestions - publicQuestions === quarantine.manifest.totalCards, "public corpus total does not match quarantine");
  sourceBytes.set("data/catalog.json", Buffer.from(`${JSON.stringify(publicCatalog, null, 2)}\n`, "utf8"));

  const cardIndexBytes = sourceBytes.get("data/card-index.json");
  invariant(cardIndexBytes, "public card index is missing");
  const cardIndex = JSON.parse(cardIndexBytes.toString("utf8"));
  const publicCardIndex = publicCardIndexProjection(cardIndex, quarantine);
  invariant(
    Object.keys(cardIndex).length - Object.keys(publicCardIndex).length === quarantine.manifest.totalCards,
    "public card-index quarantine total is inconsistent",
  );
  sourceBytes.set("data/card-index.json", Buffer.from(`${JSON.stringify(publicCardIndex)}\n`, "utf8"));

  for (const category of publicCatalog.categories || []) {
    const relativePath = `data/${category.slug}.json`;
    const cardBytes = sourceBytes.get(relativePath);
    invariant(cardBytes, `public category card source is missing: ${relativePath}`);
    const cards = JSON.parse(cardBytes.toString("utf8"));
    const publicCards = publicCategoryCardsProjection(cards);
    invariant(
      publicCards.every((card) => !Object.hasOwn(card, "review")),
      `public category card review metadata leaked into ${relativePath}`,
    );
    sourceBytes.set(relativePath, Buffer.from(`${JSON.stringify(publicCards, null, 2)}\n`, "utf8"));
  }

  for (const [relativePath, serialized] of publicSearchArtifacts({
    catalog,
    root: sourceRoot,
    quarantine,
  })) {
    invariant(sourceBytes.has(relativePath), `public search artifact source is missing: ${relativePath}`);
    sourceBytes.set(relativePath, Buffer.from(serialized, "utf8"));
  }

  const directoryCategories = (publicCatalog.categories || []).filter((category) => category.listedInDirectory !== false).length;
  const claimContext = { fullCategories, fullQuestions, publicCategories, publicQuestions, directoryCategories };
  for (const [relativePath, bytes] of sourceBytes) {
    if (relativePath.endsWith(".html")) {
      let html = removeQuarantinedAnchors(bytes.toString("utf8"), quarantine.categorySlugs);
      html = rewriteKnownHtmlClaims(html, claimContext);
      html = rewritePublishedSectionTotals(html, publicCatalog);
      sourceBytes.set(relativePath, Buffer.from(html, "utf8"));
    } else if (relativePath.endsWith(".js")) {
      const script = bytes.toString("utf8");
      sourceBytes.set(
        relativePath,
        Buffer.from(rewriteKnownScriptClaims(script, claimContext), "utf8"),
      );
    } else if (relativePath.endsWith(".webmanifest")) {
      sourceBytes.set(relativePath, Buffer.from(rewriteWebManifestClaims(bytes.toString("utf8"), claimContext), "utf8"));
    } else if (relativePath === "sitemap.xml") {
      const sitemap = removeQuarantinedSitemapEntries(bytes.toString("utf8"), quarantine.categorySlugs);
      sourceBytes.set(relativePath, Buffer.from(sitemap, "utf8"));
    }
  }
  return { publicCatalog, publicCategories, publicQuestions };
}

const INTERNAL_GOVERNANCE_ARTIFACTS = new Set(["admin.html", "admin-config.js", "admin.js", "admin.css"]);
const PUBLIC_REVIEW_STATUS_COPY = /(?:editorial(?:ly)?\s+(?:fact\s+)?review|editorial\s+review\s+status|pending\s+safety\s+review|qualified\s+safety\s+review|Editorially\s+reviewed|Editorial\s+review\s+pending|المراجعة\s+التحريرية|مراجعة\s+السلامة|بانتظار\s+المراجعة)/iu;
const PUBLIC_REVIEW_METADATA_KEYS = new Set([
  "publication",
  "review",
  "reviewedQuestionCount",
  "reviewStatus",
]);

function isInternalGovernanceArtifact(relativePath) {
  return INTERNAL_GOVERNANCE_ARTIFACTS.has(relativePath)
    || /^admin(?:-config)?\.[a-f0-9]{16}\.(?:js|css)$/u.test(relativePath);
}

function assertNoPublicReviewMetadata(value, label) {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) assertNoPublicReviewMetadata(item, `${label}[${index}]`);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    invariant(!PUBLIC_REVIEW_METADATA_KEYS.has(key), `${label} exposes public review metadata field ${key}`);
    assertNoPublicReviewMetadata(item, `${label}.${key}`);
  }
}

export function assertPublicProjection(artifactBytes, { publication, quarantine }) {
  const forbiddenIds = [...quarantine.cardIds];
  const textExtensions = new Set([".css", ".html", ".js", ".json", ".map", ".mjs", ".svg", ".txt", ".webmanifest", ".xml"]);
  const htmlEscape = (value) => value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
  const forbiddenTextVariants = new Set();
  for (const fragment of quarantine.sensitiveTextFragments) {
    const normalized = fragment.normalize("NFC");
    forbiddenTextVariants.add(normalized);
    forbiddenTextVariants.add(JSON.stringify(normalized).slice(1, -1));
    forbiddenTextVariants.add(htmlEscape(normalized));
    forbiddenTextVariants.add(encodeURIComponent(normalized));
  }
  const forbiddenTextPattern = new RegExp(
    [...forbiddenTextVariants]
      .sort((left, right) => right.length - left.length)
      .map((value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
      .join("|"),
    "u",
  );
  for (const [relativePath, bytes] of artifactBytes) {
    invariant(!isQuarantinedArtifactPath(relativePath, quarantine), `quarantined artifact path was emitted: ${relativePath}`);
    const extension = extname(relativePath).toLowerCase();
    if (!textExtensions.has(extension)) continue;
    const source = bytes.toString("utf8").normalize("NFC");
    if (!isInternalGovernanceArtifact(relativePath)) {
      invariant(
        !PUBLIC_REVIEW_STATUS_COPY.test(source),
        `public review status copy leaked into ${relativePath}`,
      );
    }
    if (relativePath.startsWith("data/") && relativePath.endsWith(".json")) {
      let data;
      try {
        data = JSON.parse(source);
      } catch (error) {
        throw new Error(`public data artifact is invalid JSON: ${relativePath}: ${error.message}`);
      }
      assertNoPublicReviewMetadata(data, relativePath);
    }
    invariant(
      !forbiddenTextPattern.test(source),
      `held question, answer, or advice text leaked into ${relativePath}`,
    );
    for (const match of source.matchAll(/\/?assets\/[A-Za-z0-9._/-]+/gu)) {
      const assetPath = match[0].replace(/^\//u, "");
      invariant(
        !isQuarantinedArtifactPath(assetPath, quarantine),
        `quarantined asset ${assetPath} leaked into ${relativePath}`,
      );
    }
    for (const cardId of forbiddenIds) {
      invariant(!source.includes(cardId), `quarantined card ${cardId} leaked into ${relativePath}`);
    }
    if (relativePath.endsWith(".html") || relativePath === "sitemap.xml") {
      for (const slug of quarantine.categorySlugs) {
        invariant(
          !new RegExp(`(?:href|content|item|loc)=["']?(?:https://jakh\\.net)?/(?:ar/topics/)?${slug}(?:[/?#."'<]|$)`, "iu").test(source),
          `quarantined route ${slug} leaked into ${relativePath}`,
        );
      }
    }
    if (relativePath === "sitemap.xml") {
      for (const match of source.matchAll(/<loc>([^<]+)<\/loc>/gu)) {
        const location = new URL(match[1]);
        invariant(
          !isQuarantinedRequestPath(location.pathname, quarantine.categorySlugs),
          `quarantined sitemap URL leaked into ${relativePath}: ${location.href}`,
        );
      }
    }
    if ([".html", ".js", ".webmanifest"].includes(extension)) {
      invariant(!source.includes("3,553"), `retired public count 3,553 leaked into ${relativePath}`);
      invariant(!/\b3553\b/u.test(source), `retired public count 3553 leaked into ${relativePath}`);
      invariant(!source.includes("3,500+"), `retired public approximation 3,500+ leaked into ${relativePath}`);
      invariant(
        !/\b56\s+(?:(?:clear|quiz)\s+)?(?:topics|categories)\b|\b56-topic\b|56\s+(?:موضوع(?:اً|ًا)?|فئة)(?![\p{L}\p{M}\p{N}])/iu.test(source),
        `retired public category count 56 leaked into ${relativePath}`,
      );
      // 51 public topics before the 2026-10-25 topic merges.
      invariant(
        !/\b51\s+(?:(?:clear|quiz|public)\s+)?(?:topics|categories)\b|\b51-topic\b|(?<![\p{N}])51\s+(?:موضوع(?:اً|ًا)?|فئة)(?![\p{L}\p{M}\p{N}])/iu.test(source),
        `retired public category count 51 leaked into ${relativePath}`,
      );
    }
    if (relativePath.endsWith("privacy.html") || relativePath.endsWith("privacy/index.html")) {
      invariant(!/GitHub Pages serves the public website|تعرض GitHub Pages الموقع العام/iu.test(source), `retired hosting claim leaked into ${relativePath}`);
    }
  }
  invariant(publication.publicCategories === 48, `public category contract changed from 48 to ${publication.publicCategories}`);
  invariant(publication.publicQuestions === 3_398, `public question contract changed from 3398 to ${publication.publicQuestions}`);
  invariant(quarantine.manifest.totalCards === 278, "production quarantine contract changed from 278 cards");
}

const CACHE_IDENTITY_PLACEHOLDER = "__JAKH_SOURCE_GRAPH_ID__";

function rewriteServiceWorkerTemplate(source, fingerprints) {
  let rewritten = source;
  const declaration = /const CACHE_VERSION\s*=\s*['"][^'"]+['"];?/u;
  invariant(declaration.test(rewritten), "sw.js must declare CACHE_VERSION");
  rewritten = rewritten.replace(declaration, `const CACHE_VERSION = '${CACHE_IDENTITY_PLACEHOLDER}';`);

  // Only rewrite assets deliberately selected for the minimal offline shell.
  // Never turn a visited-page cache into an unrelated game/content prefetch.
  for (const [stable, target] of Object.entries(fingerprints)) {
    rewritten = replaceQuotedUrl(rewritten, stable, target).value;
  }
  return rewritten;
}

function artifactGraphDigest(artifactBytes) {
  const hasher = createHash("sha256");
  for (const [relativePath, bytes] of [...artifactBytes].sort(([left], [right]) => left.localeCompare(right, "en"))) {
    hasher.update(relativePath).update("\0").update(sha256(bytes)).update("\0");
  }
  return hasher.digest("hex");
}

function filenameCarriesDigest(urlPath, digest) {
  const filename = urlPath.split("/").at(-1) || "";
  const embedded = filename.match(/\.([a-f0-9]{12,64})(?=\.[^.]+$)/iu)?.[1]?.toLowerCase();
  return Boolean(embedded && digest.startsWith(embedded));
}

function validateFingerprintManifest(manifest) {
  invariant(manifest.fingerprints && typeof manifest.fingerprints === "object", "Manifest fingerprints are missing");
  for (const [stable, fingerprinted] of Object.entries(manifest.fingerprints)) {
    invariant(stable !== fingerprinted, `Fingerprint mapping for ${stable} is not versioned`);
    invariant(Boolean(manifest.files[stable]), `Fingerprint source is absent from manifest: ${stable}`);
    const record = manifest.files[fingerprinted];
    invariant(Boolean(record), `Fingerprint target is absent from manifest: ${fingerprinted}`);
    invariant(filenameCarriesDigest(fingerprinted, record.sha256), `Fingerprint target does not match its bytes: ${fingerprinted}`);
  }
}

// The switch lives in a tracked config file so a follow-up pull request can
// turn precompression off without a code change. A missing file means on.
export function htmlPrecompressionEnabled(configPath = HTML_PRECOMPRESSION_CONFIG_PATH) {
  let source;
  try {
    source = readFileSync(configPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return true;
    throw error;
  }
  const config = JSON.parse(source);
  invariant(
    config && typeof config === "object" && typeof config.enabled === "boolean",
    `${relative(REPOSITORY_ROOT, configPath)} must declare "enabled": true or false`,
  );
  return config.enabled;
}

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
// Compression output depends only on the input and the zlib/brotli build, so
// repeated builds in one process (the release tests) compress each page once.
const compressedHtmlMemo = new Map();

function normalizedGzip(buffer) {
  invariant(buffer[0] === 0x1f && buffer[1] === 0x8b && buffer[2] === 8 && buffer[3] === 0, "Unexpected gzip header");
  const normalized = Buffer.from(buffer);
  // MTIME is already zero. The OS byte differs between platforms; fix it so a
  // macOS and a Linux build of the same HTML produce the same file.
  normalized.writeUInt32LE(0, 4);
  normalized[9] = 255;
  return normalized;
}

function compressHtml(encoding, bytes, digest) {
  const key = `${encoding}\0${digest}`;
  let pending = compressedHtmlMemo.get(key);
  if (!pending) {
    pending = encoding === "br"
      ? brotliCompressAsync(bytes, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
          [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
        },
      })
      : gzipAsync(bytes, { level: 9 }).then(normalizedGzip);
    pending.catch(() => compressedHtmlMemo.delete(key));
    compressedHtmlMemo.set(key, pending);
  }
  return pending;
}

function decompressHtml(encoding, bytes) {
  return encoding === "br" ? brotliDecompressSync(bytes) : gunzipSync(bytes);
}

// Adds a brotli and a gzip copy of every deployable HTML page to the artifact.
// Runs after the publication and SEO scans, on the final HTML bytes, and
// proves each copy decodes back to exactly those bytes, so the inline-script
// CSP hashes and the quarantine checks still describe what visitors receive.
async function addPrecompressedHtml(artifactBytes, { enabled }) {
  const precompression = {
    enabled,
    directory: PRECOMPRESSED_DIRECTORY,
    encodings: HTML_PRECOMPRESSION_ENCODINGS.map(({ name }) => name),
    minimumBytes: HTML_PRECOMPRESSION_MIN_BYTES,
    encoder: { brotli: process.versions.brotli || null, zlib: process.versions.zlib || null },
    variants: {},
  };
  for (const relativePath of artifactBytes.keys()) {
    invariant(
      !physicalUrlPath(relativePath).toLowerCase().startsWith(PRECOMPRESSED_DIRECTORY),
      `Source artifact uses the internal precompressed directory: ${relativePath}`,
    );
  }
  if (!enabled) return precompression;

  const pages = [...artifactBytes]
    .filter(([relativePath, bytes]) => relativePath.endsWith(".html") && bytes.length >= HTML_PRECOMPRESSION_MIN_BYTES)
    .sort(([left], [right]) => left.localeCompare(right, "en"));
  const compressed = await Promise.all(pages.map(async ([relativePath, bytes]) => {
    const digest = sha256(bytes);
    const copies = await Promise.all(HTML_PRECOMPRESSION_ENCODINGS.map(async (encoding) => ({
      encoding,
      bytes: await compressHtml(encoding.name, bytes, digest),
    })));
    return { relativePath, bytes, digest, copies };
  }));
  for (const { relativePath, bytes, digest, copies } of compressed) {
    const variants = {};
    for (const { encoding, bytes: encoded } of copies) {
      invariant(
        decompressHtml(encoding.name, encoded).equals(bytes),
        `${encoding.name} copy of ${relativePath} does not decode to the published HTML`,
      );
      if (encoded.length >= bytes.length) continue;
      const target = `${PRECOMPRESSED_DIRECTORY}${digest}.${encoding.extension}`;
      const relativeTarget = urlPathToRelative(target);
      const existing = artifactBytes.get(relativeTarget);
      invariant(!existing || existing.equals(encoded), `Precompressed HTML copy collides: ${target}`);
      artifactBytes.set(relativeTarget, encoded);
      variants[encoding.name] = target;
    }
    if (Object.keys(variants).length > 0) precompression.variants[physicalUrlPath(relativePath)] = variants;
  }
  return precompression;
}

function validatePrecompressionManifest(manifest) {
  const { htmlPrecompression } = manifest;
  invariant(htmlPrecompression && typeof htmlPrecompression.enabled === "boolean", "Manifest HTML precompression settings are missing");
  const referenced = new Set();
  for (const [source, variants] of Object.entries(htmlPrecompression.variants)) {
    invariant(htmlPrecompression.enabled, "Precompressed HTML copies exist while precompression is off");
    invariant(source.endsWith(".html") && manifest.files[source], `Precompressed source is not a deployed HTML file: ${source}`);
    for (const { name, extension } of HTML_PRECOMPRESSION_ENCODINGS) {
      const target = variants[name];
      if (target === undefined) continue;
      invariant(
        target === `${PRECOMPRESSED_DIRECTORY}${manifest.files[source].sha256}.${extension}`,
        `Precompressed ${name} copy of ${source} is not named by its HTML digest`,
      );
      invariant(manifest.files[target], `Precompressed ${name} copy of ${source} is missing`);
      referenced.add(target);
    }
    invariant(
      Object.keys(variants).every((name) => HTML_PRECOMPRESSION_ENCODINGS.some((encoding) => encoding.name === name)),
      `Unknown precompressed encoding for ${source}`,
    );
  }
  for (const path of Object.keys(manifest.files)) {
    if (path.toLowerCase().startsWith(PRECOMPRESSED_DIRECTORY)) {
      invariant(referenced.has(path), `Unreferenced precompressed file: ${path}`);
    }
  }
  for (const path of [...Object.keys(manifest.routes), ...Object.keys(manifest.aliases), ...Object.values(manifest.routes)]) {
    invariant(!path.toLowerCase().startsWith(PRECOMPRESSED_DIRECTORY), `Precompressed copy is routable: ${path}`);
  }
}

export function inlineScriptHashes(html) {
  const hashes = new Set();
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/giu)) {
    const [, attributes, source] = match;
    if (/\bsrc\s*=/iu.test(attributes) || source.length === 0) continue;
    hashes.add(`sha256-${sha256(Buffer.from(source, "utf8"), "base64")}`);
  }
  return [...hashes].sort();
}

function htmlCanonicalPath(relativePath, html) {
  for (const match of html.matchAll(/<link\b[^>]*>/giu)) {
    const tag = match[0];
    if (!/\brel\s*=\s*["']canonical["']/iu.test(tag)) continue;
    const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/iu)?.[1];
    if (!href) continue;
    const parsed = new URL(href, PRIMARY_SITE_ORIGIN);
    invariant(parsed.protocol === "https:" && ["riddlearabia.com", "www.riddlearabia.com"].includes(parsed.hostname), `${relativePath} has an invalid canonical origin`);
    return parsed.pathname;
  }

  if (relativePath === "index.html") return "/";
  if (relativePath.endsWith("/index.html")) return `/${relativePath.slice(0, -"index.html".length)}`;
  return `/${relativePath.slice(0, -".html".length)}`;
}

function physicalUrlPath(relativePath) {
  return `/${normalizeRelativePath(relativePath)}`;
}

function assertSafeGeneratedPath(sourceRoot, target, label) {
  const source = resolve(sourceRoot);
  const destination = resolve(target);
  invariant(destination !== source, `${label} cannot be the source root`);
  invariant(destination !== dirname(source), `${label} cannot be the source parent`);
  invariant(destination !== resolve("/"), `${label} cannot be the filesystem root`);
}

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    invariant(token.startsWith("--"), `Unexpected argument: ${token}`);
    const name = token.slice(2);
    const value = argv[index + 1];
    invariant(value && !value.startsWith("--"), `Missing value for --${name}`);
    options[name] = value;
    index += 1;
  }
  return options;
}

export async function buildStaticSite({
  sourceRoot = REPOSITORY_ROOT,
  outputDirectory = DEFAULT_OUTPUT_DIRECTORY,
  manifestPath = DEFAULT_MANIFEST_PATH,
  manifestModulePath = DEFAULT_MANIFEST_MODULE_PATH,
  fileList,
  adminApiOrigin,
  adminEnvironment,
  precompressHtml,
} = {}) {
  invariant(
    precompressHtml === undefined || typeof precompressHtml === "boolean",
    "precompressHtml must be true, false, or omitted",
  );
  const precompressionEnabled = precompressHtml ?? htmlPrecompressionEnabled();
  const source = resolve(sourceRoot);
  const output = resolve(outputDirectory);
  const manifestTarget = resolve(manifestPath);
  const moduleTarget = resolve(manifestModulePath);
  assertSafeGeneratedPath(source, output, "Output directory");
  assertSafeGeneratedPath(source, manifestTarget, "Manifest path");
  assertSafeGeneratedPath(source, moduleTarget, "Manifest module path");

  let selectedFiles = (fileList || trackedDeployableFiles(source))
    .map(normalizeRelativePath)
    .filter(isDeployableFile)
    .sort((left, right) => left.localeCompare(right, "en"));
  const retiredSeoArtifacts = selectedFiles.filter(isRetiredPublicSeoArtifactPath);
  invariant(
    retiredSeoArtifacts.length === 0,
    `Retired SEO artifact(s) remain in the static release selection: ${retiredSeoArtifacts.join(", ")}. Delete them from the repository.`,
  );
  invariant(selectedFiles.length > 0, "No deployable tracked files were found");
  invariant(new Set(selectedFiles).size === selectedFiles.length, "Deployable file list contains duplicates");
  invariant(selectedFiles.includes("index.html"), "The static artifact must include index.html");
  invariant(selectedFiles.includes("404.html"), "The static artifact must include 404.html");

  let quarantine = null;
  if (selectedFiles.includes("data/catalog.json")) {
    quarantine = loadProductionQuarantine(source);
    selectedFiles = selectedFiles.filter((relativePath) => (
      !isQuarantinedArtifactPath(relativePath, quarantine)
    ));
  }

  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });

  const sourceBytes = new Map();
  for (const relativePath of selectedFiles) {
    const sourcePath = resolve(source, relativePath);
    const sourceRelative = relative(source, sourcePath);
    invariant(sourceRelative && !sourceRelative.startsWith(`..${sep}`) && sourceRelative !== "..", `Source path escapes repository: ${relativePath}`);
    const metadata = await lstat(sourcePath);
    invariant(metadata.isFile() && !metadata.isSymbolicLink(), `Deployable source must be a regular file: ${relativePath}`);
    sourceBytes.set(relativePath, await readFile(sourcePath));
  }

  const publication = quarantine
    ? applyPublicProjection(sourceBytes, {
      catalog: JSON.parse((await readFile(resolve(source, "data/catalog.json"))).toString("utf8")),
      quarantine,
      sourceRoot: source,
    })
    : null;
  rewritePublishedIdentity(sourceBytes);
  let adminRuntime = null;
  if (sourceBytes.has("admin.html")) {
    adminRuntime = normalizeAdminRuntimeConfig({
      apiOrigin: adminApiOrigin,
      environment: adminEnvironment,
    });
    sourceBytes.set(
      "admin.html",
      Buffer.from(rewriteAdminRuntimeConfig(sourceBytes.get("admin.html").toString("utf8"), adminRuntime), "utf8"),
    );
  }
  // Stable source URLs remain available as revalidated compatibility assets.
  // Fingerprinted copies are constructed leaves-first so a changed dependency
  // deterministically changes every parent that embeds its URL.
  const artifactBytes = new Map(sourceBytes);
  const fingerprints = {};
  const addFingerprint = (stableUrlPath, bytes) => {
    const target = contentFingerprintedPath(stableUrlPath, bytes);
    const relativeTarget = urlPathToRelative(target);
    invariant(!artifactBytes.has(relativeTarget), `Generated fingerprint collides with source file: ${target}`);
    artifactBytes.set(relativeTarget, bytes);
    fingerprints[stableUrlPath] = target;
    return target;
  };

  // Publish only the projected categories. Pin each card payload before the
  // catalog and application so even an old service worker cannot substitute
  // its cached canonical JSON for a newly published set of questions.
  const catalogBytes = sourceBytes.get('data/catalog.json');
  if (catalogBytes) {
    const catalog = JSON.parse(catalogBytes.toString('utf8'));
    for (const category of catalog.categories || []) {
      invariant(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(category.slug), 'Invalid public category slug');
      const stable = `/data/${category.slug}.json`;
      const bytes = sourceBytes.get(urlPathToRelative(stable));
      invariant(bytes, `Public category requires its question payload: ${stable}`);
      category.assetPath = addFingerprint(stable, bytes);
    }
    const rewritten = Buffer.from(`${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
    artifactBytes.set('data/catalog.json', rewritten);
    addFingerprint('/data/catalog.json', rewritten);
  }

  for (const stableUrlPath of [
    ...SHARED_MODULES,
    "/privacy-consent.js",
    ...PAGE_RUNTIME_SCRIPTS,
    "/content-overrides.js",
    "/data/card-index.json",
    "/speech-quality.js",
    "/auth-security.css", "/profile.css",
    "/kids-state.js", "/kids-learning.css", "/data/kids/catalog.json",
    "/styles.css",
    "/site-navigation.js", "/account-gate.js",
    "/akshifha.css",
    ...AKSHIFHA_MODULE_DEPENDENCIES,
    "/privacy.css",
    "/admin-config.js",
    "/admin.css",
    "/battle-mode.css",
    "/search-leaderboard.css",
    "/data/search-index.en.json",
    "/data/search-index.ar.json",
  ]) {
    const bytes = sourceBytes.get(urlPathToRelative(stableUrlPath));
    if (bytes) addFingerprint(stableUrlPath, bytes);
  }

  const selectionSource = sourceBytes.get('battle-selection.js');
  if (selectionSource) {
    addFingerprint('/battle-selection.js', Buffer.from(rewriteSharedModuleImports(selectionSource.toString('utf8'), fingerprints), 'utf8'));
  }

  const battleSource = sourceBytes.get('battle-mode.js');
  if (battleSource) {
    let rewritten = battleSource.toString('utf8');
    const target = fingerprints['/battle-selection.js'];
    if (target) rewritten = replaceQuotedUrl(rewritten, './battle-selection.js', target).value;
    addFingerprint('/battle-mode.js', Buffer.from(rewritten, 'utf8'));
  }

  // Puzzle modules are ordered leaves-first. Propagate content hashes through
  // lazy imports as well as stylesheet URLs so open tabs never mix releases.
  for (const stable of [...ILLUSTRATION_MODULES, ...PUZZLE_ASSETS, ...PARTY_ASSETS]) {
    const source = sourceBytes.get(urlPathToRelative(stable));
    if (!source) continue;
    let text = source.toString("utf8");
    for (const dependency of [...SHARED_MODULES, ...ILLUSTRATION_MODULES, ...PUZZLE_ASSETS, ...PARTY_ASSETS]) {
      const target = fingerprints[dependency];
      if (!target) continue;
      text = replaceQuotedUrl(text, dependency, target).value;
      text = replaceQuotedUrl(text, `.${dependency}`, target).value;
    }
    addFingerprint(stable, Buffer.from(text, "utf8"));
  }

  const kidsSource = sourceBytes.get("kids-learning.js");
  if (kidsSource) {
    let rewritten = kidsSource.toString("utf8");
    for (const dependency of ["/kids-state.js", "/data/kids/catalog.json", "/speech-quality.js", ...SHARED_MODULES]) {
      invariant(fingerprints[dependency], `Kids runtime requires ${dependency}`);
      rewritten = replaceQuotedUrl(rewritten, dependency, fingerprints[dependency]).value;
    }
    addFingerprint("/kids-learning.js", Buffer.from(rewritten, "utf8"));
  }

  // The home page's riddle of the day reads the published Classic Riddles
  // payload, so pin it to this release's copy.
  const riddleDaySource = sourceBytes.get("riddle-of-the-day.js");
  if (riddleDaySource) {
    const dependency = "/data/classic-riddles.json";
    invariant(fingerprints[dependency], `Riddle of the day requires ${dependency}`);
    const rewritten = replaceQuotedUrl(riddleDaySource.toString("utf8"), dependency, fingerprints[dependency]).value;
    addFingerprint("/riddle-of-the-day.js", Buffer.from(rewritten, "utf8"));
  }

  const searchSource = sourceBytes.get("search-leaderboard.js");
  if (searchSource) {
    const rewritten = rewriteSharedModuleImports(rewriteSearchLeaderboard(searchSource.toString("utf8"), fingerprints), fingerprints);
    addFingerprint("/search-leaderboard.js", Buffer.from(rewritten, "utf8"));
  }

  // The profile panel loads its stylesheet by URL, so pin it the same way. The
  // stylesheet is optional at build time (fixtures may omit it; the panel
  // falls back to the shared styles), but when present it must be pinned.
  const enhancementsSource = sourceBytes.get("auth-enhancements.js");
  if (enhancementsSource) {
    let rewritten = enhancementsSource.toString('utf8');
    if (fingerprints['/profile.css']) rewritten = replaceQuotedUrl(rewritten, '/profile.css', fingerprints['/profile.css']).value;
    else invariant(!sourceBytes.has('profile.css'), 'profile.css exists but was not fingerprinted before auth-enhancements.js');
    addFingerprint('/auth-enhancements.js', Buffer.from(rewritten, 'utf8'));
  }

  const securitySource = sourceBytes.get("auth-security.js");
  if (securitySource) {
    invariant(fingerprints['/auth-security.css'], 'Admin security requires its stylesheet');
    const rewritten = replaceQuotedUrl(securitySource.toString('utf8'), '/auth-security.css', fingerprints['/auth-security.css']).value;
    addFingerprint('/auth-security.js', Buffer.from(rewritten, 'utf8'));
  }

  const applicationSource = sourceBytes.get("app.js");
  if (applicationSource) {
    const rewritten = rewriteApplication(applicationSource.toString("utf8"), fingerprints);
    addFingerprint("/app.js", Buffer.from(rewritten, "utf8"));
  }

  const akshifhaSource = sourceBytes.get("akshifha.js");
  if (akshifhaSource) {
    const rewritten = rewriteAkshifhaApplication(akshifhaSource.toString("utf8"), fingerprints);
    addFingerprint("/akshifha.js", Buffer.from(rewritten, "utf8"));
  }

  const adminSource = sourceBytes.get("admin.js");
  if (adminSource) addFingerprint("/admin.js", Buffer.from(rewriteApplication(adminSource.toString('utf8'), fingerprints), 'utf8'));

  const availableFiles = new Set(sourceBytes.keys());
  for (const relativePath of selectedFiles.filter((value) => value.endsWith(".html"))) {
    const rewritten = upgradeResponsiveImages(rewriteHtmlAssetReferences(
      sourceBytes.get(relativePath).toString("utf8"),
      relativePath,
      fingerprints,
    ), availableFiles);
    artifactBytes.set(relativePath, Buffer.from(rewritten, "utf8"));
  }

  let sourceGraphId = artifactGraphDigest(artifactBytes);
  let offlineCacheIdentity = null;
  if (sourceBytes.has("sw.js")) {
    const template = rewriteServiceWorkerTemplate(sourceBytes.get("sw.js").toString("utf8"), fingerprints);
    artifactBytes.set("sw.js", Buffer.from(template, "utf8"));
    sourceGraphId = artifactGraphDigest(artifactBytes);
    offlineCacheIdentity = `sg-${sourceGraphId}`;
    const serviceWorker = template.replace(CACHE_IDENTITY_PLACEHOLDER, offlineCacheIdentity);
    invariant(!serviceWorker.includes(CACHE_IDENTITY_PLACEHOLDER), "Service-worker cache identity placeholder was not resolved");
    artifactBytes.set("sw.js", Buffer.from(serviceWorker, "utf8"));
  }

  if (quarantine && publication) {
    assertPublicProjection(artifactBytes, { publication, quarantine });
  }
  assertPublicSeoReleaseSafety(artifactBytes, {
    // Unit fixtures use a deliberately minimal file graph. The deployed
    // repository build must always prove robots, sitemap, canonical coverage,
    // current branding, and the absence of retired SEO output together.
    requireMetadata: source === REPOSITORY_ROOT,
  });
  // The offline cache identity above describes the source graph only; the
  // compressed copies are derived from it. The build ID below covers them.
  const htmlPrecompression = await addPrecompressedHtml(artifactBytes, { enabled: precompressionEnabled });

  const files = {};
  const routes = {};
  const aliases = {};
  const inlineScripts = {};
  let totalBytes = 0;

  for (const [relativePath, bytes] of [...artifactBytes].sort(([left], [right]) => left.localeCompare(right, "en"))) {
    const digest = sha256(bytes);
    const urlPath = physicalUrlPath(relativePath);
    files[urlPath] = { sha256: digest, bytes: bytes.length };
    totalBytes += bytes.length;

    const destination = resolve(output, relativePath);
    invariant(relative(output, destination) && !relative(output, destination).startsWith(`..${sep}`), `Output path escapes artifact: ${relativePath}`);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes);

    if (relativePath.endsWith(".html") && !isGoogleVerificationAsset(relativePath, bytes)) {
      const html = bytes.toString("utf8");
      const route = relativePath === "404.html" ? "/__404__" : htmlCanonicalPath(relativePath, html);
      invariant(!routes[route], `Multiple HTML files resolve to ${route}: ${routes[route]} and ${urlPath}`);
      routes[route] = urlPath;
      inlineScripts[route] = inlineScriptHashes(html);
      if (relativePath !== "404.html" && route !== urlPath) aliases[urlPath] = route;
    }
  }

  // Arabic pages use directory canonicals, but older links may use the
  // equivalent `.html` spelling. Declare those spellings explicitly so the
  // Worker can normalize them before the static-assets binding sees them.
  for (const route of Object.keys(routes)) {
    if (!route.startsWith("/ar/") || route === "/ar/" || !route.endsWith("/")) continue;
    const alias = `${route.slice(0, -1)}.html`;
    invariant(!files[alias] && !routes[alias] && !aliases[alias], `Arabic HTML alias collides with the release graph: ${alias}`);
    aliases[alias] = route;
  }

  // Normalize both common slash spellings against each route's canonical form.
  // Arabic directory routes require a trailing slash, while flat English routes
  // omit it. Keep this manifest-driven so removed and quarantined routes retain
  // their 404/410 behavior.
  for (const route of Object.keys(routes)) {
    if (route === "/" || route.split("/").at(-1)?.includes(".")) continue;
    const alias = route.endsWith("/") ? route.slice(0, -1) : `${route}/`;
    invariant(!files[alias] && !routes[alias] && !aliases[alias], `Trailing-slash alias collides with the release graph: ${alias}`);
    aliases[alias] = route;
  }

  for (const [alias, target] of Object.entries(aliases)) {
    invariant(!aliases[target], `Alias ${alias} points to another alias ${target}`);
    invariant(Boolean(routes[target]), `Alias ${alias} points to an unknown route ${target}`);
  }

  const fileCount = Object.keys(files).length;
  invariant(
    fileCount <= STATIC_ASSET_LIMITS.files,
    `Static artifact has ${fileCount} files; the Workers Free plan allows ${STATIC_ASSET_LIMITS.files} per version`,
  );
  for (const [path, record] of Object.entries(files)) {
    invariant(record.bytes <= STATIC_ASSET_LIMITS.bytesPerFile, `${path} exceeds the 25 MiB static asset limit`);
  }

  const buildHasher = createHash("sha256");
  if (quarantine) {
    buildHasher.update("production-publication-policy\0").update(quarantine.policySha256).update("\0");
  }
  for (const [path, record] of Object.entries(files).sort(([left], [right]) => left.localeCompare(right, "en"))) {
    buildHasher.update(path).update("\0").update(record.sha256).update("\0");
  }
  const buildId = buildHasher.digest("hex");
  const manifest = {
    formatVersion: 2,
    service: "jakh-site",
    buildId,
    sourceGraphId,
    offlineCacheIdentity,
    fileCount,
    totalBytes,
    files,
    htmlPrecompression,
    fingerprints: Object.fromEntries(
      Object.entries(fingerprints).sort(([left], [right]) => left.localeCompare(right, "en")),
    ),
    routes,
    aliases,
    inlineScripts,
    ...(adminRuntime ? { adminRuntime } : {}),
    ...(quarantine && publication ? {
      publication: {
        state: "safety-quarantine-active",
        policySha256: quarantine.policySha256,
        fullQuestions: publication.publicQuestions + quarantine.manifest.totalCards,
        publicQuestions: publication.publicQuestions,
        quarantinedQuestions: quarantine.manifest.totalCards,
        publicCategories: publication.publicCategories,
        quarantinedCategories: [...quarantine.categorySlugs],
      },
    } : {}),
  };
  validateFingerprintManifest(manifest);
  validatePrecompressionManifest(manifest);

  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  await mkdir(dirname(manifestTarget), { recursive: true });
  await writeFile(manifestTarget, serialized, "utf8");
  await mkdir(dirname(moduleTarget), { recursive: true });
  // V8 parses a large JSON string faster than the same object literal, which
  // keeps the Worker's startup time down as the release inventory grows.
  await writeFile(moduleTarget, `// Generated by scripts/build-static-site.mjs. Do not edit.\nexport default JSON.parse(${JSON.stringify(JSON.stringify(manifest))});\n`, "utf8");
  return manifest;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const sourceRoot = options.source ? resolve(options.source) : REPOSITORY_ROOT;
  const outputDirectory = options.output ? resolve(options.output) : DEFAULT_OUTPUT_DIRECTORY;
  const manifestPath = options.manifest ? resolve(options.manifest) : DEFAULT_MANIFEST_PATH;
  const manifestModulePath = options.module ? resolve(options.module) : DEFAULT_MANIFEST_MODULE_PATH;
  const precompressOption = options["precompress-html"];
  invariant(
    precompressOption === undefined || ["on", "off"].includes(precompressOption),
    "--precompress-html must be on or off",
  );
  const manifest = await buildStaticSite({
    sourceRoot,
    outputDirectory,
    manifestPath,
    manifestModulePath,
    adminApiOrigin: options["admin-api-origin"],
    adminEnvironment: options["admin-environment"],
    precompressHtml: precompressOption === undefined ? undefined : precompressOption === "on",
  });
  const precompressedPages = Object.keys(manifest.htmlPrecompression.variants).length;
  process.stdout.write(
    `Built ${manifest.fileCount} static files (${manifest.totalBytes} bytes) as ${manifest.buildId}.\n`
    + (manifest.htmlPrecompression.enabled
      ? `Precompressed ${precompressedPages} HTML pages (${manifest.htmlPrecompression.encodings.join(", ")}).\n`
      : "HTML precompression is off.\n"),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
}
