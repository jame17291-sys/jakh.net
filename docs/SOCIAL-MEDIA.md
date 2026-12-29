# Social media operation

Riddle Arabia posts a bilingual question card reel at 17:00 Gulf time on Facebook and Instagram,
on about 10 days a month (see "Posting limit"). The owner does not run this by hand: the content
comes from the repository, the scheduling goes through Metricool, and a weekly task fills the
posting days in the next seven days.

## Posting limit (owner decision, 1 Dec 2026)

- Metricool's free plan publishes at most **20 posts per calendar month**, and a post to two
  networks counts twice. Posts over the limit fail with "You have reached your Metricool account
  limit". Drafts don't count, and the limit resets on the 1st. Source:
  [Metricool help](https://help.metricool.com/main-differences-between-free-and-paid-plans-bl0v9).
- Daily posting on both networks (about 60 a month) hit the limit after 20 Nov 2026: the posts
  for 25, 29 and 30 Nov failed, and Facebook never got them.
- The owner chose to stay on the free plan and post on **at most 10 days a month, the same days
  on Instagram and Facebook, about every 3 days** (20 posts). A paid Metricool plan is an owner
  decision; don't re-propose it unless the owner raises it.
- The plans stay one card per day. Only the posting days use their card; the cards on the other
  days are left unused.

## Accounts and tools (state on 10 Nov 2026)

- Metricool brand **Riddle Arabia** (timezone Asia/Dubai) with the Facebook page *Riddle Arabia*
  and the Instagram professional account *riddle_arabia* connected. Metricool is connected to
  the owner's Claude account as a connector; posts are created with its `createScheduledPost`.
- **X** is not used: Metricool allows X only on a paid plan, and on 10 Nov 2026 the owner
  decided to leave X out (hosting and tools stay zero-cost). Nothing is posted to X; don't
  re-propose it unless the owner raises it.
- Old Instagram reels from May 2026 still mention jakh.net; the owner archives them in the
  Instagram app (the web has no archive option). Nothing new mentions jakh.net.
- Credentials never live in this repository or in chat. Connecting a network is always the
  owner signing in; Claude does not enter passwords.

## Content: plans and cards

- Content is planned and rendered through **9 Feb 2027**: `plan-2026-11.json` (11 Nov – 8 Dec),
  `plan-2026-12.json` (9 – 31 Dec), `plan-2027-01.json` (January), `plan-2027-02.json`
  (1 – 9 Feb). The next plan should start 10 Feb 2027 and be merged before then.
- `docs/social/plan-YYYY-MM.json` is a plan of consecutive days: one card per day, rotating through the
  public collections in `scripts/social-cards.mjs` (`ROTATION`). Cards come only from the SEO
  collection pages, so they already passed `npm run check:featured` (no held category, no card
  shared between collections). Only easy/medium cards up to 170 characters are planned.
- `assets/social/<date>-<id>-q.png` and `-a.png` are the question and answer images
  (1080×1080, Arabic on top, English below, cream/terracotta). They are served from
  `riddlearabia.com/assets/social/...` after the release that includes them.
- Each plan entry carries the exact `captions` for Instagram (link in bio) and Facebook
  (collection links with `?ref=facebook`), so a reviewer can read what will be posted.
- Every day (`reel: true` in the plan) carries a **card reel**: a 15-second
  vertical video (1080×1920) at `assets/social/<date>-<id>.mp4`: the question appears, a
  7-second countdown with soft ticks, the answer flips in with a chime, then the collection's
  end card. Sound is synthesised in ffmpeg (no sampled or licensed audio). Rendered by
  `node scripts/generate-social-reels.mjs --plan docs/social/plan-2026-11.json` (Playwright +
  ffmpeg; `--preview <date>` writes four JPEG frames instead of a video). About 0.6–0.9 MB each.
- Regenerate or extend: `node scripts/generate-social-cards.mjs --plan docs/social/plan-2026-11.json`
  renders missing images; `--new-plan docs/social/plan-2026-12.json --start 2026-12-09 --days 28`
  writes the next plan, excluding every card used by earlier plans, with every day a reel day.
  Then render its reels with `generate-social-reels.mjs --plan <file>`. Needs Playwright (same as the browser suites). `scripts/social-cards.test.mjs` pins
  the plan to its generator. `npm run generate:social` renders both images and reels.

## Scheduling

- Instagram: a Reel from the day's mp4 with the Instagram caption.
- Facebook: a Reel from the same mp4 with the Facebook caption (the answer is in the video).
- Posting time: 17:00 Asia/Dubai on the posting days (at most 10 a month, at least 2 days apart),
  published automatically. A post set to draft is how a day is taken out without deleting it.
- The question/answer images remain available as a fallback if a network rejects a video.
- A weekly scheduled task fills the missing posting days in the next seven days from the current
  plan, keeps each network at 10 posts or fewer in a month, skips a question already queued or
  posted in the last 60 days, and reports what it queued in one line. The plan file is the source of truth; nothing is improvised at post time.
- A new plan is needed before the last one ends: a PR with the plan, its images and its reels,
  merged like any other change (the release publishes the media). The test pins every plan to
  its generator and checks the plans run back to back with no gap and no repeated card.

## Scheduled tasks (Claude, owner's account)

All times Asia/Dubai. Each reports to the owner in one short phone message.

| Task | When | What it does | Changes anything? |
| --- | --- | --- | --- |
| Riddle Arabia social week | Sundays 09:37 | Fills the posting days in the next 7 days with Reels from the plan files, within the 10-days-a-month limit. | Creates Metricool posts only. |
| Riddle Arabia plan renewal | 1st and 15th, 11:36 | When planned content ends within 28 days, writes the next plan, renders its images and reels, runs the checks and opens a PR. Stops (never relaxes rules) if the question pool runs out. | Opens a PR; the owner merges. |
| Riddle Arabia social report | 1st, 09:35 | Last month's Metricool numbers, best and worst topics, missed or failed posts against the 10-day target, queue health. | Read-only. |
| Riddle Arabia Google check | 2nd, 14:36 | Checks every collection page loads, is indexable and in the sitemap; in Search Console reads coverage and performance and requests indexing for collection pages not yet on Google. Needs the owner's computer on with Chrome open. | Only "Request indexing". |

Metricool publishes whatever is queued even when Claude is unavailable; the tasks only keep
the queue and the plans topped up.

## Rules

- Everything posted is a question card from the public site, in the site's Modern Standard
  Arabic and English. No politics, no held categories, no paid promotion, no engagement bait
  beyond "answer in the comments".
- **No religion content at all** (owner decision, 10 Nov 2026): no religious figures, places,
  practices, holidays, symbols or wars, even as history. `RELIGION_TERMS` in
  `scripts/social-cards.mjs` filters the card pool before planning, and
  `scripts/social-cards.test.mjs` fails if any committed plan contains a religious card. This
  applies to social media; the site's own question banks are unchanged.
- Analytics: Metricool's own numbers plus the `?ref=` tags in site logs. No tracking is added to
  the site for this.
