import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

import { browserAnnotationsEnabled, describeBrowserError, formatBrowserFailureAnnotation } from "./browser-annotations.mjs";
import { trackPageErrors as trackEnginePageErrors } from "./browser-page-errors.mjs";
import { startBrowserSite } from "./local-browser-site.mjs";
import { CASES as AKSHIFHA_CASES } from "../akshifha-cases.js";
import { AKSHIFHA_UI } from "../akshifha-copy.js";
import { dayKey } from "../puzzle-catalog.js";
import { puzzlePath } from "../puzzle-routes.js";
import { dailyIndex } from "../puzzle-daily.js";
import { LETTER_SQUARES } from "../puzzle-word-data.js";
import { runPasswordChangeRegressions } from "./password-change-browser-cases.mjs";
import { runProfileFeedbackRegressions } from "./profile-feedback-browser-cases.mjs";
import { runSpeechRegressions } from "./speech-browser-cases.mjs";
import { runPartyGameRegressions } from "./party-games-browser-cases.mjs";

const BROWSER_ENGINES = Object.freeze({ chromium, firefox, webkit });
const BROWSER_ENGINE = String(process.env.JAKH_BROWSER_ENGINE || "chromium").toLowerCase();
if (!BROWSER_ENGINES[BROWSER_ENGINE]) {
  throw new Error(`Unsupported JAKH_BROWSER_ENGINE "${BROWSER_ENGINE}"; expected chromium, firefox, or webkit.`);
}
// WebKit can keep DOMContentLoaded pending while deferred application work is
// settling even though the document is already committed and queryable. The
// suites' explicit locator/readiness checks are the authoritative gates.
const NAVIGATION_READY_EVENT = BROWSER_ENGINE === "webkit" ? "commit" : "domcontentloaded";
// The Playwright WebKit build on macOS accepts the loopback response through
// localhost/IPv6 but leaves 127.0.0.1 navigation pending indefinitely.
const LOOPBACK_HOST = BROWSER_ENGINE === "webkit" ? "localhost" : "127.0.0.1";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SITE_ROOT = resolve(process.env.JAKH_SITE_ROOT || REPOSITORY_ROOT);
const SITE_MANIFEST_PATH = process.env.JAKH_SITE_MANIFEST
  ? resolve(process.env.JAKH_SITE_MANIFEST)
  : null;
const GAME_SMOKE_FIXTURES = Object.freeze([
  { name: "Akshifha", route: "/akshifha?case=the-first-van&mode=practice", root: "#ak-case", action: "#ak-hint" },
  { name: "Chess", route: "/chess", root: "#chessBoard", action: "#btn2Players" },
  { name: "Code Breaker", route: "/code-breaker", root: "#mmBoard", action: "#hintBtn" },
  { name: "Go", route: "/go", root: "#goBoard", action: "#goPassBtn" },
  { name: "Reversi", route: "/reversi", root: "#rvBoard", action: "#rvMode2P" },
  { name: "Spy Words", route: "/spy-words", root: "#cnGrid", action: "#cnPassBtn" },
  { name: "Island Traders", route: "/island-traders", root: "#catan-board", action: "#btn-restart" },
  { name: "Backgammon", route: "/backgammon", root: "#bgBoard", action: '#bgOuter button:has-text("New Game")' },
  { name: "Triple Match", route: "/triple-match", root: "#setGrid", action: "#setBtnHint" },
  { name: "Fireworks", route: "/fireworks", root: "#hbHumanCards", action: "#hbClueSuitBtn" },
  { name: "Alliances", route: "/alliances", root: "#dip-map", action: "#btn-resolve" },
]);

// Games and levels above Piece of Cake need an account (docs/ACCOUNT-GATE.md).
// Unless a case asks for a guest, the browser is a returning member: the
// membership hint is set and the session answers as signed in.
async function mockApi(context, { battle = null, profile = null, member = true } = {}) {
  if (member) await context.addInitScript(() => localStorage.setItem('ra-member', '1'));
  await context.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const origin = request.headers().origin || "https://riddlearabia.com";
    const headers = {
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Headers": "Accept, Content-Type",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS, POST, PATCH, DELETE",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Private-Network": "true",
      Vary: "Origin",
    };
    if (request.method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers,
      });
      return;
    }
    if (path === "/api/health") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers,
        body: JSON.stringify({
          ok: true,
          schema: "11",
          targetSchema: "11",
          features: { registration: true, accountRecovery: true, accountDeletion: true, contentStudio: true, adminMfa: true, agentKeys: true, timedSuspensions: true },
        }),
      });
      return;
    }
    if (path === "/api/auth/session") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers,
        body: JSON.stringify({ authenticated: Boolean(profile) || member }),
      });
      return;
    }
    if (path === "/api/content/questions") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers,
        body: JSON.stringify({ overrides: [] }),
      });
      return;
    }
    if (profile && ['/api/user/profile', '/api/user/privacy', '/api/user/streak'].includes(path)) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers,
        body: JSON.stringify(path === '/api/user/profile' ? profile
          : path === '/api/user/privacy' ? { privacy: { usageAnalyticsEnabled: false } }
          : { streak: 0, freezeCount: 0 }),
      });
      return;
    }
    if (battle && path === "/api/battle/create" && request.method() === "POST") {
      try {
        battle.creates.push(JSON.parse(request.postData() || "{}"));
      } catch {
        battle.creates.push({});
      }
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        headers,
        body: JSON.stringify({ code: battle.code, hostId: battle.hostId }),
      });
      return;
    }
    await route.fulfill({
      status: 404,
      contentType: "application/json",
      headers,
      body: JSON.stringify({ error: "Not found", code: "NOT_FOUND" }),
    });
  });
}

// Page errors are collected by scripts/browser-page-errors.mjs, which sets
// aside one WebKit log line that only means "the test left this page".
const trackPageErrors = (page) => trackEnginePageErrors(page, { engine: BROWSER_ENGINE });

// The account gate hides play areas with a <style> it adds when it runs. WebKit
// does not apply a newly added <style> until stylesheets that are still loading
// have arrived (a puzzle page fetches its own CSS at the same moment), so the
// registration panel can be on the page a few frames before the play area
// disappears. Only the page's loading line shows in that gap: a puzzle is
// mounted after its stylesheet. Allow the gate that short settling time, then
// require the area to be hidden.
async function assertHiddenFromGuest(page, selector, message) {
  const target = page.locator(selector).first();
  await target.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
  assert.equal(await target.isVisible(), false, message);
}

async function createContext(browser, options = {}, mockOptions = {}) {
  const compatibleOptions = { ...options };
  if (BROWSER_ENGINE === "firefox") delete compatibleOptions.isMobile;
  const context = await browser.newContext(compatibleOptions);
  context.setDefaultNavigationTimeout(60_000);
  context.setDefaultTimeout(60_000);
  await mockApi(context, mockOptions);
  return context;
}

async function installBattleSocketMock(context, { code, hostId }) {
  await context.addInitScript(({ roomCode, roomHostId }) => {
    const storageKey = `__riddlearabia_battle_browser_${roomCode}`;
    const question = {
      index: 0,
      total: 5,
      text: { en: "Which planet is known as the Red Planet?", ar: "أي كوكب يُعرف بالكوكب الأحمر؟" },
      options: {
        en: ["Mars", "Venus", "Jupiter", "Mercury"],
        ar: ["المريخ", "الزهرة", "المشتري", "عطارد"],
      },
    };

    const initialRoom = () => ({
      code: roomCode,
      category: "science",
      difficulty: "all",
      phase: "lobby",
      currentQ: 0,
      totalQ: question.total,
      players: [],
      answers: {},
      event: "room-update",
    });
    const readRoom = () => {
      try {
        const parsed = JSON.parse(localStorage.getItem(storageKey) || "");
        if (parsed?.code === roomCode && Array.isArray(parsed.players)) return parsed;
      } catch {
        // A malformed test value behaves like an empty room.
      }
      return initialRoom();
    };
    const writeRoom = (room, event) => {
      const next = { ...room, event };
      localStorage.setItem(storageKey, JSON.stringify(next));
      return next;
    };
    const snapshot = (room) => {
      const players = room.players.map(({ id, name, score, streak }) => ({ id, name, score, streak }));
      return {
        code: room.code,
        category: room.category,
        difficulty: room.difficulty,
        phase: room.phase,
        currentQ: room.currentQ,
        totalQ: room.totalQ,
        hostId: room.players.find((player) => player.isHost)?.id || null,
        players,
        answeredCount: Object.keys(room.answers || {}).length,
        totalPlayers: players.length,
      };
    };
    const messageFor = (room) => {
      if (room.event === "question") {
        return { type: "question", roomState: snapshot(room), question, timeMs: 15_000 };
      }
      return { type: "room-update", roomState: snapshot(room) };
    };

    class BattleSocket {
      constructor(url) {
        this.url = String(url);
        this.readyState = BattleSocket.CONNECTING;
        this.onopen = null;
        this.onmessage = null;
        this.onerror = null;
        this.onclose = null;
        this.playerId = null;
        this.listeners = new Map();
        this.onStorage = (event) => {
          if (event.key !== storageKey || !event.newValue || this.readyState !== BattleSocket.OPEN) return;
          try {
            this.emit(messageFor(JSON.parse(event.newValue)));
          } catch {
            // Test transport ignores malformed broadcasts just like a failed socket frame.
          }
        };
        window.addEventListener("storage", this.onStorage);
        window.__battleSocketUrls = [...(window.__battleSocketUrls || []), this.url];
        queueMicrotask(() => {
          if (this.readyState !== BattleSocket.CONNECTING) return;
          this.readyState = BattleSocket.OPEN;
          this.dispatch("open", { target: this });
        });
      }

      addEventListener(type, listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(listener);
      }

      removeEventListener(type, listener) {
        this.listeners.get(type)?.delete(listener);
      }

      dispatch(type, event) {
        const handler = this[`on${type}`];
        if (typeof handler === "function") handler.call(this, event);
        for (const listener of this.listeners.get(type) || []) listener.call(this, event);
      }

      emit(payload, delayMs = 0) {
        const dispatch = () => {
          if (this.readyState === BattleSocket.OPEN) {
            this.dispatch("message", { data: JSON.stringify(payload), target: this });
          }
        };
        if (delayMs > 0) setTimeout(dispatch, delayMs);
        else queueMicrotask(dispatch);
      }

      send(raw) {
        if (this.readyState !== BattleSocket.OPEN) throw new Error("Battle socket is not open");
        let payload;
        try {
          payload = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (payload?.type === "join-room") {
          const room = readRoom();
          const isHost = payload.hostId === roomHostId && !room.players.some((player) => player.isHost);
          const playerId = isHost ? "host-player" : "guest-player";
          if (!room.players.some((player) => player.id === playerId)) {
            room.players.push({
              id: playerId,
              name: String(payload.name || "Player"),
              score: 0,
              streak: 0,
              isHost,
            });
          }
          this.playerId = playerId;
          const saved = writeRoom(room, "room-update");
          // Hold the guest acknowledgement until the assertion has observed
          // the pending UI. A fixed 50ms mock response can win the browser
          // automation round trip and hide this state on a fast machine.
          const acknowledge = () => this.emit({ type: "joined", playerId, isHost });
          if (isHost) acknowledge();
          else window.__releaseBattleJoinAck = () => {
            delete window.__releaseBattleJoinAck;
            acknowledge();
          };
          this.emit(messageFor(saved));
          return;
        }
        if (payload?.type === "start-game") {
          const room = readRoom();
          const player = room.players.find((candidate) => candidate.id === this.playerId);
          if (!player?.isHost || room.phase !== "lobby") return;
          if (room.players.length < 2) {
            this.emit({
              type: "error",
              code: "NEED_ANOTHER_PLAYER",
              message: "Invite another player to start",
            });
            return;
          }
          room.phase = "question";
          room.currentQ = 0;
          room.answers = {};
          this.emit(messageFor(writeRoom(room, "question")));
        }
      }

      close() {
        if (this.readyState === BattleSocket.CLOSED) return;
        this.readyState = BattleSocket.CLOSED;
        window.removeEventListener("storage", this.onStorage);
        queueMicrotask(() => this.dispatch("close", { target: this }));
      }
    }

    Object.assign(BattleSocket, {
      CONNECTING: 0,
      OPEN: 1,
      CLOSING: 2,
      CLOSED: 3,
    });
    Object.defineProperty(window, "WebSocket", {
      configurable: true,
      writable: true,
      value: BattleSocket,
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__battleCopiedText = String(text);
        },
      },
    });
  }, { roomCode: code, roomHostId: hostId });
}

async function setCurrentDeniedConsent(context) {
  await context.addInitScript(() => {
    localStorage.setItem("jakh-consent-v1", JSON.stringify({
      version: 2,
      noticeVersion: "2026-08-01",
      analytics: false,
      updatedAt: new Date(0).toISOString(),
      source: "browser-regression",
    }));
  });
}

function assertInsideViewport(rect, viewport, label) {
  assert(rect, `${label} is missing`);
  const detail = `${JSON.stringify(rect)} in ${JSON.stringify(viewport)}`;
  assert(rect.x >= -0.5, `${label} extends beyond the left edge: ${detail}`);
  assert(rect.x + rect.width <= viewport.width + 0.5, `${label} extends beyond the right edge: ${detail}`);
  assert(rect.y >= -0.5, `${label} extends above the viewport: ${detail}`);
  assert(rect.y + rect.height <= viewport.height + 0.5, `${label} extends below the viewport: ${detail}`);
}

let completedSuites = 0;
let failedSuite = null;
async function runTest(name, callback) {
  const started = performance.now();
  try {
    await callback();
  } catch (error) {
    // Name the failing suite in the log and in the failure record; the run
    // still stops at the first failure.
    failedSuite = name;
    console.error(`FAIL ${name} (${Math.round(performance.now() - started)}ms)`);
    throw error;
  }
  completedSuites++;
  console.log(`PASS ${name} (${Math.round(performance.now() - started)}ms)`);
}

// The matrix runner passes JAKH_BROWSER_FAILURE_REPORT and decides whether a
// failed attempt is retried or annotated. A direct run annotates by itself.
async function recordFailure(error) {
  const suite = failedSuite || (completedSuites === 0 ? "setup" : "teardown");
  const failure = describeBrowserError(error, { repositoryRoot: REPOSITORY_ROOT });
  const reportPath = process.env.JAKH_BROWSER_FAILURE_REPORT;
  if (reportPath) {
    await writeFile(reportPath, `${JSON.stringify({ engine: BROWSER_ENGINE, suite, completedSuites, failure }, null, 2)}\n`);
  } else if (browserAnnotationsEnabled()) {
    console.log(formatBrowserFailureAnnotation({ prefix: "Browser regression", engine: BROWSER_ENGINE, suite, failure }));
  }
}

async function main() {
  const server = await startBrowserSite({
    siteRoot: SITE_ROOT,
    manifestPath: SITE_MANIFEST_PATH,
    loopbackHost: LOOPBACK_HOST,
  });
  const { artifactManifest, baseUrl } = server;
  const searchAssetPaths = [
    artifactManifest?.fingerprints?.["/search-leaderboard.js"] || "/search-leaderboard.js",
    artifactManifest?.fingerprints?.["/search-leaderboard.css"] || "/search-leaderboard.css",
  ];
  const configuredExecutable = process.env.JAKH_BROWSER_EXECUTABLE;
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const executablePath = BROWSER_ENGINE === "chromium"
    ? configuredExecutable || (existsSync(macChrome) ? macChrome : undefined)
    : undefined;
  let browser;
  try {
    browser = await BROWSER_ENGINES[BROWSER_ENGINE].launch({ headless: true, executablePath });
  } catch (error) {
    // The listening site server would otherwise keep a failed run alive
    // until the job timeout instead of reporting the launch failure.
    await server.close();
    throw error;
  }

  try {
    await runTest("topic and game directories retain exclusive artwork after interactive rendering", async () => {
      const context = await createContext(browser, { viewport: { width: 430, height: 932 }, serviceWorkers: "block" });
      const page = await context.newPage(), assertNoPageErrors = trackPageErrors(page);
      const decodeImages = async (selector) => page.locator(selector).evaluateAll(async (images) => {
        await Promise.all(images.map(async image => { image.loading = 'eager'; await image.decode(); }));
        return images.map(image => ({ id: image.dataset.illustration, width: image.naturalWidth, alt: image.alt }));
      });
      try {
        await mockApi(context);
        await setCurrentDeniedConsent(context);
        for (const language of ['en', 'ar']) {
          const prefix = language === 'ar' ? '/ar' : '';
          await page.goto(`${baseUrl}${prefix}/mind-lab${prefix ? '/' : ''}`, { waitUntil: NAVIGATION_READY_EVENT });
          await page.waitForLoadState('networkidle');
          await page.waitForFunction(() => document.querySelector('#directoryResultsLabel')?.textContent.includes('48'));
          const topics = await decodeImages('#categoryDirectoryGrid .ra-art-directory');
          assert.equal(topics.length, 48, `${language}: every listed topic retains its picture`);
          assert.equal(new Set(topics.map(image => image.id)).size, 48);
          assert.ok(topics.every(image => image.width > 0 && image.alt === ''));
          await page.locator('#categorySearchInput').fill('football');
          await page.waitForFunction(() => document.querySelectorAll('#categoryDirectoryGrid .category-card').length === 1);
          assert.equal(await page.locator('#categoryDirectoryGrid .ra-art-directory').getAttribute('data-illustration'), 'topic-football');
          await page.goto(`${baseUrl}${prefix}/play${prefix ? '/' : ''}`, { waitUntil: NAVIGATION_READY_EVENT });
          await page.waitForLoadState('networkidle');
          await page.locator('#puzzle-cards .ra-art-game').first().waitFor();
          const games = await decodeImages('#puzzle-cards .ra-art-game');
          assert.equal(games.length, 13);
          assert.equal(new Set(games.map(image => image.id)).size, 13);
          assert.ok(games.every(image => image.width > 0 && image.alt === ''));
          await page.locator('[data-puzzle-filter="friends"]').click();
          assert.equal(await page.locator('#puzzle-cards .ra-art-game').count(), 1);
          assert.equal(await page.locator('#puzzle-cards .ra-art-game').getAttribute('data-illustration'), 'game-duel');
          await page.locator('[data-puzzle-filter="all"]').click();
          await page.locator(`#puzzle-cards a[href="${puzzlePath('bonus', language)}"]`).click();
          await page.locator('#puzzle-mount .ra-art-game').first().waitFor();
          const bonus = await decodeImages('#puzzle-mount .ra-art-game');
          assert.equal(bonus.length, 3);
          assert.equal(new Set([...topics, ...games, ...bonus].map(image => image.id)).size, 64);
          assert.ok(bonus.every(image => image.width > 0 && image.alt === ''));
          await page.locator('#puzzle-mount .puzzle-card').nth(1).click();
          await page.locator('[data-puzzle-editorial] [data-illustration="game-word-clue"]').waitFor();
          const variant = await decodeImages('[data-puzzle-editorial] .ra-art-topic');
          assert.equal(variant[0].id, 'game-word-clue', 'a bonus game keeps its exclusive picture on its own page');
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${language}: illustrated cards fit a phone`);
        }
        assertNoPageErrors();
      } finally { await context.close(); }
    });
    await runTest("bilingual puzzles load on phones, retain daily results and share the exact Sudoku level", async () => {
      const context = await createContext(browser, { viewport: { width: 430, height: 932 }, serviceWorkers: "block" });
      const page = await context.newPage(), assertNoPageErrors = trackPageErrors(page);
      // Crossword HTML reserves its board before the lazy engine runs. That
      // visible shell is not a mounted game; aria-busy also covers engines
      // whose placeholders are removed before their mount work finishes.
      const puzzleHasLoaded = () => {
        const mount = document.querySelector('#puzzle-mount');
        return Boolean(mount?.children.length > 0 && mount.getAttribute('aria-busy') !== 'true'
          && !mount.querySelector('.puzzle-loading, .pc-loading-shell'));
      };
      const ready = async () => {
        await page.locator('#puzzle-title').waitFor({ state: 'visible' });
        await page.waitForFunction(puzzleHasLoaded);
        assert.doesNotMatch(await page.locator('#puzzle-mount').innerText(), /could not load|تعذّر تحميل/u);
      };
      try {
        await mockApi(context);
        await setCurrentDeniedConsent(context);
        // Hold the actual lazy engine request, so every browser must observe
        // the reserved shell without accidentally accepting it as ready.
        const crosswordEngine = /\/puzzle-crossword(?:\.[a-f0-9]{16})?\.js(?:\?|$)/u;
        for (const language of ['en', 'ar']) {
          let releaseEngine;
          const heldEngine = new Promise(resolve => { releaseEngine = resolve; });
          const holdEngine = async route => { await heldEngine; await route.continue(); };
          await context.route(crosswordEngine, holdEngine);
          try {
            const requested = page.waitForRequest(crosswordEngine);
            await page.goto(`${baseUrl}${puzzlePath('mini', language)}`, { waitUntil: 'commit' });
            await requested;
            await page.locator('#puzzle-mount[aria-busy="true"] .pc-loading-shell').waitFor({ state: 'visible' });
            assert.equal(await page.evaluate(puzzleHasLoaded), false, `${language}: a delayed crossword shell is not a mounted game`);
            assert.equal(await page.locator('#puzzle-mount .pc-board-placeholder').count(), 1);
            assert.equal(await page.locator('#puzzle-share').isVisible(), false, `${language}: sharing stays hidden until the crossword mounts`);
            releaseEngine();
            await ready();
            assert.equal(await page.locator('#puzzle-mount').getAttribute('aria-busy'), 'false');
            assert.equal(await page.locator('#puzzle-mount .pc-loading-shell').count(), 0);
            assert.ok(await page.locator('#puzzle-mount .pc-cell input').count() > 0, `${language}: the engine mounts playable cells`);
            assert.equal(await page.locator('#puzzle-share').isVisible(), true, `${language}: mounted crossword exposes sharing`);
          } finally {
            releaseEngine();
            await context.unroute(crosswordEngine, holdEngine);
          }
        }
        for (const language of ['en', 'ar']) for (const game of ['word', 'hive', 'links', 'trails', 'letter-square', 'sudoku', 'domino', 'mosaic', 'mini', 'midi', 'crossword', 'duel', 'bonus']) {
          await page.goto(`${baseUrl}${puzzlePath(game,language)}`, { waitUntil: NAVIGATION_READY_EVENT });
          await ready();
          assert.equal(new URL(page.url()).pathname,puzzlePath(game,language));
          assert.equal(await page.locator('body').getAttribute('data-puzzle-page'),game);
          assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'),`https://riddlearabia.com${puzzlePath(game,language)}`);
          assert.equal(await page.locator('#puzzle-share').isVisible(), !['duel', 'bonus'].includes(game), `${language}/${game}: share visibility after the engine mounts`);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${language}/${game} mobile overflow`);
        }
        await page.goto(`${baseUrl}/ar/play/?game=letter-square`, { waitUntil: NAVIGATION_READY_EVENT });
        await ready();
        const date = dayKey(), puzzle = LETTER_SQUARES.ar[dailyIndex(date, 'letter-square')];
        for (const word of puzzle.solution) {
          await page.getByRole('textbox', { name: 'كلمتك التالية', exact: true }).fill(word);
          await page.getByRole('button', { name: 'أضف الكلمة', exact: true }).click();
        }
        await page.getByRole('button', { name: 'نسخ النتيجة', exact: true }).waitFor();
        const shared = new URL(await page.locator('#puzzle-share-whatsapp').getAttribute('href')).searchParams.get('text');
        const challenge = new URL(puzzlePath('letter-square','ar'), baseUrl);
        challenge.searchParams.set('date', date);
        challenge.searchParams.set('edition', '2');
        // Short Arabic answers may also occur in ordinary headings. An exact
        // payload contract rejects every extra answer field without substring collisions.
        assert.deepEqual(shared.split('\n'), [
          'ريدل أرابيا', `مربّع الحروف · ${date}`, '✓ تم الحل',
          `${puzzle.solution.length} كلمات`, 'جرّب اللغز نفسه:', challenge.href,
        ], 'completed sharing contains only the title, date, result, word count and challenge URL');
        await page.reload({ waitUntil: NAVIGATION_READY_EVENT });
        await ready();
        await page.getByRole('button', { name: 'نسخ النتيجة', exact: true }).waitFor();
        assert.equal(await page.evaluate(date => JSON.parse(localStorage.getItem('ra-puzzle-activity-v1'))?.days?.[date]?.['ar:letter-square']?.game, date), 'letter-square', 'the completed game must survive reload in the activity journal');
        await page.getByRole('link', { name: 'العودة إلى جميع الألعاب', exact: true }).click();
        await page.locator('#puzzle-daily-completed').waitFor({ state: 'visible' });
        // Native navigation exposes the server-rendered zero placeholders before
        // the module restores local progress. Wait for independent dashboard
        // initialization evidence, then still require the exact saved result.
        await page.waitForFunction(() => Boolean(document.querySelector('#puzzle-today-date')?.textContent.trim())
          && document.querySelector('#puzzle-daily-reset')?.textContent !== '—');
        assert.equal(await page.locator('#puzzle-daily-completed').innerText(), '1 / 11');
        assert.equal(await page.locator('#puzzle-daily-streak').innerText(), '1');
        await page.goto(`${baseUrl}/play?game=sudoku&difficulty=hard`, { waitUntil: NAVIGATION_READY_EVENT });
        await ready();
        assert.equal(await page.locator('[data-action="difficulty"]').inputValue(), 'hard');
        const hard = await page.locator('.pl-sudoku-cell').allTextContents();
        await page.locator('[data-action="difficulty"]').selectOption('easy');
        assert.notDeepEqual(await page.locator('.pl-sudoku-cell').allTextContents(), hard);
        assert.match(new URL(await page.locator('#puzzle-share-whatsapp').getAttribute('href')).searchParams.get('text'), /difficulty=easy/u);
        await page.locator('[data-action="difficulty"]').selectOption('hard');
        assert.deepEqual(await page.locator('.pl-sudoku-cell').allTextContents(), hard);
        assertNoPageErrors();
      } finally { await context.close(); }
    });
    await runTest("lightweight hubs share responsive navigation without unrelated downloads", async () => {
      for (const width of [320, 768, 1024, 1280]) {
        const context = await createContext(browser, {
          viewport: { width, height: 900 },
          serviceWorkers: "block",
        });
        await setCurrentDeniedConsent(context);
        const page = await context.newPage();
        const assertNoPageErrors = trackPageErrors(page);
        const requests = [];
        page.on('request', (request) => requests.push(new URL(request.url())));
        try {
          for (const [route, active, language] of [
            ['/', 'home', 'en'], ['/ar/', 'home', 'ar'],
            ['/play', 'games', 'en'], ['/ar/play/', 'games', 'ar'],
            ['/collections', 'library', 'en'], ['/ar/collections/', 'library', 'ar'],
            ['/riddles', 'library', 'en'], ['/ar/alghaz/', 'library', 'ar'],
          ]) {
            requests.length = 0;
            await page.goto(`${baseUrl}${route}`, { waitUntil: NAVIGATION_READY_EVENT });
            await page.locator('.primary-navigation').waitFor();
            await page.waitForLoadState('networkidle');
            assert.equal(await page.locator('html').getAttribute('lang'), language, `${route} language`);
            assert.equal(await page.locator('html').getAttribute('dir'), language === 'ar' ? 'rtl' : 'ltr');
            assert.equal(await page.locator('.primary-navigation').count(), 1);
            assert.deepEqual(await page.locator('.primary-navigation a').evaluateAll((links) => links.map((link) => link.dataset.nav)),
              ['home', 'library', 'kids', 'games', 'daily']);
            assert.equal(await page.locator('.primary-navigation [aria-current="page"]').getAttribute('data-nav'), active);
            assert.equal(await page.locator('#hamburgerBtn, #bottomNav').count(), 0);
            assert.equal(await page.locator('[data-site-profile]').getAttribute('href'),
              language === 'ar' ? '/ar/mind-lab/?profile=1' : '/mind-lab?profile=1');
            assert.equal(await page.locator('.language-route-link').getAttribute('hreflang'), language === 'ar' ? 'en' : 'ar');
            const geometry = await page.evaluate(() => ({
              viewport: window.innerWidth,
              document: document.documentElement.scrollWidth,
              body: document.body.scrollWidth,
              outside: [...document.querySelectorAll('main *, header *, footer *')].flatMap((node) => {
                const rect = node.getBoundingClientRect();
                return rect.width > 0 && (rect.left < -1 || rect.right > window.innerWidth + 1)
                  ? [{ tag: node.tagName, id: node.id, class: node.className, left: rect.left, right: rect.right }]
                  : [];
              }).slice(0, 8),
            }));
            assert(Math.max(geometry.document, geometry.body) <= geometry.viewport + 1,
              `${route} overflows at ${width}px: ${JSON.stringify(geometry)}`);
            for (const link of await page.locator('.primary-navigation a, .site-utilities a').all()) {
              const rect = await link.boundingBox();
              assertInsideViewport(rect, { width, height: 900 }, `${route} navigation link`);
              assert(rect.height >= 44, `${route} navigation target is shorter than 44px at ${width}px`);
            }
            // The home pages read one topic for the riddle of the day, after the page has loaded.
            const riddleOfTheDay = (url) => (route === '/' || route === '/ar/') && /^\/data\/classic-riddles(?:\.[a-f0-9]{16})?\.json$/u.test(url.pathname);
            const unrelated = requests.filter((url) => url.origin !== new URL(baseUrl).origin
              || url.pathname.startsWith('/api/') || (url.pathname.startsWith('/data/') && !riddleOfTheDay(url))
              || /^\/(?:app|auth-enhancements|battle-mode|search-leaderboard|speech-quality|akshifha(?:-engine|-cases|-copy|-study)?)\b.*\.(?:js|css)$/u.test(url.pathname));
            assert.deepEqual(unrelated.map((url) => url.href), [], `${route} downloaded a feature unrelated to its page`);
          }
          assertNoPageErrors();
        } finally {
          await context.close();
        }
      }
    });

    await runTest("search and modal focus behavior", async () => {
      const context = await createContext(browser, {
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const page = await context.newPage();
      const assertNoPageErrors = trackPageErrors(page);
      try {
        const navigation = await page.goto(`${baseUrl}/mind-lab`, { waitUntil: NAVIGATION_READY_EVENT });
        if (artifactManifest) {
          const headers = await navigation.allHeaders();
          assert.equal(headers["x-jakh-site-version"], artifactManifest.buildId);
          assert.equal(
            headers["x-jakh-local-csp-adjustment"],
            "upgrade-insecure-requests-disabled-on-http-loopback",
          );
          assert.match(headers["content-security-policy"], /frame-ancestors 'none'/u);
          assert.doesNotMatch(headers["content-security-policy"], /script-src[^;]*unsafe-inline/u);
          assert.equal(
            await page.locator(`script[src="${artifactManifest.fingerprints["/app.js"]}"]`).count(),
            1,
            "artifact HTML must load the fingerprinted application",
          );
        }
        await page.locator("#globalSearchBtn").waitFor();
        await page.locator('[data-consent-action="essential"]').click();
        await page.locator("h1").waitFor();

        assert.equal(await page.locator('#searchLeaderboardStyles').count(), 0);
        assert.equal(await page.evaluate((paths) => performance.getEntriesByType('resource').some(entry => (
          paths.includes(new URL(entry.name).pathname)
        )), searchAssetPaths), false, 'search/leaderboard assets must not load during startup');

        await page.locator("#globalSearchBtn").click();
        await page.locator("#globalSearchInput").fill("what");
        const summary = page.locator(".global-search-summary");
        await summary.waitFor();
        const match = /^(\d+) results found\. Showing the top (\d+)/u.exec(await summary.innerText());
        assert(match, "Global search did not disclose its full and displayed result counts");
        const total = Number(match[1]);
        const shown = Number(match[2]);
        assert.equal(await page.locator(".gs-result").count(), shown);
        assert(total >= shown && shown <= 30);
        await page.locator('#searchLeaderboardStyles').waitFor({ state: 'attached' });
        await page.waitForFunction((expectedPaths) => {
          const paths = new Set(performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname));
          return expectedPaths.every(path => paths.has(path));
        }, searchAssetPaths);
        await page.keyboard.press("Escape");
        await page.locator("#globalSearchOverlay").waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.activeElement?.id === "globalSearchBtn");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "globalSearchBtn");

        await page.locator('#leaderboardBtn').click();
        await page.locator('#leaderboardModal').waitFor({ state: 'visible' });
        await page.waitForFunction(() => document.activeElement?.matches('button[data-close-modal="leaderboard"]'));
        await page.keyboard.press('Escape');
        await page.locator('#leaderboardModal').waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.activeElement?.id === 'leaderboardBtn');

        await page.locator("#openAuthBtn").click();
        await page.locator("#authUsername").waitFor();
        await page.waitForFunction(() => document.activeElement?.id === "tabSignin");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "tabSignin");
        await page.keyboard.press("Escape");
        await page.locator("#authModal").waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.activeElement?.id === "openAuthBtn");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "openAuthBtn");

        await page.locator(".language-route-link").click();
        await page.waitForURL(`${baseUrl}/ar/mind-lab/`);
        assert.equal(await page.locator("html").getAttribute("lang"), "ar");
        assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
        await page.locator(".language-route-link").click();
        await page.waitForURL(`${baseUrl}/mind-lab`);
        assert.equal(await page.locator("html").getAttribute("lang"), "en");
        assertNoPageErrors();
      } finally {
        await context.close();
      }
    });

    await runTest("password changes show visible validation, progress, errors and success in both languages", () =>
      runPasswordChangeRegressions({ browser, baseUrl, createContext, setConsent: setCurrentDeniedConsent, waitUntil: NAVIGATION_READY_EVENT }));

    await runTest("Profile avatar and security loading feedback stays visible and preserves in-flight forms", () =>
      runProfileFeedbackRegressions({ browser, baseUrl, createContext, setConsent: setCurrentDeniedConsent, waitUntil: NAVIGATION_READY_EVENT }));

    await runTest("signed-in owner utilities remain usable with a long username on narrow screens", async () => {
      const username = 'OwnerWithAnExtremelyLongDisplayNameForLayoutChecks';
      for (const language of ['en', 'ar']) {
        const viewport = { width: 320, height: 800 };
        const context = await createContext(browser, { viewport, serviceWorkers: 'block' }, {
          profile: { id: 'layout-owner', username, role: 'OWNER', avatar: '🛡️', progress: [], favorites: [] },
        });
        await setCurrentDeniedConsent(context);
        const page = await context.newPage();
        const assertNoPageErrors = trackPageErrors(page);
        try {
          await page.goto(`${baseUrl}${language === 'ar' ? '/ar/mind-lab/' : '/mind-lab'}`, { waitUntil: NAVIGATION_READY_EVENT });
          await page.locator('#adminNavBtn').waitFor({ state: 'visible' });
          assert.equal(await page.locator('#openAuthBtn').innerText(), language === 'ar' ? 'حسابي' : 'Profile');
          assert.equal(await page.locator('#openAuthBtn').getAttribute('title'), username);
          assert.equal(await page.locator('#adminNavBtn').getAttribute('href'), language === 'ar' ? '/admin?lang=ar' : '/admin');
          assert.equal(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) <= window.innerWidth + 1), true);
          for (const link of await page.locator('.primary-navigation a, .site-utilities a').all()) {
            const rect = await link.boundingBox();
            assertInsideViewport(rect, viewport, 'signed-in owner navigation');
            assert(rect.height >= 44, 'signed-in owner navigation target must remain at least 44px tall');
          }
          await page.locator('#openAuthBtn').click();
          await page.locator('#signedInAccountPanel').waitFor({ state: 'visible' });
          assert((await page.locator('#authModal').innerText()).includes(username), 'account details still identify the signed-in user');
          await page.waitForFunction(() => document.activeElement?.id === 'signedInAccountPanel');
          await page.keyboard.press('Escape');
          await page.locator('#authModal').waitFor({ state: 'hidden' });
          await page.waitForFunction(() => document.activeElement?.id === 'openAuthBtn');
          assertNoPageErrors();
        } finally {
          await context.close();
        }
      }
    });

    await runTest("blocked storage, filters, cards, and Quick Fire race guard", async () => {
      // With storage blocked there is no membership hint, so the member is
      // recognised by the confirmed session alone.
      const context = await createContext(browser, {
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      }, { profile: { id: "storage-member", username: "StorageMember", role: "USER", avatar: "🙂", progress: [], favorites: [] } });
      await context.addInitScript(() => {
        for (const name of ["getItem", "setItem", "removeItem", "clear", "key"]) {
          Object.defineProperty(Storage.prototype, name, {
            configurable: true,
            value() { throw new DOMException("Storage blocked by test", "SecurityError"); },
          });
        }
        Object.defineProperty(Storage.prototype, "length", {
          configurable: true,
          get() { throw new DOMException("Storage blocked by test", "SecurityError"); },
        });
      });
      const page = await context.newPage();
      const assertNoPageErrors = trackPageErrors(page);
      try {
        await page.goto(`${baseUrl}/science?utm_source=browser&q=quantum&difficulty=hard`, {
          waitUntil: NAVIGATION_READY_EVENT,
        });
        await page.locator("#playModeQuickFireBtn").waitFor({ state: 'attached' });
        await page.waitForFunction(() => document.querySelectorAll("#cardGrid .riddle-card").length > 0);
        await page.locator("#resetPageBtn").click();
        await page.waitForFunction(() => document.querySelectorAll("#cardGrid .riddle-card").length === 20);
        assert.match(await page.locator("#resultsLabel").innerText(), /20 of 80/u);
        await page.locator("#loadMoreBtn").waitFor();
        const resetUrl = new URL(page.url());
        assert.equal(resetUrl.searchParams.get("utm_source"), "browser");
        assert.equal(resetUrl.searchParams.has("q"), false);
        assert.equal(resetUrl.searchParams.has("difficulty"), false);

        const firstFlip = page.locator('#cardGrid [data-action="flip"]').first();
        const cardId = await firstFlip.getAttribute("data-id");
        // Safari/WebKit intentionally does not always move focus to a button
        // on pointer click. Use the keyboard path so this assertion measures
        // the product's focus restoration contract consistently.
        await firstFlip.focus();
        await firstFlip.press("Enter");
        await page.waitForFunction((expectedId) => (
          document.activeElement?.getAttribute("data-id") === expectedId
          && document.activeElement?.closest(".card-back") !== null
        ), cardId);
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-id")), cardId);
        assert.equal(await page.evaluate(() => document.activeElement?.closest(".card-back") !== null), true);
        await page.evaluate(() => document.activeElement?.click());
        await page.waitForFunction((expectedId) => (
          document.activeElement?.getAttribute("data-id") === expectedId
          && document.activeElement?.closest(".card-front") !== null
        ), cardId);
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-id")), cardId);
        assert.equal(await page.evaluate(() => document.activeElement?.closest(".card-front") !== null), true);

        // Science remains freely browsable but has no authored choice set yet.
        // Never synthesize wrong answers from unrelated questions to fill it.
        await page.locator('.more-play-modes > summary').click();
        assert.match(await page.locator("#playModeQuickFireBtn").innerText(), /Start practice/u);
        await page.locator("#playModeQuickFireBtn").click();
        await page.waitForFunction(() => document.activeElement?.id === 'cardGrid');
        assert.equal(await page.locator('#timedQuizOverlay:not(.hidden)').count(), 0);
        assert.equal(await page.locator('.toast.is-visible.is-error').count(), 0);
        await page.goto(`${baseUrl}/math`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator("#playModeQuickFireBtn").waitFor({ state: 'attached' });
        await page.waitForLoadState('networkidle');
        await page.locator('.more-play-modes > summary').click();
        await page.locator("#playModeQuickFireBtn").click();
        await page.locator('#tqOptions [data-tq-option="0"]').waitFor();
        assert.equal(await page.locator("#tqAnswerWrap").evaluate((node) => node.classList.contains("hidden")), true);
        assert.equal(await page.locator("#tqOptions [data-tq-option]").count(), 4);
        await page.evaluate(() => {
          const option = document.querySelector('#tqOptions [data-tq-option="0"]');
          option?.click();
          option?.click();
        });
        assert.equal(await page.locator("#tqAnswerWrap").evaluate((node) => node.classList.contains("hidden")), false);
        assert.equal(await page.locator("#tqOptions [data-tq-option]:disabled").count(), 4);
        await page.waitForTimeout(1_650);
        assert.equal((await page.locator("#tqProgressText").innerText()).trim(), "1 / 10");
        assert.ok((await page.locator("#tqAnswer").innerText()).length > 0);
        await page.locator("#tqNextBtn").click();
        assert.equal((await page.locator("#tqProgressText").innerText()).trim(), "2 / 10");
        await page.keyboard.press("Escape");
        await page.locator("#timedQuizOverlay").waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.activeElement?.id === "playModeQuickFireBtn");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "playModeQuickFireBtn");
        assertNoPageErrors();
      } finally {
        await context.close();
      }
    });

    await runTest("mobile bilingual Chemistry Quick Fire and Math Battle use available authored questions", async () => {
      const [chemistry, math] = await Promise.all(['chemistry', 'math'].map(async category => (
        JSON.parse(await readFile(resolve(REPOSITORY_ROOT, 'data', `${category}.json`), 'utf8'))
      )));
      const chemistryChoices = chemistry.filter(card => card.quickFire);
      const mathChoices = math.filter(card => card.quickFire);
      const mathCounts = Object.fromEntries(['all', 'easy', 'medium', 'hard', 'very-advanced'].map(difficulty => (
        [difficulty, mathChoices.filter(card => difficulty === 'all' || card.difficulty === difficulty).length]
      )));
      assert(chemistryChoices.length >= 10, 'Chemistry needs at least ten authored questions for the solo round');
      assert.equal(mathCounts.medium, 10, 'Math Medium has ten authored questions');
      assert.equal(mathCounts.hard, 0, 'Math Hard remains unavailable without authored choices');

      for (const language of ['en', 'ar']) {
        const battle = { code: 'MTH7X2KQ', hostId: 'mobile-host-token', creates: [] };
        const context = await createContext(browser, {
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          serviceWorkers: 'block',
        }, { battle });
        await setCurrentDeniedConsent(context);
        await installBattleSocketMock(context, battle);
        const page = await context.newPage();
        const assertNoPageErrors = trackPageErrors(page);
        const categoryRoute = category => language === 'ar' ? `/ar/topics/${category}/` : `/${category}`;
        const hostName = language === 'ar' ? 'مضيف الرياضيات' : 'Math host';
        try {
          await page.goto(`${baseUrl}${categoryRoute('science')}`, { waitUntil: NAVIGATION_READY_EVENT });
          await page.locator('#playModeQuickFireBtn').waitFor({ state: 'attached' });
          await page.waitForLoadState('networkidle');
          await page.locator('.more-play-modes > summary').click();
          assert.match(await page.locator('#playModeQuickFireBtn').innerText(), language === 'ar' ? /ابدأ التدريب/u : /Start practice/u);
          await page.locator('#playModeQuickFireBtn').click();
          await page.waitForFunction(() => document.activeElement?.id === 'cardGrid');
          assert(await page.locator('#cardGrid .riddle-card').count() > 0, `${language}: unsupported Quick Fire retains practice cards`);
          assert.equal(await page.locator('#timedQuizOverlay:not(.hidden)').count(), 0);
          assert.equal(await page.locator('.toast.is-visible.is-error').count(), 0);
          await page.locator('#playModeCreateRoomBtn').click();
          await page.locator('#battleCatSelect').waitFor({ state: 'visible' });
          assert.equal(await page.locator('#battleCatSelect option[value="science"]').count(), 0);
          assert.equal(await page.locator('#battleCreateBtn').isDisabled(), true);
          assert.match(await page.locator('#battleChoiceHint').innerText(), language === 'ar' ? /التدريب المجاني/u : /free practice/u);
          await page.locator('#battleExitBtn').click();
          await page.locator('#battleOverlay').waitFor({ state: 'hidden' });

          await page.goto(`${baseUrl}${categoryRoute('chemistry')}`, { waitUntil: NAVIGATION_READY_EVENT });
          await page.locator('#playModeQuickFireBtn').waitFor({ state: 'attached' });
          await page.waitForLoadState('networkidle');
          await page.locator('.more-play-modes > summary').click();
          await page.locator('#playModeQuickFireBtn').click();
          await page.locator('#tqOptions [data-tq-option="0"]').waitFor();
          const question = (await page.locator('#tqQuestion').innerText()).trim();
          const card = chemistryChoices.find(candidate => candidate.question[language].trim() === question);
          assert(card, `${language}: Chemistry Quick Fire displays an authored question`);
          const choices = await page.locator('#tqOptions [data-tq-option] span[dir="auto"]').allTextContents();
          const expected = [card.quickFire.answer[language], ...card.quickFire.distractors[language]].map(choice => choice.trim());
          assert.equal(choices.length, 4);
          assert.equal(new Set(choices).size, 4);
          assert.deepEqual([...choices].sort(), [...expected].sort(), `${language}: choices belong to the displayed Chemistry question`);
          assert.equal((await page.locator('#tqProgressText').innerText()).trim(), `1 / ${Math.min(10, chemistryChoices.length)}`);
          await page.locator(`#tqOptions [data-tq-option="${choices.indexOf(card.quickFire.answer[language].trim())}"]`).click();
          await page.locator('#tqAnswerWrap').waitFor({ state: 'visible' });
          assert.equal((await page.locator('#tqFeedback').innerText()).trim(), language === 'ar' ? 'إجابة صحيحة.' : 'Correct.');
          assert.equal(await page.locator('#tqFeedback').evaluate(node => node.classList.contains('is-correct')), true);
          await page.keyboard.press('Escape');
          await page.locator('#timedQuizOverlay').waitFor({ state: 'hidden' });

          await page.goto(`${baseUrl}${categoryRoute('math')}`, { waitUntil: NAVIGATION_READY_EVENT });
          await page.locator('#playModeCreateRoomBtn').waitFor({ state: 'attached' });
          await page.waitForLoadState('networkidle');
          await page.locator('.more-play-modes > summary').click();
          await page.locator('#playModeCreateRoomBtn').click();
          await page.locator('#battleNameInput').waitFor({ state: 'visible' });
          await page.locator('#battleNameInput').fill(hostName);
          await page.waitForFunction(() => document.querySelector('#battleCreateBtn')?.disabled === false);
          assert.equal(await page.locator('#battleCatSelect').inputValue(), 'math');
          assert.equal(await page.locator('#battleDiffSelect option[value="hard"]').evaluate(option => option.disabled), true);
          const allSizes = await page.locator('#battleCountSelect option').evaluateAll(options => options.map(option => Number(option.value)));
          assert(allSizes.length > 0 && allSizes.every(size => size >= 5 && size <= Math.min(30, mathCounts.all)), `${language}: every offered round fits its authored pool`);
          await page.locator('#battleDiffSelect').selectOption('medium');
          assert.equal(await page.locator('#battleNameInput').inputValue(), hostName);
          const mediumSizes = await page.locator('#battleCountSelect option').evaluateAll(options => options.map(option => Number(option.value)));
          assert.deepEqual(mediumSizes, [10]);
          assert(mediumSizes.every(size => size <= mathCounts.medium));
          await page.locator('#battleTabJoin').click();
          assert.equal(await page.locator('#battleNameInput').inputValue(), hostName, `${language}: name survives the join tab rerender`);
          await page.locator('#battleCodeInput').fill(battle.code);
          await page.locator('#battleTabCreate').click();
          assert.equal(await page.locator('#battleNameInput').inputValue(), hostName, `${language}: name survives the create tab rerender`);
          assert.equal(await page.locator('#battleDiffSelect').inputValue(), 'medium');
          assert.equal(await page.locator('#battleCountSelect').inputValue(), '10');
          await page.locator('#battleTabJoin').click();
          assert.equal(await page.locator('#battleCodeInput').inputValue(), battle.code);
          await page.locator('#battleTabCreate').click();
          await page.locator('#battleCreateBtn').click();
          await page.locator('#battleShareBtn').waitFor({ state: 'visible' });
          assert.deepEqual(battle.creates, [{ category: 'math', difficulty: 'medium', questionCount: 10 }]);
          assert.match(await page.locator('.battle-player-row').first().innerText(), new RegExp(hostName, 'u'));
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${language}: game controls fit a phone`);
          assertNoPageErrors();
        } finally {
          await context.close();
        }
      }
    });

    await runSpeechRegressions({
      browser, createContext, runTest, trackPageErrors, baseUrl, artifactManifest,
      navigationReadyEvent: NAVIGATION_READY_EVENT,
    });

    await runPartyGameRegressions({
      browser, createContext, runTest, trackPageErrors, baseUrl, artifactManifest,
      navigationReadyEvent: NAVIGATION_READY_EVENT,
    });

    await runTest("long English and Arabic cards expand without inner scrolling", async () => {
      const context = await createContext(browser, {
        viewport: { width: 360, height: 640 },
        isMobile: true,
        hasTouch: true,
        serviceWorkers: "block",
      });
      await setCurrentDeniedConsent(context);
      const page = await context.newPage();
      const assertNoPageErrors = trackPageErrors(page);
      try {
        for (const route of ["/story-mysteries", "/ar/topics/story-mysteries/"]) {
          await page.goto(`${baseUrl}${route}`, { waitUntil: NAVIGATION_READY_EVENT });
          await page.waitForFunction(() => document.querySelectorAll("#cardGrid .riddle-card").length === 20);
          await page.waitForLoadState("networkidle");
          const problems = await page.locator("#cardGrid .card-face").evaluateAll((faces) => faces.flatMap((face) => {
            const style = getComputedStyle(face);
            const overflow = `${style.overflow} ${style.overflowY}`;
            const clipped = face.scrollHeight > face.clientHeight + 1;
            return /\b(?:auto|scroll)\b/u.test(overflow) || clipped
              ? [{
                  card: face.closest(".riddle-card")?.id,
                  side: face.className,
                  overflow,
                  clientHeight: face.clientHeight,
                  scrollHeight: face.scrollHeight,
                }]
              : [];
          }));
          assert.deepEqual(problems, [], `${route} contains an internally scrolling or clipped card:\n${JSON.stringify(problems, null, 2)}`);
        }
        assertNoPageErrors();
      } finally {
        await context.close();
      }
    });

    await runTest("mobile fixed UI and install sequencing", async () => {
      const viewport = { width: 320, height: 568 };
      const context = await createContext(browser, {
        viewport,
        isMobile: true,
        hasTouch: true,
        serviceWorkers: "block",
      });
      const page = await context.newPage();
      const assertNoPageErrors = trackPageErrors(page);
      try {
        await page.goto(`${baseUrl}/mind-lab`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator(".primary-navigation").waitFor();
        await page.waitForFunction(() => document.querySelectorAll('#categoryDirectoryGrid .category-card').length > 0);
        await page.evaluate(() => {
          const promptEvent = new Event("beforeinstallprompt", { cancelable: true });
          Object.defineProperties(promptEvent, {
            prompt: { value: () => undefined },
            userChoice: { value: Promise.resolve({ outcome: "dismissed" }) },
          });
          window.dispatchEvent(promptEvent);
        });
        assert.equal(await page.locator("#installBanner").count(), 0);

        const consentRect = await page.locator("#privacyConsentBanner").boundingBox();
        const navRect = await page.locator(".primary-navigation").boundingBox();
        assertInsideViewport(consentRect, viewport, "Privacy banner");
        assertInsideViewport(navRect, viewport, "Primary navigation");
        assert(navRect.y + navRect.height <= consentRect.y + 0.5, "Privacy banner overlaps primary navigation");
        assert.equal(await page.locator("#bottomNav, #hamburgerBtn").count(), 0, "duplicate navigation must not return");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

        await page.locator('[data-consent-action="essential"]').click();
        await page.locator("#installBanner").waitFor();
        const installRect = await page.locator("#installBanner").boundingBox();
        assertInsideViewport(installRect, viewport, "Install banner");
        assert(navRect.y + navRect.height <= installRect.y + 0.5, "Install banner overlaps primary navigation");

        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const footerMetrics = await page.locator(".site-footer").evaluate((footer) => {
          const links = [...footer.querySelectorAll('a')].map((link) => link.getBoundingClientRect());
          const install = document.getElementById('installBanner').getBoundingClientRect();
          return {
            lastLinkBottom: Math.max(...links.map((rect) => rect.bottom)),
            installTop: install.top,
            viewportBottom: window.innerHeight,
            trailingDocumentSpace: document.documentElement.scrollHeight - (window.scrollY + window.innerHeight),
          };
        });
        assert(Math.abs(footerMetrics.trailingDocumentSpace) <= 1, `mobile page has blank scroll space after the footer: ${JSON.stringify(footerMetrics)}`);
        assert(footerMetrics.lastLinkBottom <= footerMetrics.installTop + 1, `install banner obscures footer links: ${JSON.stringify(footerMetrics)}`);
        await page.evaluate(() => window.scrollTo(0, 0));
        for (const link of await page.locator('.primary-navigation a').all()) {
          assert.equal(await link.isVisible(), true, "main navigation must remain visible without a hamburger menu");
        }
        assertNoPageErrors();
      } finally {
        await context.close();
      }
    });

    await runTest("Shuffle Challenge deals ten bilingual cards across topics and resumes after reload", async () => {
      for (const language of ['en', 'ar']) {
        const context = await createContext(browser, { viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
        await setCurrentDeniedConsent(context);
        const page = await context.newPage();
        const assertNoPageErrors = trackPageErrors(page);
        const dailyRoute = language === 'ar' ? '/ar/daily/' : '/daily';
        try {
          await page.goto(`${baseUrl}${language === 'ar' ? '/ar/' : '/'}`, { waitUntil: NAVIGATION_READY_EVENT });
          await page.locator('.primary-navigation [data-nav="daily"]').click();
          await page.waitForURL(`${baseUrl}${dailyRoute}`);
          assert.equal(await page.locator('.primary-navigation [aria-current="page"]').getAttribute('data-nav'), 'daily');
          assert.equal(await page.locator('html').getAttribute('lang'), language);
          await page.locator('input[name="shuffleLevel"][value="easy"]').check();
          await page.locator('.shuffle-setup [data-shuffle="start"]').click();
          await page.locator('.shuffle-question').waitFor({ state: 'visible' });
          assert((await page.locator('.shuffle-question').innerText()).trim().length > 0);
          assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('shuffle-question')), true);
          await page.locator('[data-shuffle="reveal"]').click();
          await page.locator('.shuffle-answer-text').waitFor({ state: 'visible' });
          assert((await page.locator('.shuffle-answer-text').innerText()).trim().length > 0);
          await page.locator('[data-shuffle="knew"]').click();
          await page.locator('.shuffle-question').waitFor({ state: 'visible' });
          const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('ra-shuffle-round-v1')));
          assert.equal(stored.level, 'easy');
          assert.equal(stored.position, 1);
          assert.equal(new Set(stored.items.map((item) => item.slug)).size, 10);
          await page.reload({ waitUntil: NAVIGATION_READY_EVENT });
          await page.locator('.shuffle-question').waitFor({ state: 'visible' });
          assert.match(await page.locator('.shuffle-progress-count').innerText(), /\b2\b/u);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
          for (let card = 2; card <= 10; card++) await page.locator('[data-shuffle="skip"]').click();
          await page.locator('#shuffleSummaryTitle').waitFor({ state: 'visible' });
          assert.match(await page.locator('#shuffleSummaryTitle').innerText(), /\b1\b/u);
          assert.equal(await page.locator('.shuffle-recap-item').count(), 10);
          assert.equal(await page.locator('.shuffle-recap-item.is-knew').count(), 1);
          assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ra-shuffle-best-v1'))?.easy), 1);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
          assertNoPageErrors();
        } finally {
          await context.close();
        }
      }
    });

    await runTest("every game loads a playable surface and responds to an action", async () => {
      const context = await createContext(browser, {
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      await setCurrentDeniedConsent(context);
      try {
        for (const fixture of GAME_SMOKE_FIXTURES) {
          const page = await context.newPage();
          const assertNoPageErrors = trackPageErrors(page);
          try {
            const response = await page.goto(`${baseUrl}${fixture.route}`, {
              waitUntil: NAVIGATION_READY_EVENT,
            });
            assert.equal(response?.status(), 200, `${fixture.name} returned ${response?.status()}`);
            const root = page.locator(fixture.root);
            await root.waitFor({ state: "visible" });
            const action = page.locator(fixture.action).first();
            await action.waitFor({ state: "visible" });
            assert.equal(await action.isDisabled(), false, `${fixture.name} action is unexpectedly disabled`);
            await action.click();
            await page.waitForTimeout(50);
            await root.waitFor({ state: "visible" });
            assertNoPageErrors();
          } finally {
            await page.close();
          }
        }
      } finally {
        await context.close();
      }
    });

    await runTest("guests are asked to register for games and for levels above Piece of Cake", async () => {
      const context = await createContext(browser, {
        viewport: { width: 390, height: 844 },
        serviceWorkers: "block",
      }, { member: false });
      await setCurrentDeniedConsent(context);
      const page = await context.newPage();
      const assertNoPageErrors = trackPageErrors(page);
      try {
        // Every kind of game shows the registration panel in place of the play area.
        for (const [route, hidden, title] of [
          ["/chess", "#chessBoard", "Create a free account to play"],
          ["/sudoku", "#puzzle-mount", "Create a free account to play"],
          ["/most-likely-to", "#party-app", "Create a free account to play"],
          ["/daily", "#shuffleChallenge", "Create a free account to play"],
          ["/ar/games/akshifha/", "#ak-game", "أنشئ حسابًا مجانيًا لتلعب"],
          ["/kids-riddles/riddles/", ".kids-card-grid", "Ask a grown-up to create a free account"],
        ]) {
          await page.goto(`${baseUrl}${route}`, { waitUntil: NAVIGATION_READY_EVENT });
          const gate = page.locator("section.ra-gate");
          await gate.waitFor({ state: "visible" });
          assert.equal(await gate.locator("h2").textContent(), title, `${route}: gate title`);
          await assertHiddenFromGuest(page, hidden, `${route}: play area is hidden for a guest`);
          assert.equal(await page.locator("h1").first().isVisible(), true, `${route}: the page title stays readable`);
          const box = await gate.boundingBox();
          assert.ok(box && box.x >= -0.5 && box.x + box.width <= 390.5, `${route}: the panel fits a phone screen`);
        }
        assert.match(await page.locator("section.ra-gate a.ra-gate-primary").getAttribute("href"), /^\/mind-lab\?profile=1&signup=1&next=%2Fkids-riddles%2Friddles%2F$/u);

        // The panel opens the registration form, not the sign-in form.
        await page.locator("section.ra-gate a.ra-gate-primary").click();
        await page.locator('#tabRegister[aria-selected="true"]').waitFor({ state: "visible" });
        assert.equal(new URL(page.url()).searchParams.get("next"), "/kids-riddles/riddles/");

        // Collection pages keep Piece of Cake open and lock the rest behind one panel.
        await page.goto(`${baseUrl}/riddles`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator("section.ra-gate").waitFor({ state: "visible" });
        // Every header offers a guest one clear way in, on a single row on phones.
        const signUp = page.locator(".site-utilities a.ra-signup");
        assert.equal(await signUp.textContent(), "Sign up free");
        assert.equal(await signUp.getAttribute("href"), "/mind-lab?profile=1&signup=1&next=%2Friddles");
        assert.equal(await page.locator(".site-utilities [data-site-profile]").isVisible(), false, "the phone header swaps Profile for the sign-up button");
        const headerRow = await page.evaluate(() => {
          const boxes = [...document.querySelectorAll(".site-utilities > a")].filter(link => link.offsetParent).map(link => link.getBoundingClientRect());
          return { tops: [...new Set(boxes.map(box => Math.round(box.top)))], minHeight: Math.min(...boxes.map(box => box.height)), fits: document.documentElement.scrollWidth <= innerWidth };
        });
        assert.equal(headerRow.tops.length, 1, "language and sign-up share one row");
        assert.ok(headerRow.minHeight >= 44 && headerRow.fits, "header targets stay large and inside the screen");
        await page.setViewportSize({ width: 320, height: 700 });
        // Fonts differ between systems: the row must hold even with much wider letters.
        await page.addStyleTag({ content: ".site-utilities a { letter-spacing: .12em !important; }" });
        for (const width of [320, 340, 360, 479, 480, 520]) {
          await page.setViewportSize({ width, height: 700 });
          const narrow = await page.evaluate(() => {
            const links = [...document.querySelectorAll(".site-utilities > a")].filter(link => link.offsetParent);
            return { rows: new Set(links.map(link => Math.round(link.getBoundingClientRect().top))).size, minHeight: Math.min(...links.map(link => link.getBoundingClientRect().height)), label: document.querySelector(".ra-signup").innerText.replace(/\s+/gu, " ").trim(), fits: document.documentElement.scrollWidth <= innerWidth };
          });
          assert.equal(narrow.rows, 1, `${width}px: language and sign-up share one row with wide letters`);
          assert.ok(narrow.fits, `${width}px: the header stays inside the screen`);
          assert.ok(narrow.minHeight >= 44, `${width}px: header targets stay large`);
          assert.equal(narrow.label, width < 480 ? "Sign up" : "Sign up free", `${width}px: small phones show the short label`);
        }
        await page.goto(`${baseUrl}/riddles`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.setViewportSize({ width: 390, height: 844 });
        await signUp.click();
        await page.locator('#tabRegister[aria-selected="true"]').waitFor({ state: "visible" });
        await page.goto(`${baseUrl}/riddles`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator("section.ra-gate").waitFor({ state: "visible" });
        const collection = await page.evaluate(() => {
          const cards = [...document.querySelectorAll(".seo-qa-card")];
          return {
            total: cards.length,
            visibleLocked: cards.filter(card => card.classList.contains("members-only") && card.offsetParent).length,
            visibleOpen: cards.filter(card => !card.classList.contains("members-only") && card.offsetParent).length,
            open: cards.filter(card => !card.classList.contains("members-only")).length,
          };
        });
        assert.equal(collection.total, 50);
        assert.equal(collection.visibleLocked, 0, "no harder card is shown to a guest");
        assert.ok(collection.open >= 5 && collection.visibleOpen === collection.open, "every Piece of Cake card stays open");

        // Topic pages show Piece of Cake only, and a harder level or Quick Fire opens the prompt.
        await page.goto(`${baseUrl}/math`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator("#cardGrid .badge-difficulty").first().waitFor({ state: "visible" });
        await page.locator("#raLevelsGate").waitFor({ state: "visible" });
        assert.deepEqual(await page.evaluate(() => [...new Set([...document.querySelectorAll("#cardGrid .badge-difficulty")].map(badge => badge.dataset.difficulty))]), ["easy"]);
        // The filter sits in a collapsed panel on phones; choose the level directly.
        await page.locator("#difficultySelect").evaluate((select) => {
          select.value = "hard";
          select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        const dialog = page.locator("dialog#raGateDialog");
        await dialog.waitFor({ state: "visible" });
        assert.equal(await page.locator("#difficultySelect").inputValue(), "all");
        await dialog.locator("button.ra-gate-secondary").click();
        await dialog.waitFor({ state: "detached" });
        await page.goto(`${baseUrl}/math?mode=quick-fire`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator("dialog#raGateDialog").waitFor({ state: "visible" });
        assert.equal(await page.locator("#timedQuizOverlay").evaluate(node => node.classList.contains("hidden")), true, "Quick Fire does not start for a guest");

        // One free game a day: the chosen game opens, every other game stays locked.
        await page.goto(`${baseUrl}/chess`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator("section.ra-gate button.ra-trial-btn").click();
        await page.locator("#chessBoard").waitFor({ state: "visible" });
        assert.match(await page.locator('section.ra-gate[data-gate="trial"]').textContent(), /This is your free try for today/u);
        assert.equal(await page.locator('section.ra-gate[data-gate="trial"] a').getAttribute("href"), "/mind-lab?profile=1&signup=1&next=%2Fchess");
        await page.reload({ waitUntil: NAVIGATION_READY_EVENT });
        await page.locator("#chessBoard").waitFor({ state: "visible" });
        await page.goto(`${baseUrl}/sudoku`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator('section.ra-gate[data-gate="play"]').waitFor({ state: "visible" });
        await assertHiddenFromGuest(page, "#puzzle-mount", "a second game stays locked");
        assert.equal(await page.locator("section.ra-gate button.ra-trial-btn").count(), 0);
        assert.equal(await page.locator("section.ra-gate .ra-trial-used").textContent(), "You have used today\u2019s free try.");
        await page.goto(`${baseUrl}/riddles`, { waitUntil: NAVIGATION_READY_EVENT });
        // Some engines report navigation before deferred scripts have run.
        await page.locator("section.ra-gate").waitFor({ state: "visible" });
        await assertHiddenFromGuest(page, ".seo-qa-card.members-only", "the free try never opens harder levels");
        // The Arabic page of the same game is the same free try.
        await page.goto(`${baseUrl}/ar/games/chess/`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator("#chessBoard").waitFor({ state: "visible" });
        assert.match(await page.locator('section.ra-gate[data-gate="trial"]').textContent(), /هذه تجربتك المجانية لهذا اليوم/u);

        // Signing in is acknowledged once, on the next page; the home page greets a member.
        await page.evaluate(() => { localStorage.setItem("ra-member", "1"); sessionStorage.setItem("ra-welcome", "1"); localStorage.setItem("ra-shuffle-streak-v1", JSON.stringify({ v: 1, last: new Date().toLocaleDateString("en-CA"), count: 3, best: 3 })); });
        await page.goto(`${baseUrl}/`, { waitUntil: NAVIGATION_READY_EVENT });
        const welcomeNote = page.locator("main > .ra-welcome");
        assert.equal(await welcomeNote.locator("span").textContent(), "Welcome! Every game and every level is now open to you.");
        assert.equal(await page.locator(".ra-home-member").innerText(), "Welcome back. Your Shuffle Challenge streak: 3 days. Keep it going");
        assert.equal(await page.locator(".ra-home-member a").getAttribute("href"), "/daily");
        assert.equal(await page.locator(".site-utilities a.ra-signup").count(), 0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the member home page fits a phone screen");
        await welcomeNote.locator("button").click();
        assert.equal(await welcomeNote.count(), 0);
        await page.reload({ waitUntil: NAVIGATION_READY_EVENT });
        // Some engines report navigation before deferred scripts have run; the
        // gate writes the home line and the welcome note in the same pass.
        await page.locator(".ra-home-member").waitFor({ state: "visible" });
        assert.equal(await page.locator(".ra-welcome").count(), 0, "the welcome line is shown once");
        assert.equal(await page.locator(".ra-home-member").count(), 1);
        assertNoPageErrors();
      } finally {
        await context.close();
      }
    });

    await runTest("Akshifha bilingual deduction, selection limits, progress, and responsive layout", async () => {
      const cake = AKSHIFHA_CASES.find((item) => item.id === "the-first-van");
      const revealCase = AKSHIFHA_CASES.find((item) => item.id === "one-table-please");
      assert(cake && revealCase, "Akshifha browser fixtures require the authored cake and booking cases");
      const wrongOption = cake.options.find((option) => option.id !== cake.solution.optionId);
      assert(wrongOption, "The cake case needs a distractor to exercise incorrect submissions");
      const progressKey = "riddlearabia-akshifha-v1";
      const paths = { en: "/akshifha", ar: "/ar/games/akshifha/" };

      // Real browser checks, deliberately not replaced by source or mock-DOM
      // assertions. Each locale/viewport starts with a fresh guest casebook.
      for (const width of [320, 1280]) {
        for (const language of ["en", "ar"]) {
          const context = await createContext(browser, {
            viewport: { width, height: 900 },
            serviceWorkers: "block",
          });
          await setCurrentDeniedConsent(context);
          const page = await context.newPage();
          const assertNoPageErrors = trackPageErrors(page);
          const consoleErrors = [];
          page.on("console", (message) => {
            if (message.type() === "error") consoleErrors.push(message.text());
          });
          const label = `Akshifha ${language} at ${width}px`;
          const readProgress = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "null"), progressKey);
          const casebookStatus = (id) => page.locator(`#ak-case-list [data-case-id="${id}"] .ak-case-entry-status`);
          const assertNoHorizontalOverflow = async (stage) => {
            const metrics = await page.evaluate(() => {
              const viewportWidth = document.documentElement.clientWidth;
              const surfaces = [...document.querySelectorAll(".unified-header, .ak-main, .ak-evidence-grid, .ak-options, .ak-casebook, .ak-footer")]
                .filter((node) => node.getClientRects().length)
                .map((node) => {
                  const rect = node.getBoundingClientRect();
                  return { name: node.className, left: rect.left, right: rect.right };
                });
              return {
                viewportWidth,
                documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
                surfaces,
              };
            });
            assert(metrics.documentWidth <= metrics.viewportWidth + 1,
              `${label}, ${stage}: horizontal document overflow ${JSON.stringify(metrics)}`);
            for (const surface of metrics.surfaces) {
              assert(surface.left >= -1 && surface.right <= metrics.viewportWidth + 1,
                `${label}, ${stage}: surface outside viewport ${JSON.stringify(surface)}`);
            }
          };

          try {
            const response = await page.goto(`${baseUrl}${paths[language]}?case=${cake.id}&mode=practice`, {
              waitUntil: NAVIGATION_READY_EVENT,
            });
            assert.equal(response?.status(), 200, `${label}: route response`);
            await page.locator("#ak-game").waitFor({ state: "visible" });
            assert.equal(await page.locator("html").getAttribute("lang"), language);
            assert.equal(await page.locator("html").getAttribute("dir"), language === "ar" ? "rtl" : "ltr");
            assert.equal(await page.locator("#ak-case-title").innerText(), cake.title[language]);
            assert.equal(await page.locator('.language-route-link').getAttribute('hreflang'), language === 'ar' ? 'en' : 'ar');
            assert.equal(await page.locator("#ak-case-list [data-case-id]").count(), 11);
            assert.equal(await page.locator("#ak-check").isDisabled(), true);
            assert.equal(await page.locator('#ak-evidence input[type="checkbox"]:checked').count(), 0);
            assert.equal(await page.locator('#ak-evidence [data-proof="true"]').count(), 0,
              `${label}: the evidence must not disclose the solution before completion`);
            await assertNoHorizontalOverflow("initial case");

            const firstClue = page.locator(`#ak-evidence input[value="${cake.solution.evidenceIds[0]}"]`);
            const secondClue = page.locator(`#ak-evidence input[value="${cake.solution.evidenceIds[1]}"]`);
            await firstClue.check();
            assert.equal(await page.locator("#ak-check").isDisabled(), true, `${label}: one clue is incomplete`);
            await secondClue.check();
            assert.equal(await page.locator('#ak-evidence input[type="checkbox"]:checked').count(), 2);
            assert.equal(await page.locator('#ak-evidence input[type="checkbox"]:not(:checked):disabled').count(), cake.evidence.length - 2,
              `${label}: a third clue cannot be selected`);
            assert.equal(await firstClue.isDisabled(), false, `${label}: selected clues remain available for swapping`);
            await firstClue.uncheck();
            assert.equal(await page.locator('#ak-evidence input[type="checkbox"]:disabled').count(), 0,
              `${label}: unselecting a clue unlocks the alternatives`);
            await firstClue.check();
            await page.locator(`#ak-options input[value="${wrongOption.id}"]`).check();
            await page.locator("#ak-check").click();
            assert.equal(await page.locator("#ak-feedback").getAttribute("data-wrong"), "true");
            assert.equal(await page.locator("#ak-feedback").innerText(), AKSHIFHA_UI[language].akWrong);
            assert.equal(await page.locator("#ak-result").isVisible(), false);
            assert.equal(await casebookStatus(cake.id).innerText(), AKSHIFHA_UI[language].akUnplayed);
            assert.equal(await readProgress(), null, `${label}: an incorrect check is not a completion`);

            await page.locator(`#ak-options input[value="${cake.solution.optionId}"]`).check();
            await page.locator("#ak-check").click();
            await page.locator("#ak-result").waitFor({ state: "visible" });
            assert.equal(await page.locator("#ak-result-title").innerText(), AKSHIFHA_UI[language].akSolved);
            assert.equal(await page.locator("#ak-explanation").innerText(), cake.explanation[language]);
            assert.equal(await page.locator("#ak-proof li").count(), 2);
            assert.equal(await page.locator("#ak-check").isDisabled(), true);
            assert.equal(await casebookStatus(cake.id).innerText(), AKSHIFHA_UI[language].akStatusSolved);
            assert.deepEqual((await readProgress()).cases[cake.id], {
              completed: true, attempts: 2, hintsUsed: 0, revealed: false,
            }, `${label}: only the completed personal result is stored`);
            await assertNoHorizontalOverflow("solved explanation");

            await page.reload({ waitUntil: NAVIGATION_READY_EVENT });
            await page.locator("#ak-game").waitFor({ state: "visible" });
            assert.equal(await casebookStatus(cake.id).innerText(), AKSHIFHA_UI[language].akStatusSolved,
              `${label}: the casebook persists across reload`);
            const otherLanguage = language === "en" ? "ar" : "en";
            await page.locator('.language-route-link').click();
            await page.waitForURL((url) => url.pathname === paths[otherLanguage]
              && url.searchParams.get("case") === cake.id && url.searchParams.get("mode") === "practice");
            await page.locator("#ak-game").waitFor({ state: "visible" });
            assert.equal(await page.locator("html").getAttribute("lang"), otherLanguage);
            assert.equal(await page.locator("html").getAttribute("dir"), otherLanguage === "ar" ? "rtl" : "ltr");
            assert.equal(await page.locator("#ak-case-title").innerText(), cake.title[otherLanguage],
              `${label}: changing language preserves the exact case`);
            assert.equal(await casebookStatus(cake.id).innerText(), AKSHIFHA_UI[otherLanguage].akStatusSolved);
            assert.equal(await page.locator('.primary-navigation [data-nav="games"]').getAttribute("href"),
              otherLanguage === "ar" ? "/ar/play/" : "/play");
            assert.equal(await page.locator('a[data-i18n="akPrivacy"]').getAttribute("href"),
              otherLanguage === "ar" ? "/ar/privacy/" : "/privacy");
            await assertNoHorizontalOverflow("language switch");

            await page.locator(`#ak-case-list [data-case-id="${revealCase.id}"]`).click();
            assert.equal(await page.locator("#ak-case-title").innerText(), revealCase.title[otherLanguage]);
            await page.locator("#ak-reveal").click();
            await page.locator("#ak-reveal-confirm").waitFor({ state: "visible" });
            await page.locator("#ak-reveal-no").click();
            assert.equal(await page.locator("#ak-reveal-confirm").isVisible(), false);
            assert.equal(await page.locator("#ak-result").isVisible(), false, `${label}: cancel does not reveal`);
            await page.locator("#ak-reveal").click();
            await page.locator("#ak-reveal-yes").click();
            await page.locator("#ak-result").waitFor({ state: "visible" });
            assert.equal(await page.locator("#ak-result-title").innerText(), AKSHIFHA_UI[otherLanguage].akRevealed);
            assert.equal(await page.locator("#ak-explanation").innerText(), revealCase.explanation[otherLanguage]);
            const progress = await readProgress();
            assert.deepEqual(progress.cases[revealCase.id], {
              completed: true, attempts: 0, hintsUsed: 0, revealed: true,
            }, `${label}: revealing is stored separately from solving`);
            assert.equal(progress.cases[cake.id].revealed, false, `${label}: another case cannot overwrite the solved result`);
            assert.equal(Object.keys(progress.cases).length, 2);
            await assertNoHorizontalOverflow("revealed explanation");
            await page.reload({ waitUntil: NAVIGATION_READY_EVENT });
            await page.locator("#ak-game").waitFor({ state: "visible" });
            assert.equal(await casebookStatus(revealCase.id).innerText(), AKSHIFHA_UI[otherLanguage].akStatusRevealed,
              `${label}: revealed status also persists across reload`);
            assertNoPageErrors();
            assert.deepEqual(consoleErrors, [], `${label}: unexpected console errors:\n${consoleErrors.join("\n")}`);
          } finally {
            await context.close();
          }
        }
      }
    });

    await runTest("Battle button keeps a click while the page labels it again", async () => {
      // The page applies its copy again when it finishes loading and whenever
      // its window regains focus. It used to rebuild the icon and label inside
      // the Battle button each time; when that happened between a mouse press
      // and its release the pressed element was gone, the browser sent no
      // click, and the button did nothing. On a busy machine that now and then
      // stalled the Battle invite test below at its first step.
      const context = await createContext(browser, {
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      await setCurrentDeniedConsent(context);
      const page = await context.newPage();
      const assertNoPageErrors = trackPageErrors(page);
      try {
        await page.goto(`${baseUrl}/mind-lab`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator("#battleNavBtn .nav-action-label").waitFor({ state: "visible" });
        // Make the page label the button again, as it does when its window
        // regains focus, and compare everything a mouse press could be on.
        // Safari also drops the click when only the text inside the pressed
        // element is replaced, so the text is compared too.
        await page.evaluate(() => {
          const button = document.querySelector("#battleNavBtn");
          const contents = () => {
            const walker = document.createTreeWalker(button);
            const nodes = [];
            while (walker.nextNode()) nodes.push(walker.currentNode);
            return nodes;
          };
          const before = contents();
          new MutationObserver((records, observer) => {
            observer.disconnect();
            const after = contents();
            window.__battleContentsKept = before.length > 0 && before.length === after.length
              && before.every((node, index) => node === after[index]);
          }).observe(button, { attributes: true, childList: true, subtree: true });
          window.dispatchEvent(new Event("focus"));
        });
        await page.waitForFunction(() => typeof window.__battleContentsKept === "boolean");
        assert.equal(await page.evaluate(() => window.__battleContentsKept), true,
          "labelling the Battle button again replaced its icon or label; a click in progress would be lost");

        // The same with a real, slow click: the press starts the account check
        // and the label is applied again before the release.
        await page.evaluate(() => {
          document.querySelector("#battleNavBtn").addEventListener("mousedown", () => {
            window.dispatchEvent(new Event("focus"));
          }, { once: true });
        });
        await page.locator("#battleNavBtn").click({ delay: 300 });
        await page.locator("#battleNameInput").waitFor({ state: "visible" });
        assertNoPageErrors();
      } finally {
        await context.close();
      }
    });

    await runTest("Battle query invite joins a second player and starts the same question", async () => {
      const battle = {
        code: "SCI7X2KQ",
        hostId: "host-token",
        creates: [],
      };
      const context = await createContext(browser, {
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      }, { battle });
      await installBattleSocketMock(context, battle);
      const host = await context.newPage();
      const guest = await context.newPage();
      const assertHostErrors = trackPageErrors(host);
      const assertGuestErrors = trackPageErrors(guest);
      try {
        await host.goto(`${baseUrl}/mind-lab`, { waitUntil: NAVIGATION_READY_EVENT });
        await host.locator("#battleNavBtn").click();
        await host.locator("#battleNameInput").waitFor({ state: "visible" });
        await host.locator("#battleNameInput").fill("Host");
        await host.locator("#battleCatSelect").selectOption("math");
        await host.locator("#battleCreateBtn").click();
        await host.locator("#battleShareBtn").waitFor({ state: "visible" });
        assert.deepEqual(battle.creates, [{ category: "math", difficulty: "all", questionCount: 10 }]);
        await host.locator("#battleStartBtn").waitFor({ state: "visible" });
        assert.equal(await host.locator("#battleStartBtn").isDisabled(), true);
        assert.match(await host.locator(".battle-waiting-msg").innerText(), /Invite one friend/u);

        await host.locator("#battleShareBtn").click();
        await host.waitForFunction(() => typeof window.__battleCopiedText === "string");
        const copiedText = await host.evaluate(() => window.__battleCopiedText);
        const inviteText = copiedText.split("\n").find((value) => value.startsWith("http"));
        assert(inviteText, `Battle invite clipboard payload did not contain a URL: ${copiedText}`);
        const inviteUrl = new URL(inviteText);
        assert.equal(inviteUrl.origin, new URL(baseUrl).origin);
        assert.equal(inviteUrl.pathname, "/mind-lab");
        assert.equal(inviteUrl.searchParams.get("battle"), battle.code);
        assert.equal(inviteUrl.hash, "");

        await guest.goto(inviteUrl.href, { waitUntil: NAVIGATION_READY_EVENT });
        await guest.locator("#battleCodeInput").waitFor({ state: "visible" });
        assert.equal(await guest.locator("#battleCodeInput").inputValue(), battle.code);
        // The form places the cursor in the room code field on the frame after
        // it renders, which is before the browser first shows it to a person.
        // Automation can type ahead of that frame: the cursor then moves while
        // the name is being typed, the name lands in the code field, and Join
        // asks for a name instead of joining (the Firefox release-check failure
        // of 2026-11-20). Start typing only once the form has taken focus.
        await guest.waitForFunction(() => document.activeElement?.id === "battleCodeInput");
        await guest.locator("#battleNameInput").fill("Guest");
        assert.equal(await guest.locator("#battleNameInput").inputValue(), "Guest");
        assert.equal(await guest.locator("#battleCodeInput").inputValue(), battle.code,
          "typing a name must not change the invited room code");
        await guest.locator("#battleJoinBtn").click();
        await guest.waitForFunction(() => document.querySelector("#battleJoinBtn")?.disabled === true);
        assert.equal(await guest.locator("#battleJoinBtn").isDisabled(), true);
        assert.equal(await guest.locator("#battleJoinBtn").getAttribute('aria-busy'), 'true');
        await guest.evaluate(() => window.__releaseBattleJoinAck());
        await guest.locator("#battleShareBtn").waitFor({ state: "visible" });
        await host.locator(".battle-player-row").filter({ hasText: "Guest" }).waitFor({ state: "visible" });
        await host.waitForFunction(() => document.querySelector("#battleStartBtn")?.disabled === false);
        assert.equal(await host.locator("#battleStartBtn").isDisabled(), false);
        await host.locator("#battleStartBtn").click();

        for (const page of [host, guest]) {
          await page.locator("#battleOptions").waitFor({ state: "visible" });
          assert.equal(await page.locator("#battleOptions .battle-option-btn").count(), 4);
          assert.match(await page.locator(".battle-player-count").innerText(), /2 players/u);
          const socketUrl = await page.evaluate(() => window.__battleSocketUrls?.[0]);
          assert(socketUrl, "Battle did not open a WebSocket");
          const socket = new URL(socketUrl);
          assert.equal(socket.pathname, "/ws/battle");
          assert.equal(socket.searchParams.get("code"), battle.code);
        }
        assertHostErrors();
        assertGuestErrors();
      } finally {
        await context.close();
      }
    });

    await runTest("service worker cold-offline shell and direct game entry", async () => {
      const scienceDataPath = artifactManifest?.fingerprints?.['/data/science.json'] || '/data/science.json';
      const context = await createContext(browser, {
        viewport: { width: 1024, height: 720 },
        serviceWorkers: "allow",
      });
      await setCurrentDeniedConsent(context);
      const page = await context.newPage();
      const assertNoPageErrors = trackPageErrors(page);
      const coldRequests = [];
      context.on('request', (request) => coldRequests.push(new URL(request.url()).pathname));
      try {
        await page.goto(`${baseUrl}/chess`, { waitUntil: NAVIGATION_READY_EVENT });
        const activeWorkerScriptUrl = await page.evaluate(async () => {
          if (!("serviceWorker" in navigator)) return null;
          return Promise.race([
            navigator.serviceWorker.ready.then((registration) => (
              registration.active?.scriptURL ?? null
            )),
            new Promise((_, reject) => {
              setTimeout(() => reject(new Error("service worker activation timed out")), 60_000);
            }),
          ]);
        });
        assert.match(activeWorkerScriptUrl, /\/sw\.js$/u);
        const controllerScriptUrlHandle = await page.waitForFunction(() => {
          const controller = navigator.serviceWorker.controller;
          return controller?.state === "activated" && controller.scriptURL;
        }, undefined, { timeout: 60_000 });
        const claimedControllerScriptUrl = await controllerScriptUrlHandle.jsonValue();
        await controllerScriptUrlHandle.dispose();
        assert.match(claimedControllerScriptUrl, /\/sw\.js$/u);
        assert.deepEqual(await page.evaluate(async (paths) => (
          Promise.all(paths.map(async (path) => Boolean(await caches.match(path))))
        ), ['/science', '/ar/privacy/', '/akshifha', '/offline']), [false, false, false, true]);
        assert.deepEqual(coldRequests.filter((pathname) => (
          pathname.startsWith('/data/') || /^\/akshifha(?:[./]|$)/u.test(pathname)
        )), [], 'opening Chess must not prefetch unrelated games or question data');

        // The first document arrives before service-worker control. Visit the
        // selected routes after activation so the demand cache can save their
        // document, runtime, and data. Never warm unrelated routes at install.
        await page.goto(`${baseUrl}/chess?cache_visit=1`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator('#chessBoard').waitFor({ state: 'visible' });
        await page.waitForLoadState('networkidle');
        await page.goto(`${baseUrl}/science`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.waitForFunction(() => document.querySelectorAll('#cardGrid .riddle-card').length === 20);
        await page.waitForLoadState('networkidle');
        await page.goto(`${baseUrl}/ar/privacy/`, { waitUntil: NAVIGATION_READY_EVENT });
        await page.locator('h1').waitFor();
        await page.waitForLoadState('networkidle');
        assert.deepEqual(await page.evaluate(async (paths) => (
          Promise.all(paths.map(async (path) => Boolean(await caches.match(path))))
        ), ['/chess', '/science', scienceDataPath, '/ar/privacy/', '/offline']), [true, true, true, true, true]);

        // Playwright's Firefox offline toggle rejects top-level navigation
        // before an active service worker can answer it. Dropping the local
        // origin connection instead creates the same network failure inside
        // the service-worker fetch path consistently in all three engines.
        server.setSimulatedNetworkFailure(true);
        const chessNavigation = await page.goto(`${baseUrl}/chess?offline_probe=1`, {
          waitUntil: "commit",
          timeout: 60_000,
        });
        assert(chessNavigation, "offline Chess navigation returned no response");
        assert.equal(chessNavigation.fromServiceWorker(), true);
        await page.locator('h1[data-i18n="chessTitle"]').waitFor();
        assert.match(await page.locator('h1[data-i18n="chessTitle"]').innerText(), /Chess/u);
        await page.goto(`${baseUrl}/science?offline_probe=1`, {
          waitUntil: "commit",
          timeout: 60_000,
        });
        await page.locator("h1").waitFor();
        assert.match(await page.locator("h1").innerText(), /Science/u);
        await page.goto(`${baseUrl}/ar/privacy/?offline_probe=1`, {
          waitUntil: "commit",
          timeout: 30_000,
        });
        assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
        assert.equal(await page.locator("html").getAttribute("lang"), "ar");
        await page.goto(`${baseUrl}/definitely-not-cached/?offline_probe=1`, {
          waitUntil: "commit",
          timeout: 60_000,
        });
        assert.match(await page.title(), /^Offline \| Riddle Arabia$/u);
        assert.match(await page.locator("h1").innerText(), /offline/u);
        // WebKit surfaces the intentionally dropped origin connections as
        // page errors even though the service worker returned the asserted
        // cached documents. Ignore only those exact transport diagnostics.
        assertNoPageErrors(BROWSER_ENGINE === "webkit" ? [
          /^TypeError: Load failed$/u,
          /^\/localhost:\d+\/.+(?:\.|due to access control checks\.)$/u,
        ] : []);
      } finally {
        server.setSimulatedNetworkFailure(false);
        await context.close();
      }
    });

    console.log(`Browser regression passed: ${completedSuites} suites on ${BROWSER_ENGINE}.`);
  } finally {
    await browser.close();
    await server.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(`\nBrowser regression failed${failedSuite ? ` in suite: ${failedSuite}` : ""}`);
  console.error(error?.stack || error);
  for (const [label, value] of [["Actual", error?.actual], ["Expected", error?.expected]]) {
    if (value === undefined) continue;
    try {
      console.error(`${label}:\n${JSON.stringify(value, null, 2)}`);
    } catch {
      console.error(`${label}:\n${String(value)}`);
    }
  }
  process.exitCode = 1;
  try {
    await recordFailure(error);
  } catch (reportError) {
    console.error(`Could not record the browser failure: ${reportError?.message || reportError}`);
  }
}
