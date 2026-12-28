#!/usr/bin/env node
import { landingMarkup as tvTriviaMarkup } from '../tv-trivia-markup.js';
import { partyDirectory } from '../party-games-markup.js';

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { siteHeader, navigationScript } from "./site-navigation-markup.mjs";
import { kidsSearchRoutePairs } from "./generate-kids-pages.mjs";
import { illustrationMarkup, SECTION_ILLUSTRATIONS, COLLECTION_ILLUSTRATIONS, TOPIC_ILLUSTRATIONS } from "../site-illustrations.js";
import { AR_COUNT, arabicCount } from "../arabic-count.js";
import { applyShareImage } from "./share-images.mjs";

import {
  PRIMARY_SITE_ORIGIN,
  rewritePublicSiteIdentity,
} from "./public-site-identity.mjs";
import {
  RETIRED_LEGACY_SEO_DIRECTORIES,
  PRESERVED_GAME_SLUGS,
  RIDDLE_ARABIA_GAME_CATALOG,
  RIDDLE_ARABIA_PUZZLE_CATALOG,
  RIDDLE_ARABIA_SEO_PAGES,
  questionCountLabel,
} from "./riddlearabia-seo.mjs";
import { RENAMED_GAME_ROUTES } from "../site-worker/src/seo-route-migrations.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");
const SITE_ORIGIN = PRIMARY_SITE_ORIGIN;
const LAST_MODIFIED = "2026-09-11";
// Game names and addresses changed on this date; every puzzle page lists them.
const GAME_RENAME_DATE = "2026-10-25";
const RENAMED_GAME_PATHS = new Set(RENAMED_GAME_ROUTES.map(({ to }) => to.en));
const ASSET_VERSION = "2026091102";
const APP_ASSET_VERSION = "2026080201";
const PRIVACY_ASSET_VERSION = "2026080101";
const SOCIAL_IMAGE_PATH = "assets/riddlearabia-og-image.png";
const LOGO_PATH = "assets/riddlearabia-logo.webp";
const DISCOVERABLE_GAMES = [...RIDDLE_ARABIA_PUZZLE_CATALOG, ...RIDDLE_ARABIA_GAME_CATALOG];
const gamePath = (game, lang) => game.paths?.[lang] || (lang === "ar" ? `/ar/games/${game.slug}/` : `/${game.slug}`);
const QUESTION_COLLECTIONS = RIDDLE_ARABIA_SEO_PAGES.filter((page) => page.kind !== "games");
const outputs = new Map();
const stale = [];

const catalog = JSON.parse(fs.readFileSync(path.join(root, "data/catalog.json"), "utf8"));
const categories = Array.isArray(catalog.categories) ? catalog.categories : [];
const categoryBySlug = new Map(categories.map((category) => [category.slug, category]));
const sectionBySlug = new Map();
for (const section of catalog.sections || []) {
  for (const slug of section.members || []) sectionBySlug.set(slug, section);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function cleanText(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function emit(relativePath, content) {
  const normalized = rewritePublicSiteIdentity(content.endsWith("\n") ? content : `${content}\n`);
  outputs.set(relativePath, relativePath.endsWith(".html") ? applyShareImage(normalized) : normalized);
}

function jsonLd(value) {
  return JSON.stringify(value, null, 2).replaceAll("</", "<\\/");
}

function rasterDimensions(buffer) {
  if (
    buffer.length >= 24
    && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return { type: "image/png", width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (
    buffer.length >= 30
    && buffer.toString("ascii", 0, 4) === "RIFF"
    && buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    const format = buffer.toString("ascii", 12, 16);
    if (format === "VP8 ") {
      return {
        type: "image/webp",
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      };
    }
    if (format === "VP8X") {
      return {
        type: "image/webp",
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3),
      };
    }
    if (format === "VP8L") {
      const bits = buffer.readUInt32LE(21);
      return {
        type: "image/webp",
        width: 1 + (bits & 0x3fff),
        height: 1 + ((bits >> 14) & 0x3fff),
      };
    }
  }
  return null;
}

function socialImage() {
  const absolute = path.join(root, SOCIAL_IMAGE_PATH);
  if (!fs.existsSync(absolute)) throw new Error(`Missing Riddle Arabia social image: ${SOCIAL_IMAGE_PATH}`);
  const dimensions = rasterDimensions(fs.readFileSync(absolute));
  if (!dimensions?.width || !dimensions?.height) throw new Error(`Unreadable social image: ${SOCIAL_IMAGE_PATH}`);
  return {
    url: `${SITE_ORIGIN}/${SOCIAL_IMAGE_PATH}`,
    ...dimensions,
  };
}

const SOCIAL_IMAGE = socialImage();

function socialMeta({ title, description, canonical, lang }) {
  const imageAlt = lang === "ar"
    ? "ريدل أرابيا — ألغاز واختبارات وألعاب دماغ بالعربية والإنجليزية"
    : "Riddle Arabia — bilingual riddles, quizzes, and brain games";
  return `    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${escapeHtml(canonical)}" />
    <meta property="og:locale" content="${lang === "ar" ? "ar_AE" : "en_US"}" />
    <meta property="og:site_name" content="Riddle Arabia" />
    <meta property="og:image" content="${SOCIAL_IMAGE.url}" />
    <meta property="og:image:type" content="${SOCIAL_IMAGE.type}" />
    <meta property="og:image:width" content="${SOCIAL_IMAGE.width}" />
    <meta property="og:image:height" content="${SOCIAL_IMAGE.height}" />
    <meta property="og:image:alt" content="${escapeHtml(imageAlt)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtml(title)}" />
    <meta name="twitter:description" content="${escapeHtml(description)}" />
    <meta name="twitter:image" content="${SOCIAL_IMAGE.url}" />
    <meta name="twitter:image:alt" content="${escapeHtml(imageAlt)}" />`;
}

function languageAlternates(enPath, arPath) {
  const en = `${SITE_ORIGIN}${enPath}`;
  const ar = `${SITE_ORIGIN}${arPath}`;
  return `    <link rel="alternate" hreflang="en" href="${en}" />
    <link rel="alternate" hreflang="ar" href="${ar}" />
    <link rel="alternate" hreflang="x-default" href="${en}" />`;
}

function localizedPath(page, lang) {
  return page.paths[lang];
}

function globalHeader(lang, alternate, active = "") {
  return siteHeader({ lang, alternate, active });
}

function globalFooter(lang) {
  const isAr = lang === "ar";
  return `<footer class="site-footer shell">
      <div class="footer-inner">
        <p class="footer-copy">${isAr ? "© 2026 ريدل أرابيا" : "© 2026 Riddle Arabia"}</p>
        <nav class="footer-site-links" aria-label="${isAr ? "معلومات ريدل أرابيا" : "Riddle Arabia information"}">
          <a href="${isAr ? "/ar/collections/" : "/collections"}">${isAr ? "مجموعات قصيرة" : "Short collections"}</a>
          <a href="${isAr ? "/ar/play/" : "/play"}">${isAr ? "الألعاب" : "Games"}</a>
          <a href="${isAr ? "/ar/about/" : "/about"}">${isAr ? "عن الموقع" : "About"}</a>
          <a href="${isAr ? "/ar/privacy/" : "/privacy"}">${isAr ? "الخصوصية" : "Privacy"}</a>
        </nav>
      </div>
    </footer>`;
}

function analyticsHead() {
  return `    <script defer src="/privacy-consent.js?v=${PRIVACY_ASSET_VERSION}"></script>
    ${navigationScript}`;
}

function head({ title, description, canonical, enPath, arPath, lang, robots = "index,follow,max-image-preview:large", structured }) {
  return `<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="viewport-fit=cover, width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#fffaf2" />
    <meta name="description" content="${escapeHtml(description)}" />
    <title>${escapeHtml(title)}</title>
    <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml" />
    <link rel="canonical" href="${canonical}" />
${languageAlternates(enPath, arPath)}
    <meta name="robots" content="${robots}" />
${socialMeta({ title, description, canonical, lang })}
    <script type="application/ld+json">
${jsonLd(structured)}
    </script>
    <link rel="stylesheet" href="/styles.css?v=${ASSET_VERSION}" />
    <link rel="manifest" href="/manifest.webmanifest" />
${analyticsHead()}
  </head>`;
}

const cardsBySlug = new Map();
function loadCard(slug, id) {
  if (!cardsBySlug.has(slug)) {
    const dataPath = path.join(root, "data", `${slug}.json`);
    if (!fs.existsSync(dataPath)) throw new Error(`SEO page references missing source category ${slug}`);
    cardsBySlug.set(slug, JSON.parse(fs.readFileSync(dataPath, "utf8")));
  }
  const card = cardsBySlug.get(slug).find((candidate) => candidate.id === id);
  if (!card) throw new Error(`SEO page references missing card ${slug}/${id}`);
  if (!cleanText(card.question?.en) || !cleanText(card.question?.ar) || !cleanText(card.answer?.en) || !cleanText(card.answer?.ar)) {
    throw new Error(`SEO page references incomplete bilingual card ${slug}/${id}`);
  }
  const category = categoryBySlug.get(slug);
  if (!category) throw new Error(`SEO page references unknown category metadata ${slug}`);
  return { ...card, sourceCategory: category };
}

function loadPageCards(page) {
  if (page.kind === "games") return [];
  const results = page.cards.map(([slug, id]) => loadCard(slug, id));
  const ids = results.map((card) => card.id);
  if (new Set(ids).size !== ids.length) throw new Error(`${page.key} repeats a card`);
  return results;
}

// Piece of Cake cards are open to every visitor. Harder cards need a free
// account: account-gate.js hides `.members-only` for guests, and the page says
// so with schema.org's registration-wall markup so the text may stay in the HTML.
// A page marked `openToAll` shows every card to every visitor. Since 28 Dec 2026
// that is every collection page: people arrive on them from a search result that
// promises the riddles and their answers (docs/ACCOUNT-GATE.md).
function membersOnly(card, page) {
  return !page?.openToAll && card.difficulty !== "easy";
}

function quizStructuredData(page, cards, lang, canonical) {
  const subjects = page.subjects[lang].map((name) => ({ "@type": "Thing", name }));
  const gated = cards.some((card) => membersOnly(card, page));
  return {
    "@context": "https://schema.org",
    "@graph": [
      ...(gated ? [{
        "@type": "WebPage",
        "@id": `${canonical}#webpage`,
        url: canonical,
        inLanguage: lang,
        isAccessibleForFree: false,
        hasPart: { "@type": "WebPageElement", isAccessibleForFree: false, cssSelector: ".members-only" },
        mainEntity: { "@id": `${canonical}#quiz` },
      }] : []),
      {
        "@type": "Quiz",
        "@id": `${canonical}#quiz`,
        name: page.headings[lang],
        description: page.descriptions[lang],
        url: canonical,
        inLanguage: lang,
        ...(gated ? {} : { isAccessibleForFree: true }),
        ...(RIDDLE_COLLECTION_KEYS.has(page.key) ? { dateModified: pageLastModified(page, lang) } : {}),
        provider: {
          "@type": "Organization",
          name: "Riddle Arabia",
          url: `${SITE_ORIGIN}/`,
          logo: `${SITE_ORIGIN}/${LOGO_PATH}`,
        },
        about: subjects,
        educationalAlignment: page.subjects[lang].map((targetName) => ({
          "@type": "AlignmentObject",
          alignmentType: "educationalSubject",
          targetName,
        })),
        hasPart: cards.map((card) => ({
          "@type": "Question",
          "@id": `${canonical}#${encodeURIComponent(card.id)}`,
          eduQuestionType: "Flashcard",
          text: card.question[lang],
          acceptedAnswer: { "@type": "Answer", text: card.answer[lang] },
        })),
      },
      breadcrumbStructuredData(page, lang, canonical),
    ],
  };
}

function breadcrumbStructuredData(page, lang, canonical) {
  const isAr = lang === "ar";
  return {
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: isAr ? "الرئيسية" : "Home",
        item: `${SITE_ORIGIN}${isAr ? "/ar/" : "/"}`,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: page.kind === "games" ? (isAr ? "الألعاب" : "Games") : (isAr ? "ألغاز واختبارات" : "Riddles & Quizzes"),
        item: `${SITE_ORIGIN}${page.kind === "games" ? (isAr ? "/ar/play/" : "/play") : (isAr ? "/ar/mind-lab/" : "/mind-lab")}`,
      },
      {
        "@type": "ListItem",
        position: 3,
        name: page.headings[lang],
        item: canonical,
      },
    ],
  };
}

// Plain wa.me links: no script, no tracking, and the CSP is unchanged. A
// shared question never includes its answer, so friends open the page to
// check it. Riddle collections say "riddle"; quiz collections say "question".
const RIDDLE_COLLECTION_KEYS = new Set(["riddles", "arabic-riddles", "logic-puzzles", "kids-riddles", "math-riddles", "hard-riddles", "ramadan-riddles", "story-riddles"]);

// Riddle collections (2026-12-21) show the date their text last changed and link to every other
// riddle collection, so each riddle hub is linked from all the others, not only from three.
const AR_MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const EN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function pageLastModified(page, lang) {
  return typeof page.lastModified === "object" ? page.lastModified[lang] : page.lastModified;
}

function readableDate(isoDate, lang) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(String(isoDate || ""));
  if (!match) throw new Error(`Invalid page date: ${isoDate}`);
  const [, year, month, day] = match;
  const months = lang === "ar" ? AR_MONTHS : EN_MONTHS;
  return `${Number(day)} ${months[Number(month) - 1]} ${year}`;
}

function updatedMarkup(page, lang) {
  if (!RIDDLE_COLLECTION_KEYS.has(page.key)) return "";
  const date = pageLastModified(page, lang);
  return `\n          <span>${lang === "ar" ? "آخر تحديث" : "Updated"}: <time datetime="${date}">${readableDate(date, lang)}</time></span>`;
}

function riddleHubLinksMarkup(page, lang) {
  if (!RIDDLE_COLLECTION_KEYS.has(page.key)) return "";
  const isAr = lang === "ar";
  const others = QUESTION_COLLECTIONS.filter((candidate) => RIDDLE_COLLECTION_KEYS.has(candidate.key) && candidate.key !== page.key);
  return `<section class="shell section-block" aria-labelledby="riddle-hubs-title">
        <div class="section-heading library-head">
          <div>
            <p class="eyebrow">${isAr ? "كل الألغاز مع الحل" : "All riddles with answers"}</p>
            <h2 id="riddle-hubs-title">${isAr ? "ألغاز أخرى مع الحل" : "More riddles with answers"}</h2>
          </div>
        </div>
        <nav class="collection-source-links" aria-label="${isAr ? "مجموعات الألغاز" : "Riddle collections"}">${others.map((candidate) => `<a class="text-btn" href="${localizedPath(candidate, lang)}">${escapeHtml(candidate.headings[lang])} · ${questionCountLabel(candidate.cards.length, lang)}</a>`).join(" ")}</nav>
      </section>
      `;
}

function whatsappHref(text) {
  // encodeURIComponent leaves ' unescaped; encode it so the attribute needs no entities.
  return `https://wa.me/?text=${encodeURIComponent(text).replaceAll("'", "%27")}`;
}

function cardShareText(page, card, lang, canonical) {
  const url = `${canonical}#${encodeURIComponent(card.id)}`;
  return lang === "ar"
    ? `🧠 ${page.headings.ar} | ريدل أرابيا\n\n${card.question.ar}\n\nالإجابة هنا 👇\n${url}`
    : `🧠 ${page.headings.en} | Riddle Arabia\n\n${card.question.en}\n\nSee the answer 👇\n${url}`;
}

function collectionShareText(page, lang, canonical) {
  return lang === "ar"
    ? `🧠 ${page.headings.ar}: ${questionCountLabel(page.cards.length, "ar")} مجاناً على ريدل أرابيا\n${canonical}`
    : `🧠 ${page.headings.en}: ${questionCountLabel(page.cards.length, "en")}, free on Riddle Arabia\n${canonical}`;
}

function answerCardMarkup(card, index, lang, page, canonical) {
  const isAr = lang === "ar";
  const cardPath = isAr ? `/ar/topics/${card.sourceCategory.slug}/?card=${encodeURIComponent(card.id)}` : `/${card.sourceCategory.slug}?card=${encodeURIComponent(card.id)}`;
  const categoryName = card.sourceCategory.title[lang] || card.sourceCategory.title.en;
  const number = String(index + 1).padStart(2, "0");
  const noun = RIDDLE_COLLECTION_KEYS.has(page.key) ? (isAr ? "اللغز" : "riddle") : (isAr ? "السؤال" : "question");
  return `<article class="seo-qa-card${membersOnly(card, page) ? " members-only" : ""}" id="${escapeHtml(card.id)}" data-card-id="${escapeHtml(card.id)}">
          <details>
            <summary><span class="seo-question-number">${number}</span><span>${escapeHtml(card.question[lang])}</span></summary>
            <div class="seo-answer">
              <p class="seo-answer-label">${isAr ? "الحل" : "Answer"}</p>
              <p>${escapeHtml(card.answer[lang])}</p>
            </div>
          </details>
          <div class="seo-qa-actions">
            <a class="text-btn collection-topic-link" href="${cardPath}">${isAr ? `الموضوع الكامل: ${escapeHtml(categoryName)}` : `Full topic: ${escapeHtml(categoryName)}`}</a>
            <a class="text-btn collection-share-link" href="${escapeHtml(whatsappHref(cardShareText(page, card, lang, canonical)))}" target="_blank" rel="noopener noreferrer">${isAr ? "واتساب" : "WhatsApp"}<span class="sr-only">${isAr ? ` — أرسل ${noun} ${number}` : ` — send ${noun} ${number}`}</span></a>
          </div>
        </article>`;
}

function relatedExperienceMarkup(page, lang) {
  const isAr = lang === "ar";
  // Rotate from the page's own position so every collection is linked from three
  // others, instead of the first three always being the only "related" pages.
  const start = QUESTION_COLLECTIONS.findIndex((candidate) => candidate.key === page.key);
  const alternatives = QUESTION_COLLECTIONS
    .filter((candidate) => candidate.key !== page.key)
    .map((candidate, index, list) => list[(index + Math.max(start, 0)) % list.length])
    .slice(0, 3);
  return `<section class="shell section-block" aria-labelledby="next-title">
        <div class="section-heading library-head">
          <div>
            <p class="eyebrow">${isAr ? "واصل الاستكشاف" : "Keep exploring"}</p>
            <h2 id="next-title">${isAr ? "مجموعات قصيرة أخرى" : "More short collections"}</h2>
          </div>
        </div>
        <div class="seo-hub-grid">
          ${alternatives.map((candidate) => `<article class="seo-hub-card">
            <h3>${escapeHtml(candidate.headings[lang])}</h3>
            <p>${escapeHtml(candidate.descriptions[lang])}</p>
            <a class="ghost-btn" href="${localizedPath(candidate, lang)}">${isAr ? `جرّب ${escapeHtml(candidate.headings[lang])}` : `Try ${escapeHtml(candidate.headings[lang])}`}</a>
          </article>`).join("\n          ")}
        </div>
      </section>`;
}

// A mixed collection can draw on many topics. Past three, fold the links into
// one native <details> line so phones reach the first question quickly; the
// links stay in the HTML and one tap away.
function sourceTopicsMarkup(sourceTopics, lang) {
  const isAr = lang === "ar";
  const nav = `<nav class="collection-source-links" aria-label="${isAr ? "الموضوعات الكاملة" : "Full source topics"}">${sourceTopics.map((category) => `<a class="text-btn" href="${categoryRoute(category, lang)}">${escapeHtml(category.title[lang] || category.title.en)} · ${questionCountLabel(category.count, lang)}</a>`).join(" ")}</nav>`;
  if (sourceTopics.length <= 3) return nav;
  return `<details class="collection-source-topics"><summary>${isAr ? `تصفّح الموضوعات الكاملة (${sourceTopics.length})` : `Browse the full topics (${sourceTopics.length})`}</summary>${nav}</details>`;
}

function renderQuizExperience(page, lang, cards) {
  const isAr = lang === "ar";
  const enPath = localizedPath(page, "en");
  const arPath = localizedPath(page, "ar");
  const canonical = `${SITE_ORIGIN}${localizedPath(page, lang)}`;
  const alternate = localizedPath(page, isAr ? "en" : "ar");
  const structured = quizStructuredData(page, cards, lang, canonical);
  const sourceTopics = [...new Map(cards.map((card) => [card.sourceCategory.slug, card.sourceCategory])).values()];
  const disclaimer = page.disclaimer
    ? `\n        <aside class="collection-disclaimer" role="note">${escapeHtml(page.disclaimer[lang])}</aside>`
    : "";
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${isAr ? "rtl" : "ltr"}">
  ${head({
    title: page.titles[lang],
    description: page.descriptions[lang],
    canonical,
    enPath,
    arPath,
    lang,
    structured,
  })}
  <body class="seo-page riddlearabia-experience" data-seo-experience="${page.key}">
    <a href="#content" class="skip-link">${isAr ? "انتقل إلى المحتوى" : "Skip to main content"}</a>
    ${globalHeader(lang, alternate, "library")}
    <main id="content">
      <nav class="page-breadcrumb shell" aria-label="${isAr ? "مسار التنقل" : "Breadcrumb"}"><a href="${isAr ? "/ar/mind-lab/" : "/mind-lab"}">${isAr ? "ألغاز واختبارات" : "Riddles &amp; Quizzes"}</a><span aria-hidden="true">/</span><a href="${isAr ? "/ar/collections/" : "/collections"}">${isAr ? "مجموعات قصيرة" : "Short collections"}</a></nav>
      <section class="seo-collection-hero shell">
        ${illustrationMarkup(COLLECTION_ILLUSTRATIONS[page.key], 'topic', true)}
        <p class="eyebrow">${escapeHtml(page.eyebrow[lang])}</p>
        <h1>${escapeHtml(page.headings[lang])}</h1>
        <p>${escapeHtml(page.introductions[lang])}</p>
        <div class="seo-collection-meta">
          <span>${questionCountLabel(cards.length, lang)}</span>
          <span>${isAr ? "العربية والإنجليزية" : "Arabic & English"}</span>
          <span>${isAr ? "مجاني" : "Free"}</span>${updatedMarkup(page, lang)}
        </div>
        <p class="collection-share"><a class="primary-btn collection-share-button" href="${escapeHtml(whatsappHref(collectionShareText(page, lang, canonical)))}" target="_blank" rel="noopener noreferrer">${isAr ? "شارك المجموعة عبر واتساب" : "Share this collection on WhatsApp"}</a></p>
        <p class="collection-subset-note">${isAr ? "هذه مجموعة مختارة من مكتبة الأسئلة، وليست الموضوع الكامل." : "A short selection from the question library, not the full topic."}</p>
        ${sourceTopicsMarkup(sourceTopics, lang)}
        <p class="section-note">${escapeHtml(page.guidance[lang])}</p>${disclaimer}
      </section>
      <section class="seo-question-list shell" aria-label="${isAr ? "ألغاز وحلول" : "Riddles and answers"}">
        ${cards.map((card, index) => answerCardMarkup(card, index, lang, page, canonical)).join("\n        ")}
      </section>
      ${riddleHubLinksMarkup(page, lang)}${relatedExperienceMarkup(page, lang)}
    </main>
    ${globalFooter(lang)}
  </body>
</html>`;
}

function gamesStructuredData(page, lang, canonical) {
  const isAr = lang === "ar";
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        "@id": `${canonical}#webpage`,
        name: page.headings[lang],
        description: page.descriptions[lang],
        url: canonical,
        inLanguage: lang,
        isPartOf: { "@id": `${SITE_ORIGIN}/#website` },
        mainEntity: { "@id": `${canonical}#games` },
      },
      {
        "@type": "ItemList",
        "@id": `${canonical}#games`,
        name: isAr ? "ألعاب دماغ ريدل أرابيا" : "Riddle Arabia brain games",
        itemListOrder: "https://schema.org/ItemListOrderAscending",
        numberOfItems: DISCOVERABLE_GAMES.length,
        itemListElement: DISCOVERABLE_GAMES.map((game, index) => ({
          "@type": "ListItem",
          position: index + 1,
          item: {
            "@type": game.kind === "collection" ? "CollectionPage" : "VideoGame",
            name: game.names[lang],
            url: `${SITE_ORIGIN}${gamePath(game, lang)}`,
            description: game.descriptions[lang],
            inLanguage: lang,
            ...(game.kind === "collection" ? {} : { gamePlatform: "Web browser" }),
            isAccessibleForFree: true,
          },
        })),
      },
      breadcrumbStructuredData(page, lang, canonical),
    ],
  };
}

function renderGamesExperience(page, lang) {
  const isAr = lang === "ar";
  const enPath = localizedPath(page, "en");
  const arPath = localizedPath(page, "ar");
  const canonical = `${SITE_ORIGIN}${localizedPath(page, lang)}`;
  const alternate = localizedPath(page, isAr ? "en" : "ar");
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${isAr ? "rtl" : "ltr"}">
  ${head({
    title: page.titles[lang],
    description: page.descriptions[lang],
    canonical,
    enPath,
    arPath,
    lang,
    structured: gamesStructuredData(page, lang, canonical),
  })}
  <body class="seo-page riddlearabia-experience" data-seo-experience="${page.key}">
    <a href="#content" class="skip-link">${isAr ? "انتقل إلى المحتوى" : "Skip to main content"}</a>
    ${globalHeader(lang, alternate, "games")}
    <main id="content">
      <section class="seo-collection-hero shell">
        ${illustrationMarkup('shared-play', 'topic', true)}
        <p class="eyebrow">${escapeHtml(page.eyebrow[lang])}</p>
        <h1>${escapeHtml(page.headings[lang])}</h1>
        <p>${escapeHtml(page.introductions[lang])}</p>
        <div class="seo-collection-meta"><a class="primary-btn" href="${isAr ? "/ar/play/" : "/play"}">${isAr ? "انتقل إلى جميع الألعاب" : "Browse all games"}</a></div>
        <p class="section-note">${escapeHtml(page.guidance[lang])}</p>
      </section>
      <section class="seo-hub-grid shell" aria-label="${isAr ? "اختر لعبة ذهنية" : "Choose a brain game"}">
        ${DISCOVERABLE_GAMES.map((game) => `<article class="seo-hub-card"><h2><a href="${gamePath(game, lang)}">${escapeHtml(game.names[lang])}</a></h2><p>${escapeHtml(game.descriptions[lang])}</p><a class="text-btn" href="${gamePath(game, lang)}">${isAr ? `جرّب ${escapeHtml(game.names[lang])}` : `Try ${escapeHtml(game.names[lang])}`}</a></article>`).join("\n        ")}
      </section>
    </main>
    ${globalFooter(lang)}
  </body>
</html>`;
}

function collectionsStructuredData(lang, canonical) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        "@id": `${canonical}#webpage`,
        name: lang === "ar" ? "مجموعات قصيرة من ريدل أرابيا" : "Riddle Arabia short collections",
        description: lang === "ar"
          ? "مجموعات قصيرة مختارة من مكتبة الألغاز والاختبارات، مع روابط إلى الموضوعات الكاملة."
          : "Short selections from the riddles and quizzes library, with links to every full source topic.",
        url: canonical,
        inLanguage: lang,
        mainEntity: { "@id": `${canonical}#list` },
      },
      {
        "@type": "ItemList",
        "@id": `${canonical}#list`,
        itemListOrder: "https://schema.org/ItemListOrderAscending",
        numberOfItems: QUESTION_COLLECTIONS.length,
        itemListElement: QUESTION_COLLECTIONS.map((page, index) => ({
          "@type": "ListItem",
          position: index + 1,
          item: {
            "@type": "WebPage",
            "@id": `${SITE_ORIGIN}${page.paths[lang]}`,
            name: page.headings[lang],
            url: `${SITE_ORIGIN}${page.paths[lang]}`,
            inLanguage: lang,
          },
        })),
      },
    ],
  };
}

function renderCollectionsPage(lang) {
  const isAr = lang === "ar";
  const enPath = "/collections";
  const arPath = "/ar/collections/";
  const canonical = `${SITE_ORIGIN}${isAr ? arPath : enPath}`;
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${isAr ? "rtl" : "ltr"}">
  ${head({
    title: isAr ? "مجموعات ألغاز واختبارات قصيرة | ريدل أرابيا" : "Short Riddle & Quiz Collections | Riddle Arabia",
    description: isAr
      ? "ابدأ بمجموعة أسئلة قصيرة مختارة في الألغاز أو المنطق أو المعلومات العامة، ثم انتقل إلى الموضوع الكامل."
      : "Start with a short selection of questions in riddles, logic, or general knowledge, then continue to the full topic.",
    canonical,
    enPath,
    arPath,
    lang,
    structured: collectionsStructuredData(lang, canonical),
  })}
  <body class="seo-page riddlearabia-collections" data-seo-experience="collections">
    <a href="#content" class="skip-link">${isAr ? "انتقل إلى المحتوى" : "Skip to main content"}</a>
    ${globalHeader(lang, isAr ? enPath : arPath, "library")}
    <main id="content">
      <nav class="page-breadcrumb shell" aria-label="${isAr ? "مسار التنقل" : "Breadcrumb"}"><a href="${isAr ? "/ar/mind-lab/" : "/mind-lab"}">${isAr ? "ألغاز واختبارات" : "Riddles &amp; Quizzes"}</a><span aria-hidden="true">/</span><span aria-current="page">${isAr ? "مجموعات قصيرة" : "Short collections"}</span></nav>
      <section class="seo-collection-hero shell">
        <p class="eyebrow">${isAr ? "ألغاز واختبارات" : "Riddles &amp; Quizzes"}</p>
        <h1>${isAr ? "مجموعات قصيرة" : "Short collections"}</h1>
        <p>${isAr ? "ابدأ بمجموعة أسئلة قصيرة مختارة. إنها عيّنات من مكتبة الأسئلة؛ كل مجموعة تربطك بموضوعاتها الكاملة عندما ترغب في المزيد." : "Start with a short selection of questions. These are small samples of the question library, with a visible link to every full topic when you want more."}</p>
        <a class="text-btn" href="${isAr ? "/ar/mind-lab/" : "/mind-lab"}">${isAr ? "تصفّح جميع الموضوعات" : "Browse all topics"}</a>
      </section>
      <section class="seo-hub-grid shell" aria-label="${isAr ? "مجموعات الأسئلة القصيرة" : "Short question collections"}">
        ${QUESTION_COLLECTIONS.map((page) => `<article class="seo-hub-card">
          ${illustrationMarkup(COLLECTION_ILLUSTRATIONS[page.key])}
          <p class="eyebrow">${questionCountLabel(page.cards.length, lang, { selected: true })}</p>
          <h2>${escapeHtml(page.headings[lang])}</h2>
          <p>${escapeHtml(page.descriptions[lang])}</p>
          <a class="primary-btn" href="${page.paths[lang]}">${isAr ? `جرّب ${escapeHtml(page.headings[lang])}` : `Try ${escapeHtml(page.headings[lang])}`}</a>
        </article>`).join("\n        ")}
      </section>
    </main>
    ${globalFooter(lang)}
  </body>
</html>`;
}

function aboutStructuredData(lang, canonical) {
  return {
    "@context": "https://schema.org",
    "@type": "AboutPage",
    "@id": `${canonical}#webpage`,
    name: lang === "ar" ? "عن ريدل أرابيا" : "About Riddle Arabia",
    description: lang === "ar"
      ? "كيف تصمم ريدل أرابيا مسارات ألغاز واختبارات وألعاب ذهنية ثنائية اللغة."
      : "How Riddle Arabia designs bilingual riddle, quiz, and brain-game experiences.",
    url: canonical,
    inLanguage: lang,
    about: {
      "@type": "Organization",
      name: "Riddle Arabia",
      url: `${SITE_ORIGIN}/`,
      logo: `${SITE_ORIGIN}/${LOGO_PATH}`,
    },
  };
}

function renderAboutPage(lang) {
  const isAr = lang === "ar";
  const enPath = "/about";
  const arPath = "/ar/about/";
  const canonical = `${SITE_ORIGIN}${isAr ? arPath : enPath}`;
  const blocks = isAr
    ? [
      ["ما نصنعه", "ريدل أرابيا مساحة ثنائية اللغة للألغاز والاختبارات وألعاب الدماغ الخفيفة. نفضّل مسارات واضحة وممتعة على مئات الصفحات التي لا تقدم سبباً حقيقياً للزيارة."],
      ["كيف نختار المحتوى", "نسعى إلى تلميحات مفهومة، وأجوبة محددة، وسياق واضح. تبقى موضوعات الصحة والقانون والمال للتعلّم والترفيه فقط، وليست بديلاً عن مختص."],
      ["اللغتان", "لا نتعامل مع العربية والإنجليزية كزر ترجمة فقط. نبني التجربة بحيث يستطيع القارئ استخدام اللغة التي يفكر بها، أو المقارنة بين اللغتين عند الحاجة."],
      ["التصحيح والتحسين", "إذا صادفت سؤالاً يحتاج تصحيحاً أو توضيحاً، استخدم أدوات الاقتراح داخل مختبر العقل. تساعدنا ملاحظاتك على تحسين التحديثات القادمة."],
    ]
    : [
      ["What we make", "Riddle Arabia is a bilingual home for riddles, quizzes, and light brain games. We prefer clear, enjoyable paths to hundreds of pages with no distinct reason to exist."],
      ["How we choose content", "We aim for understandable clues, specific answers, and useful context. Health, law, and money topics are for learning and entertainment only—not professional advice."],
      ["Two languages by design", "Arabic and English are not treated as a simple translation switch. The experience is built so readers can think in the language that suits them, or compare both when it helps."],
      ["Corrections and improvement", "If you find a question that needs correction or context, use the suggestion tools in the Mind Lab. Feedback helps improve future updates."],
    ];
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${isAr ? "rtl" : "ltr"}">
  ${head({
    title: isAr ? "عن ريدل أرابيا" : "About Riddle Arabia",
    description: isAr
      ? "تعرّف إلى طريقة ريدل أرابيا في تصميم ألغاز واختبارات وألعاب دماغ ثنائية اللغة."
      : "Learn how Riddle Arabia designs bilingual riddles, quizzes, and brain-game experiences with clarity and care.",
    canonical,
    enPath,
    arPath,
    lang,
    structured: aboutStructuredData(lang, canonical),
  })}
  <body class="seo-page standards-page" data-seo-experience="about">
    <a href="#content" class="skip-link">${isAr ? "انتقل إلى المحتوى" : "Skip to main content"}</a>
    ${globalHeader(lang, isAr ? enPath : arPath)}
    <main id="content" class="shell">
      <section class="seo-collection-hero">
        ${illustrationMarkup('shared-play', 'topic', true)}
        <p class="eyebrow">${isAr ? "عن الموقع" : "About"}</p>
        <h1>${isAr ? "مكان صغير للفضول المشترك" : "A small home for shared curiosity"}</h1>
        <p>${isAr ? "نصمم ريدل أرابيا لتجعل التفكير والمحادثة واللعب جزءاً من وقتك على الإنترنت، بالعربية والإنجليزية." : "Riddle Arabia is designed to make thinking, conversation, and play a better part of your time online—in Arabic and English."}</p>
      </section>
      <section class="standards-grid" aria-label="${isAr ? "معايير ريدل أرابيا" : "Riddle Arabia standards"}">
        ${blocks.map(([title, copy]) => `<article><h2>${escapeHtml(title)}</h2><p>${escapeHtml(copy)}</p></article>`).join("\n        ")}
      </section>
    </main>
    ${globalFooter(lang)}
  </body>
</html>`;
}

function categoryRoute(category, lang) {
  return lang === "ar" ? `/ar/topics/${category.slug}/` : `/${category.slug}`;
}

function renderMindLabDirectory() {
  // Keep the no-script directory in step with the compact runtime cards.
  // Publication applies its existing quarantine projection to this source list.
  // Topics with listedInDirectory: false (Kids Riddles, which is the Kids
  // Learning & Play hub) stay in their section but are not listed as cards.
  const markup = (catalog.sections || []).map((section) => {
    const members = (section.members || []).map((slug) => categoryBySlug.get(slug))
      .filter((category) => category && category.listedInDirectory !== false);
    const questions = members.reduce((total, category) => total + Number(category.count || 0), 0);
    const cards = members.map((category) => {
      const topics = (category.topics || []).slice(0, 3).map((topic) => escapeHtml(topic.en)).filter(Boolean);
      const art = illustrationMarkup(TOPIC_ILLUSTRATIONS[category.slug], 'directory');
      return `          <a class="category-card compact-topic-card" href="${categoryRoute(category, "en")}" aria-label="${escapeHtml(category.title.en)}">
${art ? `            ${art}\n` : ''}            <div class="category-card-overlay">
              <h3 class="category-title">${escapeHtml(category.title.en)}</h3>
              ${topics.length ? `<p class="category-card-topics">${topics.join(" · ")}</p>` : ""}
            </div>
            <div class="category-card-footer">
              <span class="category-card-label">${category.count} questions</span>
              <span class="category-card-enter">Enter</span>
            </div>
          </a>`;
    }).join("\n");
    return `          <section id="section-${escapeHtml(section.key)}" class="directory-section-header" style="--section-gradient:${escapeHtml(section.gradient)};--section-accent:${escapeHtml(section.accent)};">
            ${illustrationMarkup(SECTION_ILLUSTRATIONS[section.key], 'section')}
            <div><h3>${escapeHtml(section.title.en)}</h3><p>${escapeHtml(section.description.en)}</p></div>
            <p class="directory-section-count">${members.length} topics · ${questions} questions</p>
          </section>
${cards}`;
  }).join("\n");
  const source = fs.readFileSync(path.join(root, "mind-lab.html"), "utf8");
  const marker = /<!-- SEO:DIRECTORY:START -->[\s\S]*?<!-- SEO:DIRECTORY:END -->/u;
  if (!marker.test(source)) throw new Error("mind-lab.html: static directory markers are required");
  return source.replace(marker, `<!-- SEO:DIRECTORY:START -->\n${markup}\n          <!-- SEO:DIRECTORY:END -->`);
}

function renderFunctionalCategoryShell(category, lang) {
  const isAr = lang === "ar";
  const enPath = categoryRoute(category, "en");
  const arPath = categoryRoute(category, "ar");
  const canonical = `${SITE_ORIGIN}${isAr ? arPath : enPath}`;
  const alternate = isAr ? enPath : arPath;
  const section = sectionBySlug.get(category.slug);
  const title = isAr
    ? `${category.title.ar} | ريدل أرابيا`
    : `${category.title.en} | Riddle Arabia`;
  const description = isAr
    ? `اختبر أسئلة ${category.title.ar} بالعربية والإنجليزية، وتابع تقدّمك داخل ريدل أرابيا.`
    : `Play ${category.title.en} questions in English and Arabic, and track your progress inside Riddle Arabia.`;
  const structured = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "@id": `${canonical}#webpage`,
    name: title,
    description,
    url: canonical,
    inLanguage: lang,
    isPartOf: { "@id": `${SITE_ORIGIN}/#website` },
  };
  const topicOptions = (category.topics || []).map((topic) => `<button class="category-chip" data-subcategory="${escapeHtml(topic.en)}">${escapeHtml(topic[lang] || topic.en)} · ${topic.count}</button>`).join("\n              ");
  const html = `<!DOCTYPE html>
<html lang="${lang}" dir="${isAr ? "rtl" : "ltr"}">
  ${head({
    title,
    description,
    canonical,
    enPath,
    arPath,
    lang,
    robots: "noindex,follow,max-image-preview:large",
    structured,
  })}
  <body data-page="category" data-category="${escapeHtml(category.slug)}" data-route-lang="${lang}">
    <a href="#top" class="skip-link">${isAr ? "انتقل إلى المحتوى" : "Skip to main content"}</a>
    ${siteHeader({ lang, alternate, active: "library" })}
    <main id="top">
      <nav class="page-breadcrumb shell" aria-label="${isAr ? "مسار التنقل" : "Breadcrumb"}">
        <a href="${isAr ? "/ar/" : "/"}">${isAr ? "الرئيسية" : "Home"}</a><span aria-hidden="true">${isAr ? "‹" : "›"}</span>
        <a href="${isAr ? "/ar/mind-lab/" : "/mind-lab"}">${isAr ? "ألغاز واختبارات" : "Riddles &amp; Quizzes"}</a><span aria-hidden="true">${isAr ? "‹" : "›"}</span>
        <span id="breadcrumbCategoryName" aria-current="page">${escapeHtml(category.title[lang])}</span>
      </nav>
      <section class="hero shell hero-category">
        <div class="hero-copy">
          ${illustrationMarkup(TOPIC_ILLUSTRATIONS[category.slug] || SECTION_ILLUSTRATIONS[section?.key], 'topic', true)}
          <p class="eyebrow" id="categoryKicker">${escapeHtml(section?.title?.[lang] || category.cluster?.[lang] || "")}</p>
          <h1 id="categoryTitle">${escapeHtml(category.emoji || "❔")} ${escapeHtml(category.title[lang])}</h1>
          <p class="hero-text" id="categoryDescription">${escapeHtml(category.description?.[lang] || "")}</p>
          <div class="hero-badges"><span id="categoryCountPill">${questionCountLabel(category.count, lang)}</span><span id="categoryDiffBadge"></span></div>
          <a class="primary-btn" href="#cardGrid">${isAr ? "ابدأ الأسئلة" : "Start practice"}</a>
        </div>
      </section>
      <section class="shell section-block" id="questionSection">
        <details class="question-filters">
          <summary>${isAr ? "البحث وتصفية الأسئلة" : "Search and filter questions"}</summary>
          <section class="control-panel" aria-label="${isAr ? "خيارات الأسئلة" : "Question controls"}">
          <label class="search-field"><span>${isAr ? "ابحث في هذا الموضوع" : "Search this topic"}</span><input id="cardSearchInput" type="search" autocomplete="off" placeholder="${isAr ? "ابحث بكلمة أو إجابة" : "Search by word or answer"}" /></label>
          <div class="select-grid">
            <label><span>${isAr ? "الصعوبة" : "Difficulty"}</span><select id="difficultySelect"><option value="all">${isAr ? "كل المستويات" : "All levels"}</option><option value="easy">${isAr ? "سهل" : "Easy"}</option><option value="medium">${isAr ? "متوسط" : "Medium"}</option><option value="hard">${isAr ? "صعب" : "Hard"}</option><option value="very-advanced">${isAr ? "صعب جداً" : "Very advanced"}</option></select></label>
            <label><span>${isAr ? "إظهار" : "Show"}</span><select id="viewSelect"><option value="all">${isAr ? "الكل" : "Everything"}</option><option value="unsolved">${isAr ? "غير المحلول" : "Unsolved"}</option><option value="solved">${isAr ? "المحلول" : "Solved"}</option><option value="favorites">${isAr ? "المفضلة" : "Favorites"}</option></select></label>
            <label><span>${isAr ? "الترتيب" : "Sort"}</span><select id="sortSelect"><option value="featured">${isAr ? "مقترح" : "Featured"}</option><option value="difficulty">${isAr ? "حسب الصعوبة" : "By difficulty"}</option><option value="az">A → Z</option><option value="random">${isAr ? "عشوائي" : "Shuffle"}</option></select></label>
          </div>
          <div id="subcategoryWrap" class="subcategory-wrap"><p class="mini-label">${isAr ? "الموضوعات الفرعية" : "Subtopics"}</p><div class="chip-row" id="subcategoryFilters"><button class="category-chip is-active" data-subcategory="all">${isAr ? "الكل" : "All"} · ${category.count}</button>${topicOptions}</div></div>
          </section>
        </details>
        <div class="library-toolbar"><p id="resultsLabel" role="status" aria-live="polite" aria-atomic="true">${isAr ? `عرض ${arabicCount(category.count, AR_COUNT.card)}.` : `Showing ${category.count} cards.`}</p><button class="text-btn" id="resetPageBtn">${isAr ? "إعادة الضبط" : "Reset filters"}</button></div>
        <div id="emptyState" class="empty-state hidden"><strong>${isAr ? "لا توجد بطاقات مطابقة." : "No cards match that choice."}</strong></div>
        <div id="cardGrid" class="riddle-grid" tabindex="-1"></div>
        <div id="categorySummaryMount" class="category-progress-summary"></div>
      </section>
      <section class="shell section-block"><div class="section-heading library-head"><div><p class="eyebrow">${isAr ? "واصل" : "Keep going"}</p><h2>${isAr ? "موضوعات قريبة" : "Related topics"}</h2></div></div><div id="relatedCategories" class="category-grid"></div></section>
    </main>
    ${globalFooter(lang)}
    <div id="toast" class="toast" role="status" aria-live="polite"></div>
    <div id="authModal" class="modal hidden" aria-hidden="true"><div class="modal-backdrop" data-close-modal="auth"></div><div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="authModalTitle"><div class="modal-head"><h2 id="authModalTitle">${isAr ? "الحساب" : "Account"}</h2><button class="icon-btn" data-close-modal="auth" aria-label="${isAr ? "إغلاق" : "Close"}">×</button></div><div id="authModalBody"></div></div></div>
    <script src="/app.js?v=${APP_ASSET_VERSION}"></script>
  </body>
</html>`;
  if (category.slug !== 'tv-shows-trivia') return html;
  return html
    .replace('</head>', '<link rel="stylesheet" href="/tv-trivia.css" /></head>')
    .replace(/<section class="hero shell hero-category">[\s\S]*?(?=<section class="shell section-block"><div class="section-heading)/u, tvTriviaMarkup(lang, false, Object.fromEntries(category.topics.map(topic => [topic.en, topic.count]))));
}

function sitemapUrl(url, priority, alternates, lastModified = LAST_MODIFIED) {
  return `  <url>
    <loc>${url}</loc>
    <lastmod>${lastModified}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>${priority}</priority>
    <xhtml:link rel="alternate" hreflang="en" href="${alternates.en}"/>
    <xhtml:link rel="alternate" hreflang="ar" href="${alternates.ar}"/>
    <xhtml:link rel="alternate" hreflang="x-default" href="${alternates.en}"/>
  </url>`;
}

function renderSitemap() {
  const pairs = [
    // These hub dates are set by hand: bump them whenever the hub's text, links,
    // listed collections or counts change. Corrected on 2026-12-03: they had stayed
    // at September while the hubs gained 14 collections in November.
    // Home: description and account copy changed on 2026-11-18 (#211).
    { en: "/", ar: "/ar/", lastModified: "2026-11-18", priority: "1.0" },
    // Riddles & Quizzes hub: topic counts changed on 2026-11-27 (#224).
    { en: "/mind-lab", ar: "/ar/mind-lab/", lastModified: "2026-11-27", priority: "0.85" },
    // Collections hub: collections added 2026-11-08 to 2026-11-19, counts on 2026-11-27 (#224),
    // Story riddles added and kids riddles grown on 2026-12-21.
    { en: "/collections", ar: "/ar/collections/", lastModified: "2026-12-21", priority: "0.90" },
    // Game names changed on 2026-10-25 (see site-worker/src/seo-route-migrations.js).
    { en: "/play", ar: "/ar/play/", lastModified: "2026-10-25", priority: "0.75" },
    // Shuffle Challenge replaced the one-question Daily Challenge on 2026-10-20 (#141);
    // page structured data added on 2026-11-19 (#214).
    { en: "/daily", ar: "/ar/daily/", lastModified: "2026-11-19", priority: "0.75" },
    { en: "/about", ar: "/ar/about/", priority: "0.50" },
    // Privacy text updated for accounts on 2026-11-18 (#211).
    { en: "/privacy", ar: "/ar/privacy/", lastModified: "2026-11-18", priority: "0.35" },
    ...RIDDLE_ARABIA_SEO_PAGES.map((page) => ({ en: page.paths.en, ar: page.paths.ar, lastModified: page.lastModified, priority: page.kind === "games" ? "0.85" : "0.80" })),
    ...RIDDLE_ARABIA_GAME_CATALOG.map((game) => ({ en: `/${game.slug}`, ar: `/ar/games/${game.slug}/`, lastModified: game.lastModified || { en: LAST_MODIFIED, ar: "2026-09-30" }, priority: "0.65" })),
    ...RIDDLE_ARABIA_PUZZLE_CATALOG.map((game) => ({ ...game.paths, lastModified: GAME_RENAME_DATE, priority: "0.75" })),
    ...PRESERVED_GAME_SLUGS.map((slug) => ({
      en: `/${slug}`,
      ar: `/ar/games/${slug}/`,
      lastModified: RENAMED_GAME_PATHS.has(`/${slug}`) ? GAME_RENAME_DATE : { en: LAST_MODIFIED, ar: "2026-09-30" },
      priority: "0.35",
    })),
    ...kidsSearchRoutePairs(),
  ];
  const entries = pairs.flatMap((pair) => {
    const alternates = { en: `${SITE_ORIGIN}${pair.en}`, ar: `${SITE_ORIGIN}${pair.ar}` };
    return [
      sitemapUrl(alternates.en, pair.priority, alternates, typeof pair.lastModified === "object" ? pair.lastModified.en : pair.lastModified),
      sitemapUrl(alternates.ar, pair.priority, alternates, typeof pair.lastModified === "object" ? pair.lastModified.ar : pair.lastModified),
    ];
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
${entries.join("\n")}
</urlset>`;
}

function renderPlayCatalog() {
  let source = fs.readFileSync(path.join(root, "play.html"), "utf8");
  const partyMarker = /^[ \t]*<!-- party-directory:start -->[\s\S]*?<!-- party-directory:end -->[ \t]*\r?\n?/mu;
  const partySection = `<!-- party-directory:start -->\n${partyDirectory("en")}\n<!-- party-directory:end -->`;
  source = source.replace(partyMarker, "");
  if (!source.includes("<!-- puzzle-room:start -->")) throw new Error("play.html: requires the puzzle directory boundary");
  source = source.replace(/^([ \t]*)<!-- puzzle-room:start -->/mu, (_match, indent) => `${indent}${partySection}\n${indent}<!-- puzzle-room:start -->`);
  let replaced = false;
  const result = source.replace(/(<script\b[^>]*type="application\/ld\+json"[^>]*>)([\s\S]*?)(<\/script>)/gu, (match, open, body, close) => {
    const document = JSON.parse(body);
    if (document["@type"] !== "ItemList") return match;
    replaced = true;
    const list = {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: "Free Riddle Arabia Games",
      numberOfItems: DISCOVERABLE_GAMES.length,
      itemListElement: DISCOVERABLE_GAMES.map((game, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: game.names.en,
        url: `${SITE_ORIGIN}${gamePath(game, "en")}`,
      })),
    };
    return `${open}\n${jsonLd(list)}\n    ${close}`;
  });
  if (!replaced) throw new Error("play.html: requires an ItemList for the visible game catalog");
  return result;
}

function desiredOutputs() {
  for (const page of RIDDLE_ARABIA_SEO_PAGES) {
    const cards = loadPageCards(page);
    for (const lang of ["en", "ar"]) {
      const relativePath = lang === "en"
        ? `${page.paths.en.slice(1)}.html`
        : `${page.paths.ar.slice(1)}index.html`;
      emit(
        relativePath,
        page.kind === "games" ? renderGamesExperience(page, lang) : renderQuizExperience(page, lang, cards),
      );
    }
  }
  emit("collections.html", renderCollectionsPage("en"));
  emit("ar/collections/index.html", renderCollectionsPage("ar"));
  emit("about.html", renderAboutPage("en"));
  emit("ar/about/index.html", renderAboutPage("ar"));
  emit("mind-lab.html", renderMindLabDirectory());
  for (const category of categories) {
    if (category.slug === "kids-riddles") continue; // Dedicated kids generator owns the learning hub.
    emit(`${category.slug}.html`, renderFunctionalCategoryShell(category, "en"));
    emit(`ar/topics/${category.slug}/index.html`, renderFunctionalCategoryShell(category, "ar"));
  }
  emit("play.html", renderPlayCatalog());
  emit("sitemap.xml", renderSitemap());
}

function retiredPaths() {
  const paths = [...RETIRED_LEGACY_SEO_DIRECTORIES];
  for (const category of categories) {
    paths.push(`${category.slug}/page`);
    paths.push(`ar/topics/${category.slug}/page`);
  }
  return paths;
}

function removeRetiredOutput(relativePath) {
  const target = path.join(root, relativePath);
  if (!fs.existsSync(target)) return;
  if (checkOnly) {
    stale.push(relativePath);
    return;
  }
  fs.rmSync(target, { recursive: true, force: true });
}

function writeOutputs() {
  for (const [relativePath, content] of outputs) {
    const target = path.join(root, relativePath);
    const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
    if (current === content) continue;
    if (checkOnly) {
      stale.push(relativePath);
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

desiredOutputs();
for (const relativePath of retiredPaths()) removeRetiredOutput(relativePath);
writeOutputs();

if (stale.length) {
  console.error(`Riddle Arabia SEO generation is stale for ${stale.length} file(s):`);
  for (const file of [...new Set(stale)].sort((left, right) => left.localeCompare(right))) console.error(`- ${file}`);
  process.exit(1);
}

console.log(
  `${checkOnly ? "Riddle Arabia SEO generation is current" : "Generated Riddle Arabia SEO"}: `
  + `${RIDDLE_ARABIA_SEO_PAGES.length} original bilingual experience pairs, `
  + `${(categories.length - 1) * 2} functional noindex topic shells, and a focused sitemap.`,
);
