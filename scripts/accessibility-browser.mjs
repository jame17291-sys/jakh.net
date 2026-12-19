import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";

import { startBrowserSite } from "./local-browser-site.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SITE_ROOT = resolve(process.env.JAKH_SITE_ROOT || REPOSITORY_ROOT);
const SITE_MANIFEST_PATH = process.env.JAKH_SITE_MANIFEST
  ? resolve(process.env.JAKH_SITE_MANIFEST)
  : null;
const ACCESSIBILITY_SHUFFLE_ITEMS = JSON.parse(
  readFileSync(resolve(REPOSITORY_ROOT, "data/science.json"), "utf8"),
).slice(0, 10).map((card) => ({ slug: "science", id: card.id }));
const SHUFFLE_STATES = Object.freeze({
  revealed: { v: 1, level: "mixed", position: 0, revealed: true, items: ACCESSIBILITY_SHUFFLE_ITEMS.map((item) => ({ ...item, result: null })) },
  finished: { v: 1, level: "mixed", position: 10, revealed: false, items: ACCESSIBILITY_SHUFFLE_ITEMS.map((item, index) => ({ ...item, result: ["knew", "missed", "skipped"][index % 3] })) },
});
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];
const CONTENT_STUDIO_CATALOG = Object.freeze({
  categories: [{
    slug: "science",
    assetPath: "/data/science.0123456789abcdef.json",
    title: { en: "Science", ar: "العلوم" },
    count: 2,
  }],
});
const CONTENT_STUDIO_CARDS = Object.freeze([
  {
    id: "science-a11y-001",
    difficulty: "medium",
    subcategory: { en: "Atmosphere", ar: "الغلاف الجوي" },
    question: {
      en: "Which gas makes up most of Earth's atmosphere?",
      ar: "أي غاز يشكل معظم الغلاف الجوي للأرض؟",
    },
    answer: { en: "Nitrogen", ar: "النيتروجين" },
    explanation: {
      en: "Nitrogen accounts for roughly 78% of Earth's atmosphere.",
      ar: "يشكل النيتروجين نحو 78٪ من الغلاف الجوي للأرض.",
    },
  },
  {
    id: "science-a11y-002",
    difficulty: "easy",
    subcategory: { en: "Energy", ar: "الطاقة" },
    question: {
      en: "What type of energy is stored in a charged battery?",
      ar: "ما نوع الطاقة المخزنة في بطارية مشحونة؟",
    },
    answer: { en: "Chemical energy", ar: "الطاقة الكيميائية" },
    explanation: {
      en: "A battery stores energy chemically and converts it to electricity when used.",
      ar: "تخزن البطارية الطاقة كيميائيًا وتحولها إلى كهرباء عند الاستخدام.",
    },
  },
]);
const CONTENT_STUDIO_EDITS = Object.freeze([
  {
    questionId: "science-a11y-001",
    categorySlug: "science",
    draft: {
      question: {
        en: "Which gas makes up most of Earth's atmosphere?",
        ar: "أي غاز يشكل معظم الغلاف الجوي للأرض؟",
      },
      answer: { en: "Nitrogen", ar: "النيتروجين" },
      explanation: {
        en: "Nitrogen accounts for roughly 78% of Earth's atmosphere.",
        ar: "يشكل النيتروجين نحو 78٪ من الغلاف الجوي للأرض.",
      },
      sources: [{
        title: "Earth's atmosphere",
        publisher: "NASA",
        url: "https://science.nasa.gov/earth/facts/",
      }],
    },
    workflowStatus: "PUBLISHED",
    version: 3,
    publishedVersion: 3,
    hasPublishedVersion: true,
    editorUsername: "AccessibilityOwner",
    reviewerUsername: "AccessibilityOwner",
    createdAt: "2026-08-01T08:00:00.000Z",
    updatedAt: "2026-08-03T08:00:00.000Z",
    publishedAt: "2026-08-03T08:00:00.000Z",
  },
  {
    questionId: "science-a11y-002",
    categorySlug: "science",
    draft: {
      question: {
        en: "What type of energy is stored in a charged battery?",
        ar: "ما نوع الطاقة المخزنة في بطارية مشحونة؟",
      },
      answer: { en: "Chemical energy", ar: "الطاقة الكيميائية" },
      explanation: {
        en: "A battery stores energy chemically and converts it to electricity when used.",
        ar: "تخزن البطارية الطاقة كيميائيًا وتحولها إلى كهرباء عند الاستخدام.",
      },
      sources: [{
        title: "Energy storage",
        publisher: "U.S. Department of Energy",
        url: "https://www.energy.gov/energystorage",
      }],
    },
    workflowStatus: "IN_REVIEW",
    version: 2,
    publishedVersion: null,
    hasPublishedVersion: false,
    editorUsername: "AccessibilityOwner",
    reviewerUsername: null,
    createdAt: "2026-08-01T08:00:00.000Z",
    updatedAt: "2026-08-02T08:00:00.000Z",
    publishedAt: null,
  },
]);
const CONTENT_STUDIO_REVISIONS = Object.freeze([
  {
    id: "a11y-revision-001",
    questionId: "science-a11y-001",
    categorySlug: "science",
    version: 3,
    action: "PUBLISHED",
    snapshot: CONTENT_STUDIO_EDITS[0].draft,
    actorUsername: "AccessibilityOwner",
    createdAt: "2026-08-03T08:00:00.000Z",
  },
]);
const ROUTES = [
  ["English home", "/"],
  ["Arabic home", "/ar/"],
  ["English topic index", "/mind-lab"],
  ["Arabic topic index", "/ar/mind-lab/"],
  ["English collections", "/collections"],
  ["Arabic collections", "/ar/collections/"],
  ["English short riddles", "/riddles"],
  ["Arabic short riddles", "/ar/alghaz/"],
  ["English Shuffle Challenge", "/daily"],
  ["Arabic Shuffle Challenge", "/ar/daily/"],
  ["English quiz", "/science"],
  ["Arabic quiz", "/ar/topics/science/"],
  ["game hub", "/play"],
  ["English Most Likely To", "/most-likely-to"],
  ["Arabic Most Likely To", "/ar/games/most-likely-to/"],
  ["English friendship quiz", "/how-well-do-you-know-me"],
  ["Arabic friendship quiz", "/ar/games/how-well-do-you-know-me/"],
  ["English Secret Word Impostor", "/secret-word-impostor"],
  ["Arabic Secret Word Impostor", "/ar/games/secret-word-impostor/"],
  ["English Panic Mode", "/panic-mode"],
  ["Arabic Panic Mode", "/ar/games/panic-mode/"],
  ["English Friendship Court", "/friendship-court"],
  ["Arabic Friendship Court", "/ar/games/friendship-court/"],
  ["English Brain Games guide", "/brain-games"],
  ["Arabic Brain Games guide", "/ar/alab-al-dimagh/"],
  ["English Quick Crossword", "/mini-crossword"],
  ["Arabic Quick Crossword", "/ar/games/mini-crossword/"],
  ["English bonus puzzles", "/bonus-puzzles"],
  ["Arabic bonus puzzles", "/ar/games/bonus-puzzles/"],
  ["privacy center", "/privacy"],
  ["Arabic privacy center", "/ar/privacy/"],
  ["admin", "/admin"],
  ["Go game", "/go"],
  ["Triple Match game", "/triple-match"],
  ["Alliances game", "/alliances"],
  ["Chess game", "/chess"],
  ["Code Breaker game", "/code-breaker"],
  ["Reversi game", "/reversi"],
  ["Spy Words game", "/spy-words"],
  ["Island Traders game", "/island-traders"],
  ["Backgammon game", "/backgammon"],
  ["Fireworks game", "/fireworks"],
  ["offline fallback", "/offline"],
];

// Views that only a guest, a guest shown the sign-up note, or a member who has
// just signed in can see. The main route list is audited as a returning member.
const GATE_STATES = [
  ["guest open game", "/chess", { guest: true }, "#chessBoard"],
  ["guest Arabic party game", "/ar/games/most-likely-to/", { guest: true }, "#party-app"],
  ["guest kids activity", "/kids-riddles/activities/kids-3-4-logic-01/", { guest: true }, ".kids-detail-layout"],
  ["guest sign-up note", "/chess", { guest: true, saveNote: true }, 'aside#raSaveNote[data-gate="save"]'],
  ["guest Arabic sign-up note", "/ar/games/chess/", { guest: true, saveNote: true }, 'aside#raSaveNote[data-gate="save"]'],
  ["guest locked levels", "/riddles", { guest: true }, 'section.ra-gate[data-gate="levels"]'],
  ["guest Arabic locked levels", "/ar/alghaz/", { guest: true }, 'section.ra-gate[data-gate="levels"]'],
  ["guest topic levels", "/science", { guest: true }, "#raLevelsGate"],
  ["guest level prompt", "/science", { guest: true, pickLevel: "hard" }, "dialog#raGateDialog[open]"],
  ["guest Arabic level prompt", "/ar/topics/science/", { guest: true, pickLevel: "hard" }, "dialog#raGateDialog[open]"],
  ["member welcome and home streak", "/", { welcome: true, streak: 4 }, ".ra-welcome"],
  ["member Arabic welcome and home streak", "/ar/", { welcome: true, streak: 4 }, ".ra-welcome"],
];
const GATE_VIEWPORTS = [
  ["phone", { viewport: { width: 360, height: 740 } }],
  ["desktop", { viewport: { width: 1280, height: 800 } }],
  ["forced colors", { viewport: { width: 1280, height: 800 }, forcedColors: "active", reducedMotion: "reduce" }],
];

async function configureContext(context, { shuffleState = "", ownerAdmin = false, guest = false, welcome = false, streak = 0 } = {}) {
  await context.addInitScript(({ shuffleRound, guest, welcome, streak }) => {
    const now = new Date();
    if (welcome) sessionStorage.setItem("ra-welcome", "1");
    if (streak) {
      const pad = (value) => String(value).padStart(2, "0");
      localStorage.setItem("ra-shuffle-streak-v1", JSON.stringify({ v: 1, last: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, count: streak }));
    }
    localStorage.setItem("jakh-consent-v1", JSON.stringify({
      version: 2,
      noticeVersion: "2026-08-01",
      analytics: false,
      updatedAt: new Date(0).toISOString(),
      source: "accessibility-browser",
    }));
    localStorage.setItem("ra-member", guest ? "0" : "1");
    if (shuffleRound) localStorage.setItem("ra-shuffle-round-v1", JSON.stringify(shuffleRound));
  }, { shuffleRound: SHUFFLE_STATES[shuffleState] || null, guest, welcome, streak });
  if (ownerAdmin) {
    await context.route(/\/data\/catalog(?:\.[a-f0-9]{16})?\.json(?:\?.*)?$/u, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(CONTENT_STUDIO_CATALOG),
      });
    });
    await context.route(/\/data\/science(?:\.[a-f0-9]{16})?\.json(?:\?.*)?$/u, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(CONTENT_STUDIO_CARDS),
      });
    });
  }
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
    const fulfillJson = (body, status = 200) => route.fulfill({
      status,
      contentType: "application/json",
      headers,
      body: JSON.stringify(body),
    });
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    if (path === "/api/health") {
      await fulfillJson({
        ok: true,
        schema: "11",
        targetSchema: "11",
        features: { registration: true, accountRecovery: true, accountDeletion: true, contentStudio: true, adminMfa: true, agentKeys: true, timedSuspensions: true },
      });
      return;
    }
    if (ownerAdmin && path === "/api/user/profile") {
      await fulfillJson({
        id: "owner-a11y",
        username: "AccessibilityOwner",
        email: "owner@example.test",
        role: "OWNER",
        avatar: "🛡️",
      });
      return;
    }
    // These audits cover the workspace after the owner has verified MFA.
    // Authentication enforcement is exercised by the API integration tests.
    if (ownerAdmin && request.method() === "GET" && path === "/api/user/security") {
      await fulfillJson({ required: true, enabled: true, verified: true, recoveryCodesRemaining: 10 });
      return;
    }
    if (ownerAdmin && path === "/api/admin/overview") {
      await fulfillJson({
        metrics: {
          users: 12,
          administrators: 2,
          activeSessions: 4,
          solved: 350,
          pendingSuggestions: 1,
          suspendedUsers: 1,
        },
        permissions: { canViewEmail: true },
        editorialAvailable: true,
        editorial: { drafts: 0, inReview: 1, publishedOverrides: 1 },
        recentEdits: CONTENT_STUDIO_EDITS,
        recentUsers: [{
          id: "member-a11y",
          username: "MemberOne",
          email: "member@example.test",
          role: "USER",
          createdAt: "2026-08-01T08:00:00.000Z",
        }],
        recentSuggestions: [{
          id: "suggestion-a11y",
          text: "Add a geography challenge.",
          email: "reader@example.test",
          status: "new",
          createdAt: "2026-08-01T09:00:00.000Z",
        }],
      });
      return;
    }
    if (ownerAdmin && path === "/api/admin/security") {
      await fulfillJson({ stepUp: { expiresAt: null } });
      return;
    }
    if (ownerAdmin && path === "/api/admin/content") {
      await fulfillJson({ edits: CONTENT_STUDIO_EDITS, nextOffset: null });
      return;
    }
    if (ownerAdmin && path === "/api/admin/content/science-a11y-001/revisions") {
      await fulfillJson({ revisions: CONTENT_STUDIO_REVISIONS });
      return;
    }
    if (ownerAdmin && path === "/api/admin/users") {
      await fulfillJson({
        users: [
          {
            id: "owner-a11y",
            username: "AccessibilityOwner",
            email: "owner@example.test",
            role: "OWNER",
            isBanned: false,
            createdAt: "2026-07-01T08:00:00.000Z",
            lastLoginAt: "2026-08-01T10:00:00.000Z",
          },
          {
            id: "member-a11y",
            username: "MemberOne",
            email: "member@example.test",
            role: "USER",
            isBanned: false,
            createdAt: "2026-08-01T08:00:00.000Z",
            lastLoginAt: "2026-08-01T09:30:00.000Z",
          },
        ],
        nextOffset: null,
        permissions: { canViewEmail: true },
      });
      return;
    }
    if (ownerAdmin && path === "/api/admin/suggestions") {
      await fulfillJson({
        suggestions: [{
          id: "suggestion-a11y",
          text: "Add a geography challenge.",
          email: "reader@example.test",
          status: "new",
          createdAt: "2026-08-01T09:00:00.000Z",
        }],
        nextOffset: null,
        permissions: { canViewEmail: true },
      });
      return;
    }
    if (ownerAdmin && path === "/api/admin/audit") {
      await fulfillJson({
        events: [{
          id: "audit-a11y",
          actorUsername: "AccessibilityOwner",
          action: "suggestion.status_changed",
          targetType: "suggestion",
          targetId: "suggestion-a11y",
          detail: JSON.stringify({ from: "new", to: "reviewed" }),
          createdAt: "2026-08-01T10:30:00.000Z",
        }],
      });
      return;
    }
    if (path === "/api/auth/session") {
      // Audited as a returning member so games and every level are on the page,
      // except in the guest states.
      await fulfillJson({ authenticated: !guest });
      return;
    }
    await fulfillJson({ error: "Not found", code: "NOT_FOUND" }, 404);
  });
}

function formatViolations(label, violations) {
  return violations.map((violation) => {
    const nodes = violation.nodes.slice(0, 5).map((node) => {
      const target = node.target.join(" ");
      return `    ${target}: ${node.failureSummary || node.html}`;
    }).join("\n");
    return `  [${violation.impact || "unknown"}] ${violation.id} — ${violation.help}\n${nodes}`;
  }).join("\n");
}

async function auditRoute(context, baseUrl, label, route, { readySelector = "", pickLevel = "", alsoVisible = "", saveNote = false } = {}) {
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    const response = await page.goto(`${baseUrl}${route}`, { waitUntil: "domcontentloaded" });
    assert.equal(response?.status(), 200, `${label} returned ${response?.status()}`);
    await page.locator("body").waitFor({ state: "visible" });
    if (pickLevel) {
      await page.locator("#raLevelsGate").waitFor({ state: "visible" });
      // On phones the picker sits in a closed filter drawer, so set it directly.
      await page.locator("#difficultySelect").evaluate((select, level) => {
        select.value = level;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }, pickLevel);
    }
    if (saveNote) {
      // The note normally follows a while of play; open it directly for the audit.
      await page.waitForFunction(() => typeof window.raGate?.offerSave === "function");
      await page.evaluate(() => window.raGate.offerSave());
    }
    if (readySelector) await page.locator(readySelector).first().waitFor({ state: "visible" });
    else if (/\/(?:ar\/)?daily\/?$/u.test(route)) await page.locator('.shuffle-setup [data-shuffle="start"]').waitFor({ state: 'visible' });
    else if (/\/(?:most-likely-to|how-well-do-you-know-me|secret-word-impostor|panic-mode|friendship-court)\/?$/u.test(route)) await page.locator('#party-app[aria-busy="false"] [data-party-action="start"]:enabled, #party-app[aria-busy="false"] [data-party-action="setup"]:enabled').waitFor({ state: 'visible' });
    if (alsoVisible) await page.locator(alsoVisible).first().waitFor({ state: "visible" });
    await page.waitForTimeout(250);
    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    assert.equal(
      results.violations.length,
      0,
      `${label} has WCAG violations:\n${formatViolations(label, results.violations)}`,
    );
    assert.deepEqual(pageErrors, [], `${label} emitted page errors:\n${pageErrors.join("\n")}`);
    return results.passes.length;
  } finally {
    await page.close();
  }
}

async function auditOwnerAdmin(context, baseUrl, lang) {
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const tabFixtures = [
    ["overview", "#metricGrid .metric-card"],
    ["content", "#contentEditorForm"],
    ["people", "#peopleResults .person-card"],
    ["feedback", "#feedbackResults .feedback-card"],
    ["audit", "#auditResults .audit-item"],
    ["security", "#stepUpPill"],
  ];
  let passes = 0;
  try {
    const response = await page.goto(`${baseUrl}/admin${lang === "ar" ? "?lang=ar" : ""}`, { waitUntil: "domcontentloaded" });
    assert.equal(response?.status(), 200, `OWNER admin ${lang} returned ${response?.status()}`);
    await page.locator("#adminApp").waitFor({ state: "visible" });
    for (const [tab, readySelector] of tabFixtures) {
      await page.locator(`#${tab}Tab`).click();
      await page.locator(`[data-panel="${tab}"]`).waitFor({ state: "visible" });
      if (tab === "content") {
        await page.locator('#contentCategory option[value="science"]').waitFor({ state: "attached" });
        await page.locator("#contentCategory").selectOption("science");
        await page.locator('[data-content-question="science-a11y-001"]').waitFor({ state: "visible" });
        await page.locator('[data-content-question="science-a11y-001"]').click();
        await page.locator(`[data-editor-language="${lang}"]`).click();
        await page.locator("#contentPreviewLanguage").selectOption(lang);
        assert.equal(await page.locator(`[data-editor-language="${lang}"]`).getAttribute("aria-pressed"), "true");
        await page.locator(`#contentQuestion${lang === "ar" ? "Ar" : "En"}`).waitFor({ state: "visible" });
        await page.locator("#contentPreviewCard .content-preview-card").waitFor({ state: "visible" });
        assert.equal(await page.locator("#contentPreviewCard .content-preview-card").getAttribute("lang"), lang);
        assert.equal(await page.locator("#contentPreviewCard .content-preview-card").getAttribute("dir"), lang === "ar" ? "rtl" : "ltr");
        assert.equal(await page.locator('[data-source-field="publisher"]').first().inputValue(), "NASA");
        await page.locator("#contentHistoryButton").click();
        await page.locator("#contentHistoryList .content-revision").waitFor({ state: "visible" });
      }
      await page.locator(readySelector).first().waitFor({ state: "visible" });
      await page.waitForTimeout(75);
      const label = `OWNER admin ${lang.toUpperCase()} ${tab}`;
      const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      assert.equal(
        results.violations.length,
        0,
        `${label} has WCAG violations:\n${formatViolations(label, results.violations)}`,
      );
      passes += results.passes.length;
      console.log(`PASS axe state: ${label}`);
    }
    if (lang === "ar") {
      const computed = await page.evaluate(() => {
        const eyebrow = document.querySelector(".eyebrow");
        return {
          lang: document.documentElement.lang,
          direction: getComputedStyle(document.documentElement).direction,
          fontFamily: getComputedStyle(document.body).fontFamily,
          letterSpacing: eyebrow ? getComputedStyle(eyebrow).letterSpacing : "missing",
          textTransform: eyebrow ? getComputedStyle(eyebrow).textTransform : "missing",
        };
      });
      assert.equal(computed.lang, "ar");
      assert.equal(computed.direction, "rtl");
      assert.match(computed.fontFamily, /Noto Sans Arabic/u);
      assert.ok(["normal", "0px"].includes(computed.letterSpacing), `Arabic tracking is ${computed.letterSpacing}`);
      assert.equal(computed.textTransform, "none");
      console.log("PASS computed Arabic admin typography");
    }
    assert.deepEqual(pageErrors, [], `OWNER admin ${lang} emitted page errors:\n${pageErrors.join("\n")}`);
    return { passes, tabCount: tabFixtures.length };
  } finally {
    await page.close();
  }
}

async function verifyReflow(context, baseUrl, label, route, { readySelector = "" } = {}) {
  const page = await context.newPage();
  try {
    await page.goto(`${baseUrl}${route}`, { waitUntil: "domcontentloaded" });
    await page.locator("body").waitFor({ state: "visible" });
    if (readySelector) await page.locator(readySelector).first().waitFor({ state: "visible" });
    else if (/\/(?:ar\/)?daily\/?$/u.test(route)) await page.locator('.shuffle-setup [data-shuffle="start"]').waitFor({ state: 'visible' });
    else if (/\/(?:most-likely-to|how-well-do-you-know-me|secret-word-impostor|panic-mode|friendship-court)\/?$/u.test(route)) await page.locator('#party-app[aria-busy="false"] [data-party-action="start"]:enabled, #party-app[aria-busy="false"] [data-party-action="setup"]:enabled').waitFor({ state: 'visible' });
    await page.waitForTimeout(100);
    const overflow = await page.evaluate(() => {
      const viewportWidth = document.documentElement.clientWidth;
      const hasIntentionalHorizontalScroller = (element) => {
        for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
          const overflowX = getComputedStyle(parent).overflowX;
          if (["auto", "scroll"].includes(overflowX) && parent.scrollWidth > parent.clientWidth + 1) return true;
        }
        return false;
      };
      const documentProblems = document.documentElement.scrollWidth > viewportWidth + 1
        ? [{
            selector: "document",
            rect: {
              width: document.documentElement.scrollWidth,
              viewportWidth,
            },
          }]
        : [];
      const elementProblems = [...document.querySelectorAll("body *")]
        .filter((element) => {
          const style = getComputedStyle(element);
          if (style.display === "none" || style.visibility === "hidden" || style.position === "fixed") return false;
          const rect = element.getBoundingClientRect();
          return rect.width > 0
            && (rect.left < -1 || rect.right > viewportWidth + 1)
            && !hasIntentionalHorizontalScroller(element);
        })
        .slice(0, 10)
        .map((element) => ({ selector: element.id ? `#${element.id}` : element.className || element.tagName, rect: element.getBoundingClientRect().toJSON() }));
      return [...documentProblems, ...elementProblems].slice(0, 10);
    });
    assert.deepEqual(overflow, [], `${label} overflows at the 200% equivalent viewport:\n${JSON.stringify(overflow, null, 2)}`);
  } finally {
    await page.close();
  }
}

async function main() {
  const server = await startBrowserSite({
    siteRoot: SITE_ROOT,
    manifestPath: SITE_MANIFEST_PATH,
    loopbackHost: "127.0.0.1",
  });
  const { artifactManifest, baseUrl } = server;
  const configuredExecutable = process.env.JAKH_BROWSER_EXECUTABLE;
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const executablePath = configuredExecutable || (existsSync(macChrome) ? macChrome : undefined);
  const browser = await chromium.launch({ headless: true, executablePath });

  try {
    const standardContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await configureContext(standardContext);
    let rulesPassed = 0;
    for (const [label, route] of ROUTES) {
      rulesPassed += await auditRoute(standardContext, baseUrl, label, route);
      console.log(`PASS axe: ${label}`);
    }
    await standardContext.close();

    if (artifactManifest) {
      const response = await fetch(`${baseUrl}/`, { redirect: "error" });
      assert.equal(response.headers.get("x-jakh-site-version"), artifactManifest.buildId);
      assert.match(response.headers.get("content-security-policy") || "", /frame-ancestors 'none'/u);
      console.log(`PASS exact artifact edge identity: ${artifactManifest.buildId}`);
    }

    const forcedColorsContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      forcedColors: "active",
      reducedMotion: "reduce",
    });
    await configureContext(forcedColorsContext);
    for (const [label, route] of ROUTES) {
      rulesPassed += await auditRoute(forcedColorsContext, baseUrl, `${label} (forced colors)`, route);
      console.log(`PASS axe forced colors: ${label}`);
    }
    await forcedColorsContext.close();

    // Halving a 1280×800 CSS viewport exercises the same responsive layout
    // available after 200% browser zoom, including media-query reflow. CSS
    // `zoom: 200%` would only magnify boxes and create false positives because
    // it does not update viewport media queries.
    const zoomContext = await browser.newContext({ viewport: { width: 640, height: 400 } });
    await configureContext(zoomContext);
    for (const [label, route] of ROUTES) {
      await verifyReflow(zoomContext, baseUrl, label, route);
      console.log(`PASS 200% reflow: ${label}`);
    }
    await zoomContext.close();

    for (const [state, label, route, readySelector] of [
      ["revealed", "revealed Shuffle Challenge card", "/daily", ".shuffle-answer-text"],
      ["revealed", "revealed Arabic Shuffle Challenge card", "/ar/daily/", ".shuffle-answer-text"],
      ["finished", "finished Shuffle Challenge round", "/daily", "#shuffleSummaryTitle"],
    ]) {
      const shuffleContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await configureContext(shuffleContext, { shuffleState: state });
      rulesPassed += await auditRoute(shuffleContext, baseUrl, label, route, { readySelector });
      console.log(`PASS axe state: ${label}`);
      await shuffleContext.close();
    }

    for (const [viewportLabel, contextOptions] of GATE_VIEWPORTS) {
      for (const [stateLabel, route, state, readySelector] of GATE_STATES) {
        const gateContext = await browser.newContext(contextOptions);
        await configureContext(gateContext, state);
        const label = `${stateLabel} (${viewportLabel})`;
        // The header sign-up button (guests) or the home welcome-back line (members) must be in the audited view.
        // Kids pages never offer an account, so they carry no sign-up button.
        const alsoVisible = state.guest ? (route.includes("/kids-riddles/") ? "" : "a.ra-signup") : ".ra-home-member";
        rulesPassed += await auditRoute(gateContext, baseUrl, label, route, { readySelector, pickLevel: state.pickLevel, alsoVisible, saveNote: state.saveNote });
        if (viewportLabel === "phone" && !state.pickLevel && !state.saveNote) await verifyReflow(gateContext, baseUrl, label, route, { readySelector });
        console.log(`PASS axe state: ${label}`);
        await gateContext.close();
      }
    }

    const ownerAdminContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await configureContext(ownerAdminContext, { ownerAdmin: true });
    let adminTabFixtures = 0;
    for (const lang of ["en", "ar"]) {
      const result = await auditOwnerAdmin(ownerAdminContext, baseUrl, lang);
      rulesPassed += result.passes;
      adminTabFixtures += result.tabCount;
    }
    await ownerAdminContext.close();

    console.log(`Accessibility browser audit passed: ${ROUTES.length} standard routes, ${ROUTES.length} forced-color routes, ${ROUTES.length} zoom checks, 3 Shuffle Challenge states, ${GATE_STATES.length * GATE_VIEWPORTS.length} guest and member states, ${adminTabFixtures} OWNER-admin tab states, ${rulesPassed} Axe rule passes.`);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
