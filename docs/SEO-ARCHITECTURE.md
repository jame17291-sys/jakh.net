# Riddle Arabia public-search architecture

Riddle Arabia uses a deliberately small, editorial search surface. It is not a
catalogue dump and it does not publish pagination pages for every topic.

## Indexable pages

The source of truth is `scripts/riddlearabia-seo.mjs`. It defines twenty-two original
bilingual experiences:

- Riddles
- Arabic riddles
- Logic challenges
- Family riddles
- General knowledge
- Arabia & Middle East history
- Spacetoon nostalgia
- Math riddles (added 2026-11-08)
- Hard riddles (added 2026-11-08)
- Science trivia, Geography quiz, Football quiz, Flags quiz (added 2026-11-09)
- History quiz, Animal quiz, Space quiz, Anime quiz (added 2026-11-09, round three)
- TV quiz, Psychology quiz (added 2026-11-18, round four)
- Ramadan riddles (added 2026-12-19)
- Story riddles (added 2026-12-21)
- Brain games

Each experience has its own bilingual copy, purpose, canonical pair, reciprocal
`hreflang`, social metadata, and schema. Quiz experiences publish a small,
curated set of real question cards. The two riddle pairs feature published riddles
ordered from easy to hard: `/riddles` with `/ar/alghaz/` has 50 and
`/arabic-riddles` with `/ar/alghaz-arabiya/` has 30. Hard riddles features 50 and
Math riddles 60 (both grew on 2026-11-27, see below). Logic puzzles, general
knowledge, Arabia history, Science, Geography, Football, Flags, History,
Animals, Space, Anime, TV shows and Psychology feature 30, kids riddles 40, story riddles 40, and the Spacetoon quiz eight. Math riddles draws on the Math topic; Hard riddles draws on
the Classic Riddles and Logic Puzzles cards that the two riddle pairs and the
logic collection do not already feature. Each collection's "Keep exploring"
section links the next three collections in list order, so every collection is
linked from three others.
`docs/content-review/featured-policy.json` fixes each count, and
`npm run check:featured` rejects held cards and any card featured on two
collections, so indexable pages never repeat each other. The brain-games experience publishes a
current game list rather than copying quiz content.

`/collections` and `/about` are hand-designed bilingual hubs. The homepage,
Mind Lab, Play, Daily, Privacy, Akshifha, and the ten classic game routes remain
indexable. Thirteen new bilingual puzzle destinations add twelve playable
engines and one Bonus collection. With the bilingual Kids Learning & Play
pages the sitemap lists 244 canonical URLs (116 core pages plus 128 kids
pages); `sitemap.xml` contains only indexable canonicals. Until 28 Dec 2026 it
also listed the 480 single kids activities in both languages (960 URLs). Those
pages stay open and linked but are `noindex,follow` and out of the sitemap
(`kidsSearchRoutePairs()`): they were 80% of the sitemap, short and close to one
another in form, and brought 10 of 690 Google clicks in three months. Put them
back by reverting that change, not by hand editing pages. Pages added after a
release carry a `sitemapGeneration` tag listed in `COLLECTION_GENERATIONS` in
`scripts/monitor-production.mjs` (`collections-2026-11`, `collections-2026-11b`,
`collections-2026-11c`, `collections-2026-11d`, `collections-2026-12`, `collections-2026-12b`).
Each generation's inventory (with the kids activities it listed then) is an
accepted exact-version release baseline, so a release that adds the next
generation proves the previous one while the candidate must publish the current
inventory. To add pages: tag them with a new generation and
append it to `COLLECTION_GENERATIONS`. Search-engine
submission is described in `docs/SEARCH-DISCOVERY.md`.

The new destinations use `puzzle-routes.js` for route identity and
`puzzle-pages.js` for localized rules and factual metadata. The public SEO
entrypoint also runs `scripts/generate-puzzle-pages.mjs`. Each page includes a
working game frame, unique initial HTML metadata, rules, limitations, related
games, and reciprocal language links. Bonus is a collection, not a thirteenth
engine. `/play` and `/brain-games` describe the same 13 puzzle entries and three
featured/classic games; legacy games retain their existing URLs.

Game invitations, dated puzzles and variants are not separate search landing
pages. Legacy `/play?game=...` links redirect to the corresponding clean route,
while preserving state options and existing save identities. Stateful responses
carry `X-Robots-Tag: noindex, follow`; their requests remain crawlable so Google
can read that instruction. The service worker does not cache those responses
under a clean-page key. Language switching preserves date and edition.

Sitemap modification dates record meaningful page changes, using the site's
Dubai calendar date. Regeneration alone must not refresh those dates. The dates
are set by hand: hub pages (home, Riddles & Quizzes, Collections, Play, Daily,
About, Privacy) in `renderSitemap()` in `scripts/generate-riddlearabia-seo.mjs`,
collections and party games as `lastModified` in `scripts/riddlearabia-seo.mjs`.
Bump them in the same change that alters a page's text, links, counts or
structured data. A change that only adds a script tag or social meta tag does
not count. On 2026-12-03, 52 sitemap dates were corrected. Search Console showed
the November collections as found but never crawled, while the sitemap still
dated the Collections hub to 2026-09-29, before any of them existed. Google
ownership verification files are protocol assets; only an exact Google filename
and matching one-line payload are exempt from editorial HTML checks. They are
served at the exact `.html` URL, carry noindex, and stay out of the sitemap.

## Fuller riddle pages (2026-11-27)

Search Console for the 28 days to 25 Nov 2026 showed 140 clicks and 6,850
impressions, with the main Arabic riddle searches («الغاز مع الحل»، «ألغاز مع
الحل»، «الغاز») at positions 10 to 13 and «الغاز صعبة» around 7. With the owner's
approval three collections grew on 2026-11-27:

- Riddles (`/riddles`, `/ar/alghaz/`): 30 to 50 riddles, ordered easy to hard.
- Hard riddles (`/hard-riddles`, `/ar/alghaz-saaba/`): 30 to 50.
- Math riddles (`/math-riddles`, `/ar/alghaz-riyadiyat/`): 30 to 60, all from
  existing puzzle-style Math cards; textbook items were left out.

The Classic Riddles topic had one unfeatured card left, so 38 new riddles were
written (Classic Riddles grows from 70 to 108). They are recorded in
`docs/content-review/content-additions-2026-11-27.json`, stay pending review,
and were checked by AI only, not by a human or native-speaker editor. Titles
and descriptions changed only in their counts. To judge the change, compare
Search Console positions and clicks for those queries and pages about four weeks
after Google has re-crawled the pages, against the figures above.

## Ramadan riddles (2026-12-19)

A seasonal pair, Ramadan riddles with answers (`/ramadan-riddles`,
`/ar/fawazir-ramadan/`), holds 30 new Classic Riddles cards in the subtopic
Ramadan & Eid (classic-riddles-142 to -171; Classic Riddles grows from 108 to
138), one for each night, easy to hard. The Arabic title leads with «فوازير رمضان
2027 مع الحل». Ramadan 2027 is expected to start around 8 February 2027, so the
pages should be released and submitted in Search Console by about 10 January.
The page is marked `openToAll`, so every riddle on it is open to guests whatever
its level, and it declares `isAccessibleForFree: true`. The cards are recorded in
`docs/content-review/content-additions-2026-12-19.json`, stay pending review and
were written and checked by AI only. Eleven questions were reworded on 29 December
2026 (`docs/content-review/content-corrections-2026-12-29.json`), again by AI only; no
human or native-speaker editor has read them yet. A year in a page title (2020 to 2039) is
not a published total, so such a page keeps its own link preview image.

## Riddle hubs (2026-12-21)

The research plan of 19 Dec 2026 asked for Arabic riddle hub pages, one per search family, each
with 30 to 100 riddles, answers in the HTML, a visible update date and heavy links between hubs.
Seven riddle hubs already existed (riddles, Arabic, logic, kids, maths, hard, Ramadan), so this
change built on them instead of adding near-duplicates:

- Story riddles (`/story-riddles`, `/ar/alghaz-qissiya/`): a new hub with 40 of the 48 Story
  Mysteries cards, which no collection featured before. No new cards were written.
- Kids riddles (`/family-riddles`, `/ar/alghaz-atfal/`): 24 to all 40 Kids Riddles cards, and
  marked `openToAll`, because kids pages never ask for an account. Titles changed only in counts.
- Every riddle collection (the eight in `RIDDLE_COLLECTION_KEYS`) now shows "آخر تحديث / Updated"
  with its `lastModified` date, carries the same date as `dateModified` in its structured data, and
  ends with a "More riddles with answers" block that links every other riddle collection. Bump
  `lastModified` whenever such a page's text, links or counts change, since the date is visible.

Families such as funny or religious riddles would need new cards, because the Classic Riddles
topic has no unfeatured cards left; they are not part of this change. Compare Search Console
indexing and positions for these pages about four weeks after Google re-crawls them.

## Registration wall (since 17 Nov 2026; games opened 19 Dec 2026, collections 28 Dec 2026)

Every collection page is marked `openToAll`, so it shows all its cards to guests and declares
`isAccessibleForFree: true`. On topic pages guests see Piece of Cake cards; harder cards need a
free account (`docs/ACCOUNT-GATE.md`).

If a collection is ever gated again (by removing `openToAll`), harder cards keep their text in
the HTML with class `members-only`, and the page carries a `WebPage` node
with `isAccessibleForFree: false` and a `hasPart` `WebPageElement` whose
`cssSelector` is `.members-only`. That is the markup Google documents for content
behind a registration wall, so serving the text to crawlers is not cloaking.
Since 19 Dec 2026 every game and the kids area are open to guests: kids pages and
the party and friendship `VideoGame` nodes declare `isAccessibleForFree: true`.
Never hide gated text from the HTML while showing it to crawlers by another route,
and never drop the markup while the gate is on.

Kids pages also carry a page-specific meta description (`seoDescription` in
`scripts/generate-kids-pages.mjs`): activity, pack, plan, guide, age and area
pages no longer share or truncate their search snippet.

## Sharing and language entry

Every collection page offers a WhatsApp link for the whole collection and
for each card. Card links send the question and a link back to the card
(`#card-id`), never the answer. They are plain `wa.me` links with no script.

The English home page sends a visitor to `/ar/` only when the browser's
first language is Arabic, the visit did not come from inside the site, and
no language was chosen (`jakh-home-language`, set by the language links, or
the saved site language). Crawlers use an English locale and are never
redirected, so `/` and `/ar/` stay separately indexable with reciprocal
`hreflang`; `x-default` remains `/`.

### Link preview images

Each page has its own 1200×630 preview image in `assets/share/`, drawn
from the page's own title, its section (Games, Riddles & Quizzes, Kids)
and the first illustration on the page. Arabic pages are drawn right to
left. The file name carries the image's digest, so the build caches it as
immutable. `scripts/share-images.json` records, for each page path, its
image and the `og:title` it was drawn for.

Every page generator runs its output through `applyShareImage`
(`scripts/share-images.mjs`), which writes `og:image`, its type and size,
and `twitter:image`. A page uses its own image only while its `og:title`
still matches the one in the manifest; otherwise it falls back to the
shared `assets/riddlearabia-og-image.png`, so a renamed page never shows
an out-of-date title. Kids activity pages use their learning area's
image. Quarantined topics, and titles carrying topic or question totals
that the build rewrites, keep the shared image.

To draw new or changed pages, run (fonts are not committed; Noto Sans
Arabic ExtraBold/Bold and Lora Bold/SemiBold from Google Fonts, and
Python Pillow built with raqm for Arabic shaping):

```
node scripts/generate-share-images.mjs --fonts /path/to/fonts
```

`node scripts/generate-share-images.mjs --check` and
`scripts/share-images.test.mjs` confirm every page points at the right
image. `validate-seo` checks each page's `og:image` type and size against
the real file.

## Functional topic routes

The existing topic URLs remain available as app-powered, bilingual category
shells. They load the full current question bank in the browser, but carry
`noindex,follow` so thin programmatic topic pages do not compete with the
editorial experiences. No `/page/N/` pages are generated or published.

## Migration and release safety

The old English collection folders and former Arabic collection folders are
deleted from the static source. One-hop redirects live at the edge for their
replacement routes, preserving query strings.

On 25 October 2026 seven games were renamed so that no public name copies
another company's trademark or a New York Times product name. Only the public
name and address changed; game IDs, storage keys, translation registrations and
module names are unchanged, so saved progress still loads.

| Old address | New name (English · Arabic) | New address |
| --- | --- | --- |
| `/catan`, `/ar/games/catan/` | Island Traders · جزيرة التجّار | `/island-traders`, `/ar/games/island-traders/` |
| `/codenames`, `/ar/games/codenames/` | Spy Words · كلمات السر | `/spy-words`, `/ar/games/spy-words/` |
| `/hanabi`, `/ar/games/hanabi/` | Fireworks · ألعاب نارية | `/fireworks`, `/ar/games/fireworks/` |
| `/set`, `/ar/games/set/` | Triple Match · ثلاثيات | `/triple-match`, `/ar/games/triple-match/` |
| `/mastermind`, `/ar/games/mastermind/` | Code Breaker · كاسر الشيفرة | `/code-breaker`, `/ar/games/code-breaker/` |
| `/diplomacy`, `/ar/games/diplomacy/` | Alliances · تحالفات | `/alliances`, `/ar/games/alliances/` |
| `/connections`, `/ar/games/connections/` | Four Groups · أربع مجموعات | `/four-groups`, `/ar/games/four-groups/` |

The three crossword sizes kept their generic addresses and became Quick,
Medium and Big Crossword (الكلمات المتقاطعة السريعة / المتوسطة / الكبيرة), and
the Bonus nine-word variant became Three Groups (ثلاث مجموعات).
`site-worker/src/seo-route-migrations.js` holds the old-to-new map. The edge
answers every old address, including its `.html`, trailing-slash and
`/index.html` forms, with one `301` to the new page and keeps the query string.
The Worker refuses to start if an old address is still deployed or a new one
is missing, and `scripts/renamed-games-contract.test.mjs` fails if a former
name returns to a shipped page.

Run these before a release:

```sh
node scripts/generate-seo-pages.mjs --check
node scripts/generate-arabic-routes.mjs --check
node scripts/validate-seo.mjs
node scripts/validate-bilingual.mjs
node --test scripts/puzzle-seo.test.mjs
```

The static build also rejects retired public SEO artifacts and legacy public
branding. Public SEO pages use the current brand asset at
`/assets/riddlearabia-logo.webp`.
