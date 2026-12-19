// Per-page link-preview images (Open Graph / Twitter card).
//
// scripts/generate-share-images.mjs draws one 1200x630 JPEG per public page
// into assets/share/ and records it in scripts/share-images.json. Every page
// generator passes its HTML through applyShareImage(), so a page points at its
// own image while the image still matches the page title, and at the shared
// assets/riddlearabia-og-image.png otherwise. See docs/SEO-ARCHITECTURE.md.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SHARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SHARE_MANIFEST_PATH = path.join(SHARE_ROOT, "scripts", "share-images.json");
export const SHARE_IMAGE_DIR = "assets/share";
export const SITE_ORIGIN = "https://riddlearabia.com";
export const DEFAULT_SHARE_IMAGE = Object.freeze({
  image: "assets/riddlearabia-og-image.png",
  type: "image/png",
  width: 1200,
  height: 630,
});

// Kids activities share the image of their learning area, so the repository
// does not carry close to a thousand near-identical pictures.
const KIDS_ACTIVITY = /^(\/(?:ar\/topics\/)?kids-riddles\/)activities\/kids-(?:\d+-\d+)-([a-z]+)-\d+\/$/u;

let cachedManifest;

export function loadShareManifest({ fresh = false } = {}) {
  if (!fresh && cachedManifest) return cachedManifest;
  cachedManifest = fs.existsSync(SHARE_MANIFEST_PATH)
    ? JSON.parse(fs.readFileSync(SHARE_MANIFEST_PATH, "utf8"))
    : { format: 1, width: 1200, height: 630, type: "image/jpeg", pages: {} };
  return cachedManifest;
}

export function decodeHtml(value) {
  return String(value ?? "")
    .replace(/&#(\d+);/gu, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/giu, (_match, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&");
}

function metaContent(html, attribute, name) {
  const tag = String(html).match(new RegExp(`<meta\\s+${attribute}="${name}"\\s+content="([^"]*)"`, "u"));
  return tag ? decodeHtml(tag[1]) : null;
}

export function pageIdentity(html) {
  const canonical = String(html).match(/<link\s+rel="canonical"\s+href="([^"]+)"/u)?.[1];
  if (!canonical || !canonical.startsWith(`${SITE_ORIGIN}/`)) return null;
  return {
    path: new URL(canonical).pathname,
    title: metaContent(html, "property", "og:title"),
  };
}

// The static build rewrites topic and question totals in titles to the public
// (post-quarantine) figures, so a title that carries a topic count or a
// four-digit total is never drawn into an image: the picture would keep the
// unrewritten number.
export function titleCarriesPublishedTotals(title) {
  // A year such as "Ramadan 2027" is not a published total.
  return /\d+\s+(?:(?:clear|quiz)\s+)?(?:topics|categories)\b|\d+-topic\b|\d+\s+(?:موضوع|فئة)|\d{1,3},\d{3}|\b(?!20[2-3]\d\b)\d{4,}/iu.test(String(title));
}

export function shareImageFor({ path: pagePath, title }) {
  const manifest = loadShareManifest();
  const pages = manifest.pages || {};
  const own = pages[pagePath];
  let entry = own && own.title === title ? own : null;
  if (!entry) {
    const activity = KIDS_ACTIVITY.exec(pagePath || "");
    if (activity) entry = pages[`${activity[1]}areas/${activity[2]}/`] || null;
  }
  if (!entry) return { ...DEFAULT_SHARE_IMAGE, own: false };
  return { image: entry.image, type: manifest.type, width: manifest.width, height: manifest.height, own: true };
}

function setMeta(html, attribute, name, value) {
  const expression = new RegExp(`(<meta\\s+${attribute}="${name}"\\s+content=")[^"]*(")`, "gu");
  return html.replace(expression, (_match, open, close) => `${open}${value}${close}`);
}

export function applyShareImage(html) {
  const identity = pageIdentity(html);
  if (!identity || !/<meta\s+property="og:image"\s/u.test(html)) return html;
  const choice = shareImageFor(identity);
  const url = `${SITE_ORIGIN}/${choice.image}`;
  let result = setMeta(html, "property", "og:image", url);
  result = setMeta(result, "property", "og:image:type", choice.type);
  result = setMeta(result, "property", "og:image:width", String(choice.width));
  result = setMeta(result, "property", "og:image:height", String(choice.height));
  result = setMeta(result, "name", "twitter:image", url);
  return result;
}
