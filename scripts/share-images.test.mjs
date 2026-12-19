import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  DEFAULT_SHARE_IMAGE,
  SHARE_ROOT as root,
  applyShareImage,
  loadShareManifest,
  shareImageFor,
  titleCarriesPublishedTotals,
} from "./share-images.mjs";

const manifest = loadShareManifest();
const pageHead = (canonicalPath, title) => `<head>
<link rel="canonical" href="https://riddlearabia.com${canonicalPath}" />
<meta property="og:title" content="${title}" />
<meta property="og:image" content="https://riddlearabia.com/assets/riddlearabia-og-image.png" />
<meta property="og:image:type" content="image/png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta name="twitter:image" content="https://riddlearabia.com/assets/riddlearabia-og-image.png" />
</head>`;

test("a page uses its own image while the title matches, and the shared image otherwise", () => {
  const [pagePath, entry] = Object.entries(manifest.pages).find(([key]) => key === "/chess");
  const own = applyShareImage(pageHead(pagePath, entry.title.replaceAll("&", "&amp;")));
  assert.match(own, new RegExp(`property="og:image" content="https://riddlearabia.com/${entry.image}"`, "u"));
  assert.match(own, new RegExp(`name="twitter:image" content="https://riddlearabia.com/${entry.image}"`, "u"));
  assert.match(own, /property="og:image:type" content="image\/jpeg"/u);

  const renamed = applyShareImage(pageHead(pagePath, "A title the image was not drawn for"));
  assert.match(renamed, new RegExp(`property="og:image" content="https://riddlearabia.com/${DEFAULT_SHARE_IMAGE.image}"`, "u"));
  assert.match(renamed, /property="og:image:type" content="image\/png"/u);
});

test("kids activities borrow their learning area's image in both languages", () => {
  for (const base of ["/kids-riddles/", "/ar/topics/kids-riddles/"]) {
    const area = manifest.pages[`${base}areas/creativity/`];
    assert.ok(area, `${base} creativity area has an image`);
    const choice = shareImageFor({ path: `${base}activities/kids-3-4-creativity-01/`, title: "Any activity title" });
    assert.equal(choice.image, area.image);
  }
});

test("titles that the static build may rewrite are never drawn into an image", () => {
  assert.equal(titleCarriesPublishedTotals("Trivia across 48 topics"), true);
  assert.equal(titleCarriesPublishedTotals("أسئلة في 48 موضوعاً"), true);
  assert.equal(titleCarriesPublishedTotals("3,512 questions"), true);
  assert.equal(titleCarriesPublishedTotals("30 Flag Questions With Answers"), false);
  assert.equal(titleCarriesPublishedTotals("Ramadan Riddles 2027 With Answers"), false, "a year is not a total");
  assert.equal(titleCarriesPublishedTotals("3428 questions"), true);
  for (const entry of Object.values(manifest.pages)) assert.equal(titleCarriesPublishedTotals(entry.title), false, entry.title);
});

test("every share image is a 1200x630 JPEG whose name carries its own digest", () => {
  const listed = new Set();
  for (const entry of Object.values(manifest.pages)) {
    listed.add(path.basename(entry.image));
    const bytes = fs.readFileSync(path.join(root, entry.image));
    assert.equal(bytes[0], 0xff, entry.image);
    assert.equal(bytes[1], 0xd8, entry.image);
    const digest = createHash("sha256").update(bytes).digest("hex");
    assert.ok(digest.startsWith(entry.image.match(/\.([a-f0-9]{16})\.jpg$/u)[1]), `${entry.image} name matches its bytes`);
    assert.ok(bytes.length < 200_000, `${entry.image} stays small enough for chat apps`);
  }
  for (const name of fs.readdirSync(path.join(root, "assets/share"))) assert.ok(listed.has(name), `assets/share/${name} is listed in the manifest`);
});

test("every tracked page points at the image the manifest gives it", () => {
  const result = spawnSync(process.execPath, [path.join(root, "scripts/generate-share-images.mjs"), "--check"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
