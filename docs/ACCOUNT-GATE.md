# Account gate

Owner decisions:

- 17 November 2026: questions above Piece of Cake need a free account.
- 19 December 2026: play first, sign up later. Every game, Quick Fire, Battle, the Shuffle
  Challenge and Kids Learning & Play are open to guests. This replaces the 17 November wall
  on games and the "one free try a day". The site stays free of charge.

- 28 December 2026: every search collection page (`RIDDLE_ARABIA_SEO_PAGES`) shows all its
  cards to guests. `/hard-riddles` and `/ar/alghaz-saaba/` had promised 50 riddles with answers
  and shown a guest none of them. Topic pages, harder levels in the app and global search keep
  the free-account rule.

## What a guest gets

- Every game: board games, puzzles, word games, party and friendship games, Akshifha,
  TV trivia, the Shuffle Challenge, Quick Fire and Battle.
- Kids Learning & Play, with no account and no prompt to create one (see below).
- Every question on the search collection pages, whatever its level (each is marked
  `openToAll` in `scripts/riddlearabia-seo.mjs`).
- Every Piece of Cake question on topic pages.
- All page text, the Privacy Centre, About and the sign-in / registration form.

## What still needs an account

| Area | How it is gated |
| --- | --- |
| Topic pages (`app.js`) | `getFilteredCards()` returns only `easy` cards while `isGuest()`; a panel under the list says how many are locked; choosing a harder level opens the prompt |
| Global search | guests get Piece of Cake results only (`search-leaderboard.js` filters by `data/card-index.json`) and a note about the rest |

Accounts also keep cloud progress, favourites and server-checked scores for the leaderboard.

## Asking guests to sign up after they play

`account-gate.js` watches game pages (any page with one of the `PLAY_AREAS`). After a guest
has made 8 taps or key presses on the page and at least 45 seconds have passed, it shows one
note: "Enjoying the game? Create a free account to save your progress and favourites on any
device and join the leaderboard." with Create free account, Sign in and Not now. The
Shuffle Challenge also calls `window.raGate.offerSave()` when a guest finishes a round. The
note does not take focus and does not block the game. Once shown, it stays away on that
browser for 3 days (`localStorage['ra-save-nudge']` holds only the day number).

Do not claim in the note that the Shuffle streak moves to the account: streaks are
browser-only today.

## Kids Learning & Play

Kids pages (`body.kids-page`) never ask for an account: no registration panel, no sign-up
note, no header "Sign up free" button, no gate events, and no session request. Optional
analytics never loads on kids pages (`privacy-consent.js`), whatever the visitor chose
elsewhere. The kids toolkit keeps only activity IDs in the browser (`docs/kids-learning.md`).
This is the design meant to fit the UAE Child Digital Safety Law; it is not legal advice.

## How it works

`account-gate.js` is loaded on every page right after `site-navigation.js`. It reads a
yes/no hint (`localStorage['ra-member']`), adds `ra-guest` to `<html>` for guests, hides
`.members-only` cards and inserts the levels panel. Pages that run `app.js` confirm the
session there (`checkCloudSession()` calls `syncMember()`); other game pages ask
`/api/auth/session` at most once a minute. The registration links go to
`/mind-lab?profile=1&signup=1&next=<page>`; after signing in or saving the recovery code the
visitor returns to that page (`postAuthDestination()` accepts same-site public paths only).

Guests also get a "Sign up free" button in every page header except kids pages (inserted by
`account-gate.js` before the Profile link, so no page HTML changes). On phones it takes the
place of the Profile link to keep the header on one row, and below 480px the label shortens
to "Sign up"; the form it opens has a Sign in tab. Members never see it.

The hint holds no account data. An unreachable API never signs a member out of the gate.

## After signing in

- The first page a visitor opens after signing in or up shows one dismissible line: "Welcome!
  Every level is now open to you." (`sessionStorage['ra-welcome']`, cleared when shown).
- On the home page a member sees "Welcome back." with their Shuffle Challenge streak, read
  from this browser's `ra-shuffle-streak-v1`, and a link to `/daily`. The home page still
  makes no account request, so account progress is not shown there.

## Measuring the funnel

For visitors who allowed analytics (and only then, and never on kids pages),
`account-gate.js` sends these Google Analytics events through the consent module's `gtag`.
Each carries three parameters only: `gate` (`save`, `levels` or `header`), `surface`
(`note`, `panel`, `dialog` or `header`) and `language`.

| Event | Meaning |
| --- | --- |
| `gate_view` | a guest was shown the sign-up note or a levels panel or prompt |
| `gate_signup_click` | a guest chose "Create free account" or the header "Sign up free" |
| `gate_signin_click` | a guest chose "Sign in" |
| `sign_up`, `login` | already sent by `app.js` when an account is created or signed in |

Read the funnel as `gate_view` → `gate_signup_click` → `sign_up`. Counts cover consenting
visitors only, so compare ratios, not totals.

## Limits to keep in mind

- It is a browser-side prompt, not a security boundary. `data/*.json` and the HTML still
  contain every question. Owner decision, 18 Nov 2026: no server-side question lock; the
  repository is public, so every question is readable on GitHub anyway.
- Registration collects a username, a password and an optional email; do not add child
  profile fields, and never add an account step to kids pages.
- New game pages should match one of `PLAY_AREAS` in `account-gate.js` so the sign-up note
  can follow play there.
- Search: see "Registration wall" in `docs/SEO-ARCHITECTURE.md`.
