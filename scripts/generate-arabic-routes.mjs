import { applyShareImage } from "./share-images.mjs";
import { puzzleMarkup } from './puzzle-markup.mjs';
import { partyDirectory } from '../party-games-markup.js';
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { PRIMARY_SITE_ORIGIN, rewritePublicSiteIdentity } from "./public-site-identity.mjs";
import { AR_COUNT, arabicCount } from "../arabic-count.js";
import { siteHeader, navigationScript } from "./site-navigation-markup.mjs";
import {
  RIDDLE_ARABIA_GAME_CATALOG,
  RIDDLE_ARABIA_PUZZLE_CATALOG,
  RIDDLE_ARABIA_SEO_PAGES,
} from "./riddlearabia-seo.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");
const SITE_ORIGIN = PRIMARY_SITE_ORIGIN;
// Public page slug and the stable translation registration ID of each classic
// game. Renamed games keep their original registration ID (see
// site-worker/src/seo-route-migrations.js), so only the address changes.
const GAMES = [
  { slug: "chess", id: "chess" },
  { slug: "code-breaker", id: "mastermind" },
  { slug: "go", id: "go" },
  { slug: "reversi", id: "reversi" },
  { slug: "spy-words", id: "codenames" },
  { slug: "island-traders", id: "catan" },
  { slug: "backgammon", id: "backgammon" },
  { slug: "triple-match", id: "set" },
  { slug: "fireworks", id: "hanabi" },
  { slug: "alliances", id: "diplomacy" },
];

const PAGE_ROUTES = [
  {
    source: "index.html",
    output: "ar/index.html",
    englishPath: "/",
    arabicPath: "/ar/",
    runtime: "app",
    title: "ألغاز عربية مع الحل وأسئلة ثقافية وألعاب مجانية | ريدل أرابيا",
    description: "أكثر من 100 لغز مجاني مع الحل، وأسئلة ثقافية في 48 موضوعاً، وكلمات متقاطعة وسودوكو وألعاب كلمات. بالعربية والإنجليزية.",
    // Page-only Arabic copy for data-i18n-local elements. It lives here, not in
    // app.js, because the Arabic home page is static and app.js is at its
    // initial-load size budget (owner request, 29 Dec 2026: Ramadan link).
    localText: {
      homeRamadanTitle: "فوازير رمضان 2027",
      homeRamadanMeta: "30 فزورة مع الحل، واحدة لكل ليلة",
    },
  },
  {
    source: "mind-lab.html",
    output: "ar/mind-lab/index.html",
    englishPath: "/mind-lab",
    arabicPath: "/ar/mind-lab/",
    runtime: "app",
    title: "ألغاز وأسئلة معلومات عامة وثقافية | ريدل أرابيا",
    description: "تصفّح ألغازاً وأسئلة معلومات عامة بالعربية والإنجليزية في 48 موضوعاً، من العلوم والتاريخ إلى الثقافة والمنطق. اختر سؤالك وخمّن ثم اعرض الإجابة.",
  },
  {
    source: "play.html",
    output: "ar/play/index.html",
    englishPath: "/play",
    arabicPath: "/ar/play/",
    runtime: "app",
    title: "ألعاب كلمات وألغاز بالعربية والإنجليزية | ريدل أرابيا",
    description: "العب ألعاب كلمات وكلمات متقاطعة وسودوكو مجاناً بالعربية والإنجليزية. جرّب ألغاز اليوم المتناوبة أو ادعُ صديقاً إلى مبارزة الكلمات، بلا تنزيل.",
  },
  {
    source: "daily.html",
    output: "ar/daily/index.html",
    englishPath: "/daily",
    arabicPath: "/ar/daily/",
    runtime: "app",
    title: "تحدي الخلطة | ريدل أرابيا",
    description: "عشر بطاقات أسئلة عشوائية من بين 48 موضوعًا في ريدل أرابيا. اختر المستوى، واكشف كل إجابة، واعرف كم سؤالًا تعرف.",
  },
  {
    source: "akshifha.html",
    output: "ar/games/akshifha/index.html",
    englishPath: "/akshifha",
    arabicPath: "/ar/games/akshifha/",
    runtime: "akshifha",
  },
  {
    source: "privacy.html",
    output: "ar/privacy/index.html",
    englishPath: "/privacy",
    arabicPath: "/ar/privacy/",
    runtime: "privacy",
    title: "مركز الخصوصية | ريدل أرابيا",
    description: "تحكّم في القياس، ونزّل بيانات حساب ريدل أرابيا، واحذف حسابك نهائياً، واقرأ إشعار الخصوصية ثنائي اللغة.",
  },
  ...GAMES.map(({ slug, id }) => ({
    source: `${slug}.html`,
    output: `ar/games/${slug}/index.html`,
    englishPath: `/${slug}`,
    arabicPath: `/ar/games/${slug}/`,
    runtime: "game",
    game: id,
  })),
];

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replaceAll("`", "&#96;");
}

function decodeHtmlAttribute(value) {
  return String(value ?? "")
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
}

function extractObject(source, marker, label) {
  const markerIndex = typeof marker === "string" ? source.indexOf(marker) : source.search(marker);
  if (markerIndex < 0) throw new Error(`${label}: translation marker was not found`);
  const start = source.indexOf("{", markerIndex);
  if (start < 0) throw new Error(`${label}: translation object has no opening brace`);

  let depth = 0;
  let quote = "";
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "/" && next === "/") {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        const literal = source.slice(start, index + 1);
        return vm.runInNewContext(`(${literal})`, Object.create(null), { timeout: 1_000 });
      }
    }
  }
  throw new Error(`${label}: translation object is not balanced`);
}

function extractGameTranslations(source, slug) {
  const registration = new RegExp(`JakhGameI18n\\.register\\(\\s*["']${slug}["']\\s*,`, "u");
  const scripts = source.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/giu);
  for (const match of scripts) {
    const attributes = match[1] || "";
    const code = match[2] || "";
    if (/type=["']application\/ld\+json["']/iu.test(attributes) || !registration.test(code)) continue;
    let captured = null;
    const sandbox = {
      JakhGameI18n: {
        register(id, translations) {
          if (id === slug) captured = translations;
        },
      },
    };
    vm.runInNewContext(code, sandbox, { timeout: 1_000 });
    if (captured) return captured;
  }
  throw new Error(`${slug}.html: registration translations were not found`);
}

const appMessages = extractObject(read("app.js"), "const UI =", "app.js").ar;
const siteI18n = read("site-i18n.js");
const siteCommon = extractObject(siteI18n, "const COMMON =", "site-i18n.js COMMON").ar;
const sitePages = extractObject(siteI18n, "const PAGES =", "site-i18n.js PAGES");
const gameCommon = extractObject(read("game-i18n.js"), "var COMMON =", "game-i18n.js COMMON").ar;
const privacyMessages = extractObject(read("privacy-page.js"), "const copy =", "privacy-page.js copy").ar;
const akshifhaMessages = extractObject(read("akshifha-copy.js"), "const AKSHIFHA_UI =", "akshifha-copy.js").ar;
const catalog = JSON.parse(read("data/catalog.json"));
const categoriesBySlug = new Map((catalog.categories || []).map((category) => [category.slug, category]));
const sectionsByKey = new Map((catalog.sections || []).map((section) => [section.key, section]));

function messagesFor(route, source) {
  if (route.runtime === "app") return appMessages;
  if (route.runtime === "site") return { ...siteCommon, ...(sitePages[route.page]?.ar || {}) };
  if (route.runtime === "game") return { ...gameCommon, ...extractGameTranslations(source, route.game).ar };
  if (route.runtime === "privacy") return privacyMessages;
  if (route.runtime === "akshifha") return akshifhaMessages;
  return {};
}

function replaceAttribute(tag, attribute, value) {
  const encoded = escapeAttribute(value);
  const matcher = new RegExp(`\\s${attribute}=(?:"[^"]*"|'[^']*')`, "iu");
  if (matcher.test(tag)) return tag.replace(matcher, ` ${attribute}="${encoded}"`);
  return tag.replace(
    /\s*(\/?)>$/u,
    (_closing, selfClosing) => ` ${attribute}="${encoded}"${selfClosing ? " />" : ">"}`,
  );
}

// Elements marked data-i18n-local take their Arabic text from the route's own
// localText map. Every key must be present, so a new English-only element can
// never reach the Arabic page untranslated.
function localizeLocalText(html, route) {
  return html.replace(
    /(<([a-z][\w:-]*)\b[^>]*\bdata-i18n-local=(['"])([^'"]+)\3[^>]*>)([\s\S]*?)(<\/\2>)/giu,
    (match, opening, tagName, quote, key, content, closing) => {
      const value = route.localText?.[key];
      if (typeof value !== "string") throw new Error(`${route.source}: data-i18n-local="${key}" has no Arabic text in localText`);
      return `${opening}${escapeHtml(value)}${closing}`;
    },
  );
}

function localizeDataAttributes(html, messages) {
  html = html.replace(
    /(<([a-z][\w:-]*)\b[^>]*\bdata-i18n=(['"])([^'"]+)\3[^>]*>)([\s\S]*?)(<\/\2>)/giu,
    (match, opening, tagName, quote, key, content, closing) => {
      const value = messages[key];
      return typeof value === "string" ? `${opening}${escapeHtml(value)}${closing}` : match;
    },
  );
  html = html.replace(
    /(<([a-z][\w:-]*)\b[^>]*\bdata-i18n-html=(['"])([^'"]+)\3[^>]*>)([\s\S]*?)(<\/\2>)/giu,
    (match, opening, tagName, quote, key, content, closing) => {
      const value = messages[key];
      return typeof value === "string" ? `${opening}${value}${closing}` : match;
    },
  );
  html = html.replace(/<[a-z][^>]*\bdata-i18n-(?:aria-label|title|placeholder)=(?:"[^"]*"|'[^']*')[^>]*>/giu, (tag) => {
    const mappings = [
      ["data-i18n-aria-label", "aria-label"],
      ["data-i18n-title", "title"],
      ["data-i18n-placeholder", "placeholder"],
    ];
    let localized = tag;
    for (const [dataAttribute, targetAttribute] of mappings) {
      const key = localized.match(new RegExp(`${dataAttribute}=(?:"([^"]+)"|'([^']+)')`, "iu"));
      if (!key) continue;
      const value = messages[key[1] || key[2]];
      if (typeof value === "string") localized = replaceAttribute(localized, targetAttribute, value);
    }
    return localized;
  });
  return html;
}

function replaceMetaContent(html, selector, value) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const matcher = new RegExp(`<meta\\b(?=[^>]*\\b(?:name|property)=["']${escapedSelector}["'])[^>]*>`, "iu");
  if (!matcher.test(html)) return html;
  return html.replace(matcher, (tag) => replaceAttribute(tag, "content", value));
}

function setRouteLanguage(html) {
  html = html.replace(/<html\b[^>]*>/iu, (tag) => {
    let updated = replaceAttribute(tag, "lang", "ar");
    updated = replaceAttribute(updated, "dir", "rtl");
    return updated;
  });
  return html.replace(/<body\b[^>]*>/iu, (tag) => replaceAttribute(tag, "data-route-lang", "ar"));
}

function setMetadata(html, route, title, description) {
  const canonical = `${SITE_ORIGIN}${route.arabicPath}`;
  const english = `${SITE_ORIGIN}${route.englishPath}`;
  html = html.replace(/<title>[\s\S]*?<\/title>/iu, `<title>${escapeHtml(title)}</title>`);
  html = replaceMetaContent(html, "description", description);
  html = replaceMetaContent(html, "og:title", title);
  html = replaceMetaContent(html, "og:description", description);
  html = replaceMetaContent(html, "og:url", canonical);
  html = replaceMetaContent(html, "og:locale", "ar_AE");
  html = replaceMetaContent(html, "og:locale:alternate", "en_US");
  html = replaceMetaContent(html, "og:image:alt", "ريدل أرابيا — ألغاز واختبارات وألعاب ذهنية بالعربية والإنجليزية");
  html = replaceMetaContent(html, "twitter:title", title);
  html = replaceMetaContent(html, "twitter:description", description);
  html = replaceMetaContent(html, "twitter:image:alt", "ريدل أرابيا — ألغاز واختبارات وألعاب ذهنية بالعربية والإنجليزية");

  if (!/<meta\b(?=[^>]*\bproperty=["']og:locale["'])[^>]*>/iu.test(html)) {
    html = html.replace(
      /(<meta\b(?=[^>]*\bproperty=["']og:site_name["'])[^>]*>)/iu,
      `$1\n    <meta property="og:locale" content="ar_AE" />\n    <meta property="og:locale:alternate" content="en_US" />`,
    );
  } else if (!/<meta\b(?=[^>]*\bproperty=["']og:locale:alternate["'])[^>]*>/iu.test(html)) {
    html = html.replace(
      /(<meta\b(?=[^>]*\bproperty=["']og:locale["'])[^>]*>)/iu,
      `$1\n    <meta property="og:locale:alternate" content="en_US" />`,
    );
  }

  html = html.replace(/\s*<link\b(?=[^>]*\brel=["']alternate["'])(?=[^>]*\bhreflang=)[^>]*>/giu, "");
  const alternates = [
    `    <link rel="alternate" hreflang="en" href="${english}" />`,
    `    <link rel="alternate" hreflang="ar" href="${canonical}" />`,
    `    <link rel="alternate" hreflang="x-default" href="${english}" />`,
  ].join("\n");
  const canonicalMatcher = /<link\b(?=[^>]*\brel=["']canonical["'])[^>]*>/iu;
  if (!canonicalMatcher.test(html)) throw new Error(`${route.source}: canonical link is missing`);
  html = html.replace(canonicalMatcher, (tag) => `${replaceAttribute(tag, "href", canonical)}\n${alternates}`);
  return html;
}

function localizeStructuredData(html, route, title, description) {
  const canonical = `${SITE_ORIGIN}${route.arabicPath}`;
  return html.replace(
    /(<script\b[^>]*type=["']application\/ld\+json["'][^>]*>)([\s\S]*?)(<\/script>)/giu,
    (match, opening, jsonSource, closing) => {
      let data;
      try {
        data = JSON.parse(jsonSource);
      } catch {
        return match;
      }
      const updatePage = (node) => {
        if (!node || typeof node !== "object" || Array.isArray(node)) return;
        const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
        if (types.some((type) => ["WebPage", "CollectionPage", "AboutPage"].includes(type))
          || (["game", "akshifha"].includes(route.runtime) && types.includes("VideoGame"))) {
          node.url = canonical;
          if (typeof node["@id"] === "string" && /#webpage$/u.test(node["@id"])) node["@id"] = `${canonical}#webpage`;
          node.name = types.includes("VideoGame") ? title.split(/\s*[—|]\s*/u)[0] : title;
          node.description = description;
          node.inLanguage = "ar";
        }
        if (types.includes("ItemList") && route.runtime === "app" && route.arabicPath === "/ar/play/") {
          node.name = "ألعاب متصفح مجانية من ريدل أرابيا";
          const gameNames = Object.fromEntries([
            ...RIDDLE_ARABIA_PUZZLE_CATALOG.map((game) => [game.paths.en, game.names.ar]),
            ...RIDDLE_ARABIA_GAME_CATALOG.map((game) => [`/${game.slug}`, game.names.ar]),
          ]);
          for (const entry of node.itemListElement || []) {
            const englishUrl = entry?.url || entry?.item?.url;
            if (typeof englishUrl !== "string") continue;
            const pathname = new URL(englishUrl, SITE_ORIGIN).pathname.replace(/\/$/u, "") || "/";
            const arabicPath = sharedArabicRoutes.get(pathname);
            if (arabicPath && entry.url) entry.url = `${SITE_ORIGIN}${arabicPath}`;
            if (arabicPath && entry.item?.url) entry.item.url = `${SITE_ORIGIN}${arabicPath}`;
            if (gameNames[pathname] && entry.name) entry.name = gameNames[pathname];
            if (gameNames[pathname] && entry.item?.name) entry.item.name = gameNames[pathname];
          }
        }
      };
      if (Array.isArray(data?.["@graph"])) data["@graph"].forEach(updatePage);
      else updatePage(data);
      return `${opening}\n${JSON.stringify(data, null, 2).replaceAll("</", "<\\/")}\n    ${closing}`;
    },
  );
}

function normalizeResourcePaths(html) {
  const replacements = [
    [/(\b(?:src|href|srcset)=["'])assets\//giu, "$1/assets/"],
    [/(\bsrc=["'])game-i18n\.js/giu, "$1/game-i18n.js"],
    [/(\bsrc=["'])app\.js/giu, "$1/app.js"],
    [/(\bsrc=["'])akshifha\.js/giu, "$1/akshifha.js"],
    [/(\bsrc=["'])site-i18n\.js/giu, "$1/site-i18n.js"],
    [/(\bsrc=["'])(site-navigation|daily-challenge)\.js/giu, "$1/$2.js"],
    [/(\bsrc=["'])privacy-(?:consent|page)\.js/giu, (match) => match.replace('="', '="/').replace("='", "='/")],
    [/(\bhref=["'])styles\.css/giu, "$1/styles.css"],
    [/(\bhref=["'])akshifha\.css/giu, "$1/akshifha.css"],
    [/(\bhref=["'])privacy\.css/giu, "$1/privacy.css"],
    [/(\bhref=["'])manifest\.webmanifest/giu, "$1/manifest.webmanifest"],
  ];
  for (const [matcher, replacement] of replacements) html = html.replace(matcher, replacement);
  return html;
}

const sharedArabicRoutes = new Map(PAGE_ROUTES.map((route) => [route.englishPath, route.arabicPath]));
sharedArabicRoutes.set("/index.html", "/ar/");
// Collections and About are authored by the dedicated Riddle Arabia SEO
// generator. Keep them in the navigation map without letting this legacy
// shared-route transform overwrite their original Arabic editorial pages.
sharedArabicRoutes.set("/collections", "/ar/collections/");
sharedArabicRoutes.set("/collections.html", "/ar/collections/");
sharedArabicRoutes.set("/about", "/ar/about/");
sharedArabicRoutes.set("/about.html", "/ar/about/");
for (const page of RIDDLE_ARABIA_SEO_PAGES) {
  sharedArabicRoutes.set(page.paths.en, page.paths.ar);
  sharedArabicRoutes.set(`${page.paths.en}.html`, page.paths.ar);
}
for (const puzzle of RIDDLE_ARABIA_PUZZLE_CATALOG) {
  sharedArabicRoutes.set(puzzle.paths.en, puzzle.paths.ar);
  sharedArabicRoutes.set(`${puzzle.paths.en}.html`, puzzle.paths.ar);
}
for (const game of RIDDLE_ARABIA_GAME_CATALOG) {
  sharedArabicRoutes.set(`/${game.slug}`, `/ar/games/${game.slug}/`);
  sharedArabicRoutes.set(`/${game.slug}.html`, `/ar/games/${game.slug}/`);
}
for (const route of PAGE_ROUTES) {
  if (route.englishPath !== "/") sharedArabicRoutes.set(`${route.englishPath}.html`, route.arabicPath);
}
for (const slug of categoriesBySlug.keys()) {
  sharedArabicRoutes.set(`/${slug}`, `/ar/topics/${slug}/`);
  sharedArabicRoutes.set(`/${slug}.html`, `/ar/topics/${slug}/`);
}

function splitInternalUrl(value) {
  const match = String(value).match(/^([^?#]*)(\?[^#]*)?(#.*)?$/u);
  if (!match) return null;
  return { pathname: match[1], search: match[2] || "", hash: match[3] || "" };
}

function stripRetiredLanguage(search) {
  if (!search) return "";
  const params = new URLSearchParams(search.slice(1));
  params.delete("lang");
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function localizeInternalLinks(html) {
  html = html.replace(/<a\b(?=[^>]*\bdata-href-ar=(?:"[^"]+"|'[^']+'))[^>]*>/giu, (tag) => {
    const value = tag.match(/\bdata-href-ar=(?:"([^"]+)"|'([^']+)')/iu);
    return value ? replaceAttribute(tag, "href", decodeHtmlAttribute(value[1] || value[2])) : tag;
  });
  return html.replace(/\bhref=(['"])([^'"]+)\1/giu, (attribute, quote, value) => {
    if (!value.startsWith("/") || value.startsWith("//")) return attribute;
    const parts = splitInternalUrl(value);
    if (!parts) return attribute;
    const target = sharedArabicRoutes.get(parts.pathname.replace(/\/$/u, "") || "/")
      || sharedArabicRoutes.get(parts.pathname);
    if (!target) return attribute;
    return `href=${quote}${target}${stripRetiredLanguage(parts.search)}${parts.hash}${quote}`;
  });
}

function localizeSharedNavigation(html, route) {
  const active = route.englishPath === "/" ? "home"
    : route.englishPath === "/mind-lab" ? "library"
      : route.englishPath === "/daily" ? "daily"
        : route.englishPath === "/play" || route.runtime === "game" || route.runtime === "akshifha" ? "games" : "";
  // Render last: generic internal-link localization must not change the
  // explicit English equivalent into a link back to the same Arabic page.
  html = html.replace(/<header\b[^>]*\bclass="[^"]*\bsite-header\b[^"]*"[^>]*>[\s\S]*?<\/header>/iu,
    siteHeader({ lang: "ar", alternate: route.englishPath, active }));
  html = html.replace(/(<a\b(?![^>]*\bdata-i18n=)[^>]*\bclass="[^"]*\bskip-link\b[^"]*"[^>]*>)[\s\S]*?(<\/a>)/iu,
    `$1${escapeHtml(siteCommon.skipMain)}$2`);
  html = html.replace(/<nav\b[^>]*\bclass="[^"]*\bfooter-site-links\b[^"]*"[^>]*>/giu,
    (tag) => replaceAttribute(tag, "aria-label", siteCommon.footerInfoLabel));
  if (!/<script\b[^>]*\bsrc=["']\/site-navigation\.js(?:[?"'])/iu.test(html)) {
    html = html.replace(/<\/head>/iu, `    ${navigationScript}\n  </head>`);
  }
  return html;
}

function localizePrivacyOptions(html) {
  return html.replace(/<option\b(?=[^>]*\bdata-label-ar=(?:"[^"]+"|'[^']+'))[^>]*>[\s\S]*?<\/option>/giu, (option) => {
    const value = option.match(/\bdata-label-ar=(?:"([^"]+)"|'([^']+)')/iu);
    return value ? option.replace(/>[\s\S]*<\/option>$/iu, `>${escapeHtml(value[1] || value[2])}</option>`) : option;
  });
}

function annotateLanguageOptions(html) {
  return html.replace(/<option\b[^>]*\bvalue=(['"])(en|ar)\1[^>]*>/giu, (option, quote, lang) => {
    let annotated = replaceAttribute(option, "lang", lang);
    annotated = replaceAttribute(annotated, "dir", lang === "ar" ? "rtl" : "ltr");
    return annotated;
  });
}

function replaceInnerByClass(block, className, value) {
  const matcher = new RegExp(`(<([a-z][\\w:-]*)\\b[^>]*\\bclass=(['"])[^'"]*\\b${className}\\b[^'"]*\\3[^>]*>)[\\s\\S]*?(<\\/\\2>)`, "iu");
  return block.replace(matcher, (match, opening, tagName, quote, closing) => `${opening}${escapeHtml(value)}${closing}`);
}

function localizeMindLabDirectory(html) {
  for (const [slug, category] of categoriesBySlug) {
    const cardMatcher = new RegExp(
      `<a\\b(?=[^>]*\\bclass=(?:"[^"]*\\bcategory-card\\b[^"]*"|'[^']*\\bcategory-card\\b[^']*'))(?=[^>]*\\bhref=(?:"/${slug}(?:\\.html)?"|'/${slug}(?:\\.html)?'))[^>]*>[\\s\\S]*?<\\/a>`,
      "iu",
    );
    html = html.replace(cardMatcher, (card) => {
      const title = category.title?.ar || category.title?.en || slug;
      const topics = (category.topics || [])
        .slice(0, 3)
        .map((topic) => topic.ar || topic.en)
        .filter(Boolean)
        .join(" · ");
      let localized = card.replace(/\bhref=(['"])[^'"]+\1/iu, `href="/ar/topics/${slug}/"`);
      localized = replaceAttribute(localized, "aria-label", title);
      localized = replaceInnerByClass(localized, "category-title", title);
      if (topics) localized = replaceInnerByClass(localized, "category-card-topics", topics);
      localized = replaceInnerByClass(localized, "category-card-label", arabicCount(category.count, AR_COUNT.question));
      localized = replaceInnerByClass(localized, "category-card-enter", "استكشف");
      return localized;
    });
  }

  const listedMembers = (section) => (section?.members || [])
    .map((slug) => categoriesBySlug.get(slug))
    .filter((category) => category && category.listedInDirectory !== false);
  for (const [key, section] of sectionsByKey) {
    const categories = listedMembers(section);
    const questionCount = categories.reduce((total, category) => total + Number(category.count || 0), 0);
    const sectionMatcher = new RegExp(`<section\\b(?=[^>]*\\bid=["']section-${key}["'])[^>]*>[\\s\\S]*?<\\/section>`, "iu");
    html = html.replace(sectionMatcher, (block) => {
      let localized = block.replace(/(<h3>)[\s\S]*?(<\/h3>)/iu, `$1${escapeHtml(section.title?.ar || section.title?.en || key)}$2`);
      localized = localized.replace(/(<div><h3>[\s\S]*?<\/h3><p>)[\s\S]*?(<\/p><\/div>)/iu, `$1${escapeHtml(section.description?.ar || section.description?.en || "")}$2`);
      localized = replaceInnerByClass(localized, "directory-section-count", `${arabicCount(categories.length, AR_COUNT.topic)} · ${arabicCount(questionCount, AR_COUNT.question)}`);
      return localized;
    });
  }

  const tabTitles = new Map([["all", "كل الموضوعات"], ...[...sectionsByKey].map(([key, section]) => [key, section.title?.ar || section.title?.en || key])]);
  for (const [key, title] of tabTitles) {
    const tabMatcher = new RegExp(`<button\\b(?=[^>]*\\bdata-cluster=["']${key}["'])[^>]*>[\\s\\S]*?<\\/button>`, "iu");
    html = html.replace(tabMatcher, (block) => {
      const count = key === "all"
        ? [...sectionsByKey.values()].reduce((total, entry) => total + listedMembers(entry).length, 0)
        : listedMembers(sectionsByKey.get(key)).length;
      let localized = replaceAttribute(block, "aria-label", title);
      localized = replaceInnerByClass(localized, "ml-cluster-tab-name", title);
      localized = replaceInnerByClass(localized, "ml-cluster-tab-count", arabicCount(count, AR_COUNT.topic));
      return localized;
    });
  }
  return html;
}

function renderRoute(route) {
  const source = read(route.source);
  const translations = messagesFor(route, source);
  const title = route.title || translations.metaTitle;
  const description = route.description || translations.metaDescription;
  if (!title || !description) throw new Error(`${route.source}: Arabic title and description are required`);

  let html = source;
  html = setRouteLanguage(html);
  html = setMetadata(html, route, title, description);
  html = localizeStructuredData(html, route, title, description);
  html = localizeDataAttributes(html, translations);
  html = localizeLocalText(html, route);
  if (route.arabicPath === "/ar/mind-lab/") html = localizeMindLabDirectory(html);
  if (route.runtime === "privacy") html = localizePrivacyOptions(html);
  html = annotateLanguageOptions(html);
  html = normalizeResourcePaths(html);
  html = localizeInternalLinks(html);
  html = localizeSharedNavigation(html, route);
  if (route.englishPath === "/play") {
    html = html.replace(/<!-- puzzle-room:start -->[\s\S]*?<!-- puzzle-room:end -->/u, puzzleMarkup("ar"));
    html = html.replace(/<!-- party-directory:start -->[\s\S]*?<!-- party-directory:end -->/u, `<!-- party-directory:start -->\n${partyDirectory("ar")}\n<!-- party-directory:end -->`);
  }
  return applyShareImage(rewritePublicSiteIdentity(html.endsWith("\n") ? html : `${html}\n`));
}

const stale = [];
let written = 0;
for (const route of PAGE_ROUTES) {
  const content = renderRoute(route);
  const target = path.join(root, route.output);
  const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
  if (current === content) continue;
  if (checkOnly) {
    stale.push(route.output);
    continue;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  written += 1;
}

if (stale.length) {
  console.error(`Arabic shared routes are stale or missing (${stale.length}):`);
  for (const relativePath of stale) console.error(`- ${relativePath}`);
  process.exitCode = 1;
} else if (checkOnly) {
  console.log(`Arabic shared routes are current (${PAGE_ROUTES.length} pages).`);
} else {
  console.log(`Generated ${written} changed Arabic shared routes (${PAGE_ROUTES.length} total).`);
}
