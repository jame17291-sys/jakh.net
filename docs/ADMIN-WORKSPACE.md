# Admin editorial workspace

The admin workspace supports the correction journey from a visitor report to a bilingual draft and independent review. Account and security controls retain their existing permissions and confirmation rules.

## Daily work

- Overview prioritizes new feedback, drafts, pending reviews and active published overrides. Each editorial count opens its matching list.
- Content opens across all categories. Search matches IDs and English or Arabic question/answer text. Category names can be filtered separately. Results paginate and retain their filters when returning from the editor.
- At narrower widths, selecting a question opens a dedicated editor with Back to results. Wider layouts keep the list beside the editor. Short result lists do not reserve an empty fixed-height panel.
- English, Arabic and Compare control the editing view. Preview has its own language control. English content remains left-to-right inside the Arabic interface.
- Sources use separate title, publisher and HTTPS URL fields. Existing punctuation is preserved. Validation follows the API's eight-source limit.
- The save bar remains reachable while editing. Draft changes survive interface-language and section changes. Actions that would discard changes prompt first. Failed saves retain the user's input; input typed during an in-flight save is not replaced by the older response.

- The headline numbers show the last seven days against the seven days before (new members, first correct solves). "What needs attention" shows four tiles, two per row; each opens its list, and "All caught up" appears only when nothing is waiting.
- On phones the section tabs are one row that scrolls sideways; the chosen tab scrolls into view.
- The question library uses compact rows (ID, question, category, state, version). Questions with open reports carry an amber edge and a count, and the Review state filter has "Has open reports". Counts come from new feedback whose text starts with `[REPORT] category/question-id:` (up to 1,000 newest).

## Suspensions and agent keys

- Suspending a member asks for a length. Administrators choose 1, 3 or 7 days; the owner can also choose 30, 90 or 365 days, or until restored. People shows the end date. Expired suspensions lift on their own (hourly, and at sign-in).
- Administrators can lift only suspensions that end within 7 days. Longer and open-ended suspensions are the owner's to lift.
- Security has an owner-only Agent keys card for AI agents. See [AGENT-KEYS.md](AGENT-KEYS.md).

## Release health and search (Overview)

`GET /api/admin/release-health` (admins) reads public GitHub Actions data for this repository: whether `main` is protected, the last Release on merge run, runs waiting for `production` approval (GitHub fails a wait after 30 days), the commit of the last successful Static site deploy and how many commits `main` is ahead. Docs-only and Markdown-only commits never count as unreleased. Results are cached for five minutes (failures for one minute). Without a token GitHub allows 60 requests an hour from the Cloudflare address, so add an optional token:

- `RELEASE_STATUS_TOKEN`: a fine-grained GitHub token limited to this repository with read-only **Actions** and **Contents** (and **Metadata**) access, no write permissions.

`GET /api/admin/search-performance` (admins) shows clicks, impressions, click-through rate and average position for the last seven days with data (Search Console lags about three days) against the week before, plus the five Arabic pages rewritten on 2026-12-08 against their own 28 days before the change and the 1.2–2.1% baseline. Cached for an hour. It needs:

- `SEARCH_CONSOLE_KEY`: the JSON key of a Google Cloud service account (free). Enable the Search Console API in that project, then add the service account's email as a **Restricted** user of the property in Search Console.
- `SEARCH_CONSOLE_PROPERTY` (optional): `sc-domain:riddlearabia.com` by default; use `https://riddlearabia.com/` for a URL-prefix property.

Add these as GitHub Actions repository secrets. The protected API deploy passes them to the Worker in the same versioned upload as the other optional secrets (`worker/scripts/prepare-duel-push-secrets.mjs`), so they take effect on the next release; never use `wrangler secret put`. Missing values show a "not connected" note instead of an error; a malformed value stops the release before deployment without printing it.

## Sign-up follow-up (Overview)

`GET /api/admin/member-follow-up` (admins) answers "what do new members do after signing up?" for members (role `USER`) who joined in the last 28 days, within their first seven days:

- **Joined** and **Answered a question** (saved a topic card) come from D1 and cover every member.
- **Came back** (a signed-in visit on a later UTC day) and **Opened a game** (any page with a play area: games, puzzles, party games, Akshifha, Shuffle Challenge, TV trivia, kids activities) come from `account-gate.js`, which reports them at most once a day per kind through `POST /api/user/activity`, and only for members who allowed analytics on that device. Compare them with Joined as a lower bound.

The counts live in one Durable Object (`member-activity:v1` in the existing `BattleRoom` class, `worker/src/member-activity-ledger.ts`), so no D1 migration or `migrate-final` run is needed. It keeps a number per sign-up date and milestone, never an account id: to count each member once it holds a salted hash per account and milestone that expires eight days after sign-up. Dates older than 120 days are dropped. Counting starts with the release that adds it, so members who joined earlier never appear in Came back or Opened a game; the card shows the start date.

## Theme

Decision (2026-12-09): the admin workspace keeps its dark navy theme. It is a separate operator tool, the dark surface makes it obvious that you are not on the public site, and its contrast is already covered by the admin accessibility checks. The public site keeps the cream, terracotta and hourglass identity. Revisit only if the owner asks for a branded admin.

## Status and reports

Editorial status describes the working copy. The live-version label separately identifies the original static question or an active published override. A newer draft or pending review may coexist with an older published override, so the Live overrides filter uses publication state rather than editorial status.

Reports retain their original question wording. Open question finds the current item by its category and ID and shows both versions. Wording changes and missing records are explicit. This is relevant to `tv-shows-trivia-139`, whose wording was replaced by the Mind Lab remediation while retaining its ID.

Resolution notes reuse validated audit reasons and show the latest note, author and date. Saving a note without changing status records a `suggestion.note_added` event. Notes follow the existing audit-history lifecycle. No database migration is required. The update route accepts both the 24-character base64url IDs generated for feedback and UUIDs used by existing request flows.

## Validation and local preview

Use only synthetic data for destructive or publication-path UI checks:

```sh
npm run test:admin:fixtures
npm run test:admin:browser
node scripts/admin-workspace-fixture.mjs --port 4178
```

The fixture binds to loopback and never forwards API requests. Open `http://127.0.0.1:4178/admin` for the synthetic owner or append `?role=ADMIN` for the administrator. All fixture mutations are in memory. It is a development server and is excluded from the published static projection.

Regression coverage includes discovery, filters, editor navigation, bilingual previews, source validation, failed and concurrent saves, report context, resolution notes, existing publishing safeguards, narrow layouts, keyboard focus and automated accessibility checks. Worker tests separately exercise persistence, permissions and feedback routing against SQLite.

Production delivery uses the existing protected-main API and static-site workflows. Deploy the API before the static site; the static release's existing API-compatibility gate remains in force. Do not bypass branch checks or release receipts.
