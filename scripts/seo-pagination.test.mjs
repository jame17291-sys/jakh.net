import { pageIdentity, shareImageFor } from "./share-images.mjs";
import { kidsSearchRoutePairs } from './generate-kids-pages.mjs';
import { TOPIC_ILLUSTRATIONS } from "../site-illustrations.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  RETIRED_LEGACY_SEO_DIRECTORIES,
  PRESERVED_GAME_SLUGS,
  RIDDLE_ARABIA_GAME_CATALOG,
  RIDDLE_ARABIA_PUZZLE_CATALOG,
  RIDDLE_ARABIA_SEO_PAGES,
  questionCountLabel,
} from "./riddlearabia-seo.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const siteOrigin = "https://riddlearabia.com";
const catalog = JSON.parse(fs.readFileSync(path.join(root, "data", "catalog.json"), "utf8"));
const sitemap = fs.readFileSync(path.join(root, "sitemap.xml"), "utf8");

function decodeAttribute(value) {
  return String(value)
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function read(relative) {
  return fs.readFileSync(path.join(root, relative), "utf8");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function decodeHtml(value) {
  return String(value ?? "")
    .replace(/&#x([0-9a-f]+);/giu, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#([0-9]+);/gu, (_, code) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/&quot;/giu, '"')
    .replace(/&#39;/giu, "'")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&amp;/giu, "&");
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function meta(source, attribute, value) {
  const tags = [...source.matchAll(/<meta\b[^>]*>/giu)].map((match) => match[0]);
  const tag = tags.find((candidate) => new RegExp(`\\b${attribute}="${escapeRegex(value)}"`, "iu").test(candidate));
  return decodeHtml(tag?.match(/\bcontent="([^"]*)"/iu)?.[1] || "");
}

function link(source, rel, hreflang = "") {
  const tags = [...source.matchAll(/<link\b[^>]*>/giu)].map((match) => match[0]);
  const tag = tags.find((candidate) => {
    const relation = candidate.match(/\brel="([^"]*)"/iu)?.[1]?.split(/\s+/u) || [];
    const language = candidate.match(/\bhreflang="([^"]*)"/iu)?.[1] || "";
    return relation.includes(rel) && language === hreflang;
  });
  return tag?.match(/\bhref="([^"]*)"/iu)?.[1] || "";
}

function title(source) {
  return decodeHtml(source.match(/<title>([\s\S]*?)<\/title>/iu)?.[1] || "").replace(/\s+/gu, " ").trim();
}

function relativeFor(page, lang) {
  return lang === "en"
    ? `${page.paths.en.slice(1)}.html`
    : `${page.paths.ar.slice(1)}index.html`;
}

function canonicalFor(page, lang) {
  return `${siteOrigin}${page.paths[lang]}`;
}

function jsonLdNodes(source) {
  const nodes = [];
  for (const match of source.matchAll(/<script\b[^>]*\btype="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/giu)) {
    const document = JSON.parse(match[1]);
    const visit = (value) => {
      if (Array.isArray(value)) return value.forEach(visit);
      if (!value || typeof value !== "object") return;
      if (value["@type"]) nodes.push(value);
      for (const child of Object.values(value)) visit(child);
    };
    visit(document);
  }
  return nodes;
}

function hasType(node, expected) {
  const types = Array.isArray(node?.["@type"]) ? node["@type"] : [node?.["@type"]];
  return types.includes(expected);
}

function sourceCard(slug, id) {
  const cards = JSON.parse(read(`data/${slug}.json`));
  const card = cards.find((candidate) => candidate.id === id);
  assert.ok(card, `${slug}/${id} must remain in the source question bank`);
  return card;
}

function sitemapEntries() {
  return [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/gu)].map((match) => {
    const block = match[1];
    return {
      block,
      loc: block.match(/<loc>([^<]+)<\/loc>/u)?.[1] || "",
    };
  });
}

test("the public SEO surface is twenty-two original bilingual Riddle Arabia experiences", () => {
  // Eight editorial experiences, plus Math riddles and Hard riddles (2026-11-08, #186), plus
  // Science, Geography, Football and Flags (2026-11-09, roadmap phase 3, #200), plus History,
  // Animals, Space and Anime (2026-11-09, round three), plus TV shows and Psychology
  // (2026-11-18, round four), plus the seasonal Ramadan riddles (2026-12-19), plus Story
  // riddles (2026-12-21, riddle hubs). Every further
  // page is a deliberate addition here.
  assert.equal(RIDDLE_ARABIA_SEO_PAGES.length, 22, "the experience architecture must stay compact and intentional");
  const titles = { en: new Set(), ar: new Set() };

  for (const experience of RIDDLE_ARABIA_SEO_PAGES) {
    for (const lang of ["en", "ar"]) {
      const other = lang === "en" ? "ar" : "en";
      const relative = relativeFor(experience, lang);
      const source = read(relative);
      const canonical = canonicalFor(experience, lang);

      assert.equal(title(source), experience.titles[lang], `${relative}: original editorial title`);
      assert.equal(meta(source, "name", "description"), experience.descriptions[lang], `${relative}: original editorial description`);
      assert.equal(link(source, "canonical"), canonical, `${relative}: self canonical`);
      assert.equal(link(source, "alternate", "en"), canonicalFor(experience, "en"), `${relative}: English alternate`);
      assert.equal(link(source, "alternate", "ar"), canonicalFor(experience, "ar"), `${relative}: Arabic alternate`);
      assert.equal(link(source, "alternate", "x-default"), canonicalFor(experience, "en"), `${relative}: default alternate`);
      assert.match(source, new RegExp(`<html\\b[^>]*\\blang="${lang}"`, "iu"), `${relative}: page language`);
      if (lang === "ar") assert.match(source, /<html\b[^>]*\bdir="rtl"/iu, `${relative}: Arabic direction`);
      assert.match(source, new RegExp(`data-seo-experience="${escapeRegex(experience.key)}"`, "u"), `${relative}: explicit experience marker`);
      assert.match(source, /\/assets\/riddlearabia-logo\.webp/u, `${relative}: supplied logo`);
      assert.match(source, /<nav class="primary-navigation"/u, `${relative}: shared navigation`);
      assert.match(source, /<script defer src="\/site-navigation\.js"><\/script>/u, `${relative}: lightweight shared navigation`);
      assert.doesNotMatch(source, /<script\b[^>]*src="\/app\.js/u, `${relative}: static questions must not load the application`);
      for (const key of ["home", "library", "games", "daily"]) {
        assert.match(source, new RegExp(`<a\\b[^>]*data-nav="${key}"`, "u"), `${relative}: ${key} is a real navigation link`);
      }
      assert.match(source, /<a\b[^>]*data-site-profile[^>]*href="[^"]*\?profile=1"/u, `${relative}: usable Profile fallback`);
      assert.equal(meta(source, "property", "og:url"), canonical, `${relative}: social canonical`);
      assert.equal(meta(source, "property", "og:image"), `${siteOrigin}/${shareImageFor(pageIdentity(source)).image}`, `${relative}: social image`);
      assert.match(meta(source, "property", "og:image"), /\/assets\/share\/[a-z0-9-]+\.[a-f0-9]{16}\.jpg$/u, `${relative}: page-specific social image`);
      assert.equal(meta(source, "name", "twitter:card"), "summary_large_image", `${relative}: social card`);
      assert.doesNotMatch(source, /\bJAKH(?:\s+Riddles)?\b|(?:https?:\/\/)?(?:www\.)?jakh\.net/iu, `${relative}: retired public identity`);
      assert.doesNotMatch(source, /\/page\/|[?&]lang=(?:en|ar)(?:[&#"]|$)/iu, `${relative}: no legacy pagination or locale query`);
      assert.ok(!titles[lang].has(title(source)), `${relative}: title must be unique in ${lang}`);
      titles[lang].add(title(source));

      const nodes = jsonLdNodes(source);
      if (experience.kind === "games") {
        const collection = nodes.find((node) => hasType(node, "CollectionPage"));
        const games = nodes.find((node) => hasType(node, "ItemList"));
        assert.equal(collection?.url, canonical, `${relative}: self-canonical games collection`);
        assert.equal(games?.numberOfItems, RIDDLE_ARABIA_GAME_CATALOG.length + RIDDLE_ARABIA_PUZZLE_CATALOG.length, `${relative}: complete game list`);
        for (const game of [...RIDDLE_ARABIA_PUZZLE_CATALOG, ...RIDDLE_ARABIA_GAME_CATALOG]) {
          const href = game.paths?.[lang] || (lang === "ar" ? `/ar/games/${game.slug}/` : `/${game.slug}`);
          assert.match(source, new RegExp(`href="${escapeRegex(href)}"`, "u"), `${relative}: links ${game.slug}`);
        }
        continue;
      }

      const expectedCards = experience.cards.map(([slug, id]) => sourceCard(slug, id));
      const expectedIds = expectedCards.map((card) => card.id);
      const cardIds = [...source.matchAll(/<article\b[^>]*\bclass="seo-qa-card(?: members-only)?"[^>]*\bdata-card-id="([^"]+)"/giu)]
        .map((match) => match[1]);
      assert.deepEqual(cardIds, expectedIds, `${relative}: original curated card order`);
      assert.equal(new Set(cardIds).size, cardIds.length, `${relative}: no duplicate curated card`);

      const quiz = nodes.find((node) => hasType(node, "Quiz"));
      assert.ok(quiz, `${relative}: Quiz structured data`);
      assert.equal(quiz.url, canonical, `${relative}: Quiz canonical URL`);
      assert.equal(quiz.inLanguage, lang, `${relative}: Quiz language`);
      assert.deepEqual(
        quiz.hasPart.map((part) => decodeURIComponent(String(part["@id"]).split("#").at(-1))),
        expectedIds,
        `${relative}: structured data follows the curated source selection`,
      );
      for (const card of expectedCards) {
        assert.ok(source.includes(escapeHtml(card.question[lang])), `${relative}: visible question ${card.id}`);
        assert.ok(source.includes(escapeHtml(card.answer[lang])), `${relative}: visible answer ${card.id}`);
      }
      const articles = [...source.matchAll(/<article\b[^>]*class="seo-qa-card(?: members-only)?"[^>]*>([\s\S]*?)<\/article>/gu)];
      assert.equal(articles.length, expectedCards.length);
      for (const [index, [, article]] of articles.entries()) {
        assert.match(article, /<\/details>\s*<div class="seo-qa-actions">\s*<a class="text-btn collection-topic-link"/u, `${relative}: full-topic link is visible before revealing an answer`);
        const share = article.match(/<a class="text-btn collection-share-link" href="([^"]+)" target="_blank" rel="noopener noreferrer">/u);
        assert.ok(share, `${relative}: card ${index + 1} offers a WhatsApp share link outside the answer`);
        const shareUrl = new URL(decodeAttribute(share[1]));
        assert.equal(shareUrl.origin + shareUrl.pathname, "https://wa.me/", `${relative}: shares through wa.me`);
        const text = shareUrl.searchParams.get("text");
        const card = expectedCards[index];
        assert.ok(text.includes(card.question[lang]), `${relative}: ${card.id} share text carries the question`);
        assert.ok(text.endsWith(`${canonical}#${encodeURIComponent(card.id)}`), `${relative}: ${card.id} share text links back to the card`);
        assert.ok(!text.includes(lang === "ar" ? "الحل:" : "Answer:"), `${relative}: ${card.id} share text keeps the answer hidden`);
      }
      const collectionShare = source.match(/<a class="primary-btn collection-share-button" href="([^"]+)" target="_blank" rel="noopener noreferrer">/u);
      assert.ok(collectionShare, `${relative}: offers a collection WhatsApp share`);
      assert.ok(new URL(decodeAttribute(collectionShare[1])).searchParams.get("text").endsWith(canonical), `${relative}: collection share links to its canonical page`);
      assert.match(source, /class="collection-subset-note"/u, `${relative}: states the subset relationship`);
      assert.match(source, /class="collection-source-links"/u, `${relative}: full source topics are directly available`);
      const sourceTopicCount = new Set(experience.cards.map(([slug]) => slug)).size;
      if (sourceTopicCount > 3) {
        assert.match(source, /<details class="collection-source-topics"><summary>[^<]+\(\d+\)<\/summary><nav class="collection-source-links"/u, `${relative}: many source topics fold into one line`);
      } else {
        assert.doesNotMatch(source, /class="collection-source-topics"/u, `${relative}: a few source topics stay visible`);
      }
      assert.deepEqual(
        quiz.educationalAlignment
          .filter((item) => item.alignmentType === "educationalSubject")
          .map((item) => item.targetName),
        experience.subjects[lang],
        `${relative}: editorial subject framing`,
      );
      assert.equal(other === "ar" || other === "en", true);
    }
  }
});

test("collections and about are newly authored hubs, not inherited bulk SEO pages", () => {
  const hubs = [
    ["collections.html", "ar/collections/index.html", "/collections", "/ar/collections/", "CollectionPage"],
    ["about.html", "ar/about/index.html", "/about", "/ar/about/", "AboutPage"],
  ];
  for (const [enRelative, arRelative, enPath, arPath, structuredType] of hubs) {
    for (const [relative, lang, ownPath, otherPath] of [[enRelative, "en", enPath, arPath], [arRelative, "ar", arPath, enPath]]) {
      const source = read(relative);
      assert.equal(link(source, "canonical"), `${siteOrigin}${ownPath}`, `${relative}: self canonical`);
      assert.equal(link(source, "alternate", "en"), `${siteOrigin}${enPath}`, `${relative}: English alternate`);
      assert.equal(link(source, "alternate", "ar"), `${siteOrigin}${arPath}`, `${relative}: Arabic alternate`);
      assert.match(source, new RegExp(`<html\\b[^>]*\\blang="${lang}"`, "iu"), `${relative}: language`);
      assert.match(source, /\/assets\/riddlearabia-logo\.webp/u, `${relative}: supplied logo`);
      assert.doesNotMatch(source, /\bJAKH(?:\s+Riddles)?\b|(?:https?:\/\/)?(?:www\.)?jakh\.net/iu, `${relative}: retired identity`);
      assert.ok(jsonLdNodes(source).some((node) => hasType(node, structuredType)), `${relative}: ${structuredType} structured data`);
      assert.equal(otherPath.length > 0, true);
    }
  }

  for (const lang of ["en", "ar"]) {
    const relative = lang === "en" ? "collections.html" : "ar/collections/index.html";
    const source = read(relative);
    const collections = RIDDLE_ARABIA_SEO_PAGES.filter((page) => page.kind !== "games");
    const expectedHrefs = collections.map((page) => page.paths[lang]);
    assert.equal((source.match(/class="seo-hub-card"/gu) || []).length, collections.length, `${relative}: one card per short question collection, no duplicate Games hub`);
    for (const href of expectedHrefs) assert.match(source, new RegExp(`href="${escapeRegex(href)}"`, "u"), `${relative}: links ${href}`);
    const listing = jsonLdNodes(source).find((node) => hasType(node, "ItemList"));
    assert.equal(listing.numberOfItems, collections.length, `${relative}: truthful structured collection count`);
    assert.equal(listing.itemListElement.length, collections.length, `${relative}: complete collection listing`);
  }
});

test("the no-script topic directory gives public topics exclusive artwork and direct links", () => {
  const source = read("mind-lab.html");
  const directory = source.match(/<!-- SEO:DIRECTORY:START -->([\s\S]*?)<!-- SEO:DIRECTORY:END -->/u)?.[1] || "";
  assert.ok(directory, "the generated directory fallback must be present");
  assert.equal(new Set(Object.values(TOPIC_ILLUSTRATIONS)).size, 48, 'each public topic owns a different illustration');
  assert.equal((directory.match(/class="ra-art ra-art-section"/gu) || []).length, catalog.sections.length, "one illustration per subject section");
  const cards = [...directory.matchAll(/<a class="category-card compact-topic-card" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gu)];
  // Every public topic has a directory card again, Kids Riddles included (re-listed
  // 24 Oct 2026 so the kids riddle cards are easy to find).
  const listed = catalog.categories.filter((category) => category.listedInDirectory !== false);
  assert.equal(listed.length, catalog.categories.length);
  assert.equal(cards.length, listed.length, "every listed source topic has a no-script link before publication quarantine projection");
  assert.ok(cards.some(([, href]) => href === "/kids-riddles"), "Kids Riddles has a directory card");
  assert.equal(new Set(cards.map(([, href]) => href)).size, cards.length, "no duplicate topic links");
  for (const category of listed) {
    const [, , markup] = cards.find(([, href]) => href === `/${category.slug}`) || [];
    assert.ok(markup, `${category.slug}: direct topic link`);
    const id = TOPIC_ILLUSTRATIONS[category.slug];
    if (id) {
      assert.equal((markup.match(/<img\b/gu) || []).length, 1, `${category.slug}: one picture`);
      assert.ok(markup.includes(`data-illustration="${id}"`), `${category.slug}: assigned picture`);
      assert.ok(markup.includes('loading="lazy"'), `${category.slug}: defer offscreen artwork`);
    }
    assert.ok(markup.includes(`<h3 class="category-title">${escapeHtml(category.title.en)}</h3>`), `${category.slug}: current topic title`);
    assert.ok(markup.includes(`<span class="category-card-label">${category.count} questions</span>`), `${category.slug}: catalog question count`);
  }
});

test("generic topic routes remain functional noindex application shells without static SEO pagination", () => {
  assert.equal(catalog.categories.length, 53, "source categories stay available to the app");
  for (const category of catalog.categories.filter(c => c.slug !== "kids-riddles")) {
    for (const [lang, relative, canonical, alternate] of [
      ["en", `${category.slug}.html`, `${siteOrigin}/${category.slug}`, `${siteOrigin}/ar/topics/${category.slug}/`],
      ["ar", `ar/topics/${category.slug}/index.html`, `${siteOrigin}/ar/topics/${category.slug}/`, `${siteOrigin}/${category.slug}`],
    ]) {
      const source = read(relative);
      assert.equal(link(source, "canonical"), canonical, `${relative}: self canonical`);
      assert.equal(link(source, "alternate", "en"), `${siteOrigin}/${category.slug}`, `${relative}: English alternate`);
      assert.equal(link(source, "alternate", "ar"), `${siteOrigin}/ar/topics/${category.slug}/`, `${relative}: Arabic alternate`);
      assert.match(meta(source, "name", "robots"), /\bnoindex\b/iu, `${relative}: excluded from the search sitemap`);
      assert.match(source, new RegExp(`<body\\b[^>]*data-page="category"[^>]*data-category="${escapeRegex(category.slug)}"`, "u"), `${relative}: app category binding`);
      assert.doesNotMatch(source, /\bid="categoryImage"/u, `${relative}: no duplicate large category artwork`);
      if (category.slug === 'tv-shows-trivia') {
        assert.match(source, /id="tvTrivia"/u, `${relative}: bilingual quiz mount`);
        assert.match(source, /data-tv="mixed"/u, `${relative}: immediate quiz action`);
        assert.ok(source.indexOf('data-tv="mixed"') < source.indexOf('data-tv="sync"'), `${relative}: play precedes account promotion`);
      } else {
        assert.match(source, /<a class="primary-btn" href="#cardGrid">/u, `${relative}: direct start-practice action`);
        assert.match(source, /<details class="question-filters">\s*<summary>/u, `${relative}: optional filters start collapsed`);
        assert.ok(source.indexOf('id="cardGrid"') < source.indexOf('id="categorySummaryMount"'), `${relative}: questions precede account promotion`);
      }
      assert.match(source, /data-nav="library" aria-current="page"/u, `${relative}: library remains the parent destination`);
      assert.match(source, /<script src="\/app\.js\?v=/u, `${relative}: application runtime`);
      assert.doesNotMatch(source, /<article\b[^>]*(?:riddle-card|seo-qa-card)/iu, `${relative}: no static SEO card copy`);
      assert.doesNotMatch(source, /<link\b[^>]*\brel="(?:prev|next)"|\/page\//iu, `${relative}: no pagination graph`);
      assert.match(source, new RegExp(`<html\\b[^>]*\\blang="${lang}"`, "iu"), `${relative}: language`);
      assert.equal(alternate.length > 0, true);
    }
    assert.equal(fs.existsSync(path.join(root, category.slug, "page")), false, `${category.slug}: English pagination deleted`);
    assert.equal(fs.existsSync(path.join(root, "ar", "topics", category.slug, "page")), false, `${category.slug}: Arabic pagination deleted`);
  }
});

test("the sitemap is exactly the compact indexable architecture", () => {
  const pairs = [
    ["/", "/ar/"],
    ["/mind-lab", "/ar/mind-lab/"],
    ["/collections", "/ar/collections/"],
    ["/play", "/ar/play/"],
    ["/daily", "/ar/daily/"],
    ["/about", "/ar/about/"],
    ["/privacy", "/ar/privacy/"],
    ...RIDDLE_ARABIA_SEO_PAGES.map((page) => [page.paths.en, page.paths.ar]),
    ...RIDDLE_ARABIA_GAME_CATALOG.map((game) => [`/${game.slug}`, `/ar/games/${game.slug}/`]),
    ...RIDDLE_ARABIA_PUZZLE_CATALOG.map((game) => [game.paths.en, game.paths.ar]),
    ...PRESERVED_GAME_SLUGS.map((slug) => [`/${slug}`, `/ar/games/${slug}/`]),
    ...kidsSearchRoutePairs().map(page => [page.en, page.ar]),
  ];
  const entries = sitemapEntries();
  const urls = entries.map((entry) => entry.loc);
  const expectedUrls = pairs.flatMap(([enPath, arPath]) => [`${siteOrigin}${enPath}`, `${siteOrigin}${arPath}`]);
  assert.deepEqual(urls.sort(), [...expectedUrls].sort(), "only indexable, purposeful routes belong in the sitemap");
  assert.equal(new Set(urls).size, urls.length, "sitemap must not duplicate a route");
  for (const [enPath, arPath] of pairs) {
    const en = `${siteOrigin}${enPath}`;
    const ar = `${siteOrigin}${arPath}`;
    for (const canonical of [en, ar]) {
      const entry = entries.find((candidate) => candidate.loc === canonical);
      assert.ok(entry, `${canonical}: sitemap entry`);
      assert.match(entry.block, new RegExp(`hreflang="en" href="${escapeRegex(en)}"`, "u"), `${canonical}: English alternate`);
      assert.match(entry.block, new RegExp(`hreflang="ar" href="${escapeRegex(ar)}"`, "u"), `${canonical}: Arabic alternate`);
      assert.match(entry.block, new RegExp(`hreflang="x-default" href="${escapeRegex(en)}"`, "u"), `${canonical}: default alternate`);
    }
  }
  for (const category of catalog.categories.filter(c => c.slug !== "kids-riddles")) {
    assert.equal(urls.includes(`${siteOrigin}/${category.slug}`), false);
    assert.equal(urls.includes(`${siteOrigin}/ar/topics/${category.slug}/`), false);
  }
});

test("retired SEO directories and every paginated artifact are absent from the public source", () => {
  for (const relative of RETIRED_LEGACY_SEO_DIRECTORIES) {
    assert.equal(fs.existsSync(path.join(root, relative)), false, `${relative}: retired legacy directory`);
  }
  const htmlFiles = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if ([".git", "node_modules", "site-worker", "worker", "dist"].includes(entry.name)) continue;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(filename);
      else if (entry.isFile() && entry.name.endsWith(".html")) htmlFiles.push(path.relative(root, filename).split(path.sep).join("/"));
    }
  };
  visit(root);
  assert.equal(htmlFiles.some((relative) => /(?:^|\/)page\/\d+\/index\.html$/u.test(relative)), false, "no public pagination artifact may return");
});

test("question counts use correct Arabic number agreement", () => {
  for (const [count, plain, selected] of [
    [1, "سؤال واحد", "سؤال واحد مختار"],
    [2, "سؤالان", "سؤالان مختاران"],
    [3, "3 أسئلة", "3 أسئلة مختارة"],
    [8, "8 أسئلة", "8 أسئلة مختارة"],
    [10, "10 أسئلة", "10 أسئلة مختارة"],
    [11, "11 سؤالًا", "11 سؤالًا مختارًا"],
    [30, "30 سؤالًا", "30 سؤالًا مختارًا"],
    [100, "100 سؤال", "100 سؤال مختار"],
    [101, "101 سؤال", "101 سؤال مختار"],
    [102, "102 سؤال", "102 سؤال مختار"],
    [103, "103 أسئلة", "103 أسئلة مختارة"],
    [130, "130 سؤالًا", "130 سؤالًا مختارًا"],
    [1000, "1000 سؤال", "1000 سؤال مختار"],
  ]) {
    assert.equal(questionCountLabel(count, "ar"), plain, `${count}`);
    assert.equal(questionCountLabel(count, "ar", { selected: true }), selected, `${count} selected`);
  }
  assert.equal(questionCountLabel(30, "en"), "30 questions");
  assert.equal(questionCountLabel(30, "en", { selected: true }), "30 selected questions");
  assert.equal(questionCountLabel(1, "en"), "1 question");
  assert.throws(() => questionCountLabel(-1, "ar"));
  for (const relative of ["ar/alghaz/index.html", "ar/alghaz-arabiya/index.html", "ar/collections/index.html"]) {
    assert.doesNotMatch(read(relative), /(?:[1-9]\d) أسئلة/u, `${relative}: no plural noun after 11-99`);
  }
});
