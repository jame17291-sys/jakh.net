#!/usr/bin/env node
// Draws each public page's link-preview image and points the page at it.
//
//   node scripts/generate-share-images.mjs --fonts DIR   # draw images, update pages
//   node scripts/generate-share-images.mjs --check       # pages match the manifest
//
// Drawing needs python3 with Pillow built with libraqm, and a font folder
// holding NotoSansArabic-ExtraBold.ttf, NotoSansArabic-Bold.ttf, Lora-Bold.ttf
// and Lora-SemiBold.ttf (Google Fonts, SIL Open Font License). The fonts are
// not committed; the images are. --check needs neither, so CI can run it.
// Re-run after changing a page title: until then the page falls back to the
// shared assets/riddlearabia-og-image.png. See docs/SEO-ARCHITECTURE.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isGoogleVerificationAsset } from "./public-seo-release-contract.mjs";
import {
  SHARE_IMAGE_DIR,
  SHARE_MANIFEST_PATH,
  SHARE_ROOT as root,
  applyShareImage,
  decodeHtml,
  loadShareManifest,
  pageIdentity,
  titleCarriesPublishedTotals,
} from "./share-images.mjs";

const args = process.argv.slice(2);
const check = args.includes("--check");
const fontsIndex = args.indexOf("--fonts");
const fontDir = fontsIndex === -1 ? null : path.resolve(args[fontsIndex + 1] || "");
if (!check && !fontDir) {
  console.error("Usage: node scripts/generate-share-images.mjs --fonts DIR | --check");
  process.exit(2);
}

const KIDS_ACTIVITY = /\/kids-riddles\/activities\/kids-\d+-\d+-[a-z]+-\d+\/$/u;
const BRAND_SUFFIX = /\s*[|·—–-]\s*(?:Riddle Arabia|ريدل أرابيا)\s*$/u;

function trackedHtml() {
  const result = spawnSync("git", ["ls-files", "-z", "*.html"], { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`);
  return result.stdout.split("\0").filter(Boolean).sort((left, right) => left.localeCompare(right, "en"));
}

function quarantinedSlugs() {
  const file = path.join(root, "docs/content-review/production-quarantine.json");
  if (!fs.existsSync(file)) return new Set();
  return new Set((JSON.parse(fs.readFileSync(file, "utf8")).categories || []).map((category) => category.slug));
}

function slugForPath(pagePath) {
  const slug = pagePath.replace(/^\/+|\/+$/gu, "").replaceAll("/", "-");
  if (!slug) return "home";
  return slug === "ar" ? "ar-home" : slug;
}

function eyebrow(html) {
  const current = html.match(/<a\s+href="[^"]*"\s+data-nav="([a-z]+)"\s+aria-current="page">([^<]+)<\/a>/u);
  if (!current || current[1] === "home") return null;
  return decodeHtml(current[2]).trim();
}

function illustration(html, pagePath) {
  const body = html.slice(html.search(/<\/header>/u) + 1 || 0);
  const name = body.match(/\/assets\/illustrations\/([a-z0-9-]+)-(?:240|480|640|960)\.webp/u)?.[1];
  const chosen = name || (pagePath.includes("kids-riddles") ? "kids-riddles" : "home-discovery");
  const file = `assets/illustrations/${chosen}-960.webp`;
  if (!fs.existsSync(path.join(root, file))) throw new Error(`Missing illustration ${file} for ${pagePath}`);
  return file;
}

function sharePages() {
  const held = quarantinedSlugs();
  const pages = [];
  for (const relative of trackedHtml()) {
    const bytes = fs.readFileSync(path.join(root, relative));
    if (relative === "404.html" || isGoogleVerificationAsset(relative, bytes)) continue;
    const html = bytes.toString("utf8");
    const identity = pageIdentity(html);
    if (!identity || !identity.title || !/<meta\s+property="og:image"\s/u.test(html)) continue;
    if (KIDS_ACTIVITY.test(identity.path)) continue;
    const topic = identity.path.match(/^\/(?:ar\/topics\/)?([a-z0-9-]+)\/?$/u)?.[1];
    if (topic && held.has(topic)) continue;
    if (titleCarriesPublishedTotals(identity.title)) continue;
    const lang = html.match(/<html\b[^>]*\blang="([a-z]+)"/u)?.[1] === "ar" ? "ar" : "en";
    pages.push({
      relative,
      path: identity.path,
      pageTitle: identity.title,
      lang,
      title: identity.title.replace(BRAND_SUFFIX, "").trim() || identity.title,
      eyebrow: eyebrow(html),
      art: illustration(html, identity.path),
    });
  }
  return pages;
}

function draw(pages) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "riddlearabia-share-"));
  try {
    const jobs = pages.map((page) => ({
      out: path.join(work, `${slugForPath(page.path)}.jpg`),
      lang: page.lang,
      title: page.title,
      eyebrow: page.eyebrow,
      art: page.art,
    }));
    const jobFile = path.join(work, "jobs.json");
    fs.writeFileSync(jobFile, JSON.stringify(jobs));
    const result = spawnSync("python3", [path.join(root, "scripts/render-share-images.py"), jobFile, fontDir], { cwd: root, stdio: "inherit" });
    if (result.status !== 0) throw new Error("Drawing the share images failed");

    const outputDir = path.join(root, SHARE_IMAGE_DIR);
    fs.mkdirSync(outputDir, { recursive: true });
    const pagesManifest = {};
    const keep = new Set();
    pages.forEach((page, index) => {
      const bytes = fs.readFileSync(jobs[index].out);
      const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
      const name = `${slugForPath(page.path)}.${digest}.jpg`;
      fs.writeFileSync(path.join(outputDir, name), bytes);
      keep.add(name);
      pagesManifest[page.path] = { image: `${SHARE_IMAGE_DIR}/${name}`, title: page.pageTitle };
    });
    for (const name of fs.readdirSync(outputDir)) {
      if (!keep.has(name)) fs.rmSync(path.join(outputDir, name));
    }
    const sorted = Object.fromEntries(Object.entries(pagesManifest).sort(([left], [right]) => left.localeCompare(right, "en")));
    const manifest = {
      generatedBy: "scripts/generate-share-images.mjs",
      format: 1,
      type: "image/jpeg",
      width: 1200,
      height: 630,
      pages: sorted,
    };
    fs.writeFileSync(SHARE_MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (!check) draw(sharePages());

const manifest = loadShareManifest({ fresh: true });
const problems = [];
for (const entry of Object.values(manifest.pages || {})) {
  if (!fs.existsSync(path.join(root, entry.image))) problems.push(`missing image ${entry.image}`);
}
let updated = 0;
let own = 0;
for (const relative of trackedHtml()) {
  const file = path.join(root, relative);
  const html = fs.readFileSync(file, "utf8");
  const next = applyShareImage(html);
  if (next.includes(`/${SHARE_IMAGE_DIR}/`)) own += 1;
  if (next === html) continue;
  if (check) problems.push(`${relative} does not use its share image; run node scripts/generate-share-images.mjs --fonts DIR`);
  else {
    fs.writeFileSync(file, next);
    updated += 1;
  }
}
if (problems.length) {
  console.error(`Share images are stale (${problems.length}):`);
  for (const problem of problems.slice(0, 20)) console.error(`- ${problem}`);
  process.exit(1);
}
console.log(check
  ? `Share images are current: ${own} pages use their own preview image.`
  : `Drew ${Object.keys(manifest.pages || {}).length} share images; ${own} pages use their own preview image (${updated} updated).`);
