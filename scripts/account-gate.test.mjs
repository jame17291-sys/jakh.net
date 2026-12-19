// Owner decisions: since 17 Nov 2026 questions above Piece of Cake need a free
// account; since 19 Dec 2026 every game, the Shuffle Challenge and the kids
// area are open to guests, and a skippable note offers an account after play.
// The gate is a browser-side membership prompt; the question bank stays public.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), 'utf8');
const app = read('app.js');
const gate = read('account-gate.js');

function functionSource(name) {
  const start = app.indexOf(`async function ${name}(`) >= 0 ? app.indexOf(`async function ${name}(`) : app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `missing ${name}`);
  return app.slice(start, app.indexOf('\n}', start) + 2);
}

function card(id, difficulty) {
  return { id, difficulty, question: { en: id, ar: id }, answer: { en: 'a', ar: 'a' } };
}

function appContext(extra = {}) {
  const storage = new Map();
  const context = vm.createContext({
    state: { dbUser: null, difficulty: 'all', view: 'all', subcategory: 'all', search: '', sort: 'featured', lang: 'en',
      categoryData: { cards: ['easy', 'medium', 'hard', 'very-advanced', 'easy'].map((level, index) => card(`c${index}`, level)) } },
    safeStorageGet: (_area, key) => storage.get(key) ?? null,
    safeStorageSet: (_area, key, value) => storage.set(key, String(value)),
    window: {},
    ...extra,
  });
  vm.runInContext(['isGuest', 'syncMember', 'getFilteredCards'].map(functionSource).join('\n'), context);
  return { context, storage };
}

test('a guest is shown Piece of Cake cards only; a member is shown every level', () => {
  const { context, storage } = appContext();
  assert.equal(context.isGuest(), true);
  assert.deepEqual([...new Set(context.getFilteredCards().map(item => item.difficulty))], ['easy']);
  context.state.difficulty = 'hard';
  assert.equal(context.getFilteredCards().length, 0, 'a level link cannot reveal harder cards to a guest');
  context.state.difficulty = 'all';
  context.state.dbUser = { id: 'member' };
  assert.equal(context.isGuest(), false);
  assert.equal(context.getFilteredCards().length, 5);
  // A returning member is recognised before the session check answers.
  context.state.dbUser = null;
  storage.set('ra-member', '1');
  assert.equal(context.isGuest(), false);
});

test('a confirmed session updates the membership hint and the page gate', () => {
  const calls = [];
  const { context } = appContext();
  context.window.raGate = { sync: value => calls.push(value) };
  context.state.dbUser = { id: 'member' };
  context.syncMember();
  context.state.dbUser = null;
  context.syncMember();
  assert.deepEqual(calls, [true, false]);
  const session = app.slice(app.indexOf('async function checkCloudSession('), app.indexOf('function isGuest('));
  assert.equal(session.match(/syncMember\(\);/gu)?.length, 3, 'signed-in, signed-out and rejected sessions each sync');
  assert.doesNotMatch(session.slice(session.lastIndexOf('state.dbUser = previousUser')), /syncMember/u, 'an unreachable API never signs a member out of the gate');
  assert.match(app, /state\.dbUser = null;\n\s+syncMember\(\);\n\s+notifyAuthChange\('signed-out'\)/u);
});

test('Quick Fire and Battle start for a guest without a registration prompt', () => {
  for (const name of ['startTimedQuiz', 'openBattleModal']) {
    assert.doesNotMatch(functionSource(name), /isGuest|raGate/u, `${name}: open to guests`);
  }
  assert.match(app, /params\.get\('profile'\) === '1'\) void openAuthModal\(null, params\.has\('signup'\) \? 'register' : 'signin'\)/u);
  assert.match(functionSource('renderRecoveryCodeReceipt'), /const destination = postAuthDestination\(\);\n\s+if \(destination\) return void location\.assign\(destination\);/u,
    'a new member returns to the page that asked them to register');
});

test('every public page that has the shared navigation also loads the gate', () => {
  const pages = execFileSync('git', ['ls-files', '*.html'], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n').filter(Boolean);
  let gated = 0;
  for (const page of pages) {
    const source = read(page);
    if (!source.includes('src="/site-navigation.js"')) continue;
    assert.ok(source.includes('<script defer src="/site-navigation.js"></script><script defer src="/account-gate.js"></script>'), `${page}: loads account-gate.js`);
    gated += 1;
  }
  assert.ok(gated > 1_000, 'the gate covers kids, game, topic and collection pages');
});

test('the gate knows every kind of game, hides only harder cards and stores only a hint and a date', () => {
  for (const selector of ['body[data-page="game"] main', '.mm-wrapper', '#puzzle-stage', '#party-app', '#ak-game', '#shuffleChallenge', '#tvTrivia', '.seo-qa-card.members-only']) {
    assert.ok(gate.includes(selector), `gate knows ${selector}`);
  }
  const style = gate.slice(gate.indexOf('const STYLE'), gate.indexOf('const LOCK_ICON'));
  assert.equal(style.match(/display: none !important/gu).length, 1, 'only harder cards are hidden from guests');
  assert.match(style, /html\.ra-guest \$\{LOCKED_CARDS\} \{ display: none !important; \}/u);
  assert.doesNotMatch(gate, /data-kids-page|ra-trial|TRIAL_KEY/u, 'no play area or kids page is locked');
  const keys = [...gate.matchAll(/(?:local|session)Storage\.(?:get|set)Item\(([A-Z_]+)/gu)].map(match => match[1]);
  assert.deepEqual([...new Set(keys)].sort(), ['CHECKED_KEY', 'HINT_KEY', 'NUDGE_KEY', 'STREAK_KEY', 'WELCOME_KEY']);
  assert.doesNotMatch(gate, /username|email|password|recovery/iu, 'the gate never touches account details');
  assert.match(gate, /credentials: 'include'/u);
  assert.doesNotMatch(gate, /jakh\.net/u);
});

function runGate({ hint = null, kidsPage = false, lang = 'en', path = '/chess', search = '', authForm = false, noHeader = false, nudge = null, storageBlocked = false, analytics = null, home = false, playArea = true, lockedCards = false, session = {}, streak = null } = {}) {
  const store = new Map(hint === null ? [] : [['ra-member', hint]]);
  if (nudge !== null) store.set('ra-save-nudge', nudge);
  if (streak !== null) store.set('ra-shuffle-streak-v1', JSON.stringify(streak));
  const sessionStore = new Map(Object.entries(session));
  const main = [];
  const homeNotes = [];
  const created = [];
  const events = [];
  const listeners = {};
  const body = [];
  const clock = { now: Date.UTC(2026, 11, 19, 9) };
  class FakeDate extends Date { static now() { return clock.now; } }
  const classes = new Set();
  const inserted = [];
  const header = [];
  const replaced = [];
  const make = () => {
    const node = { dataset: {}, className: '', handlers: {}, appended: [], setAttribute() {}, set innerHTML(value) { this.html = value; }, get innerHTML() { return this.html; },
      querySelector: () => ({ append: child => node.appended.push(child) }), addEventListener(type, handler) { node.handlers[type] = handler; }, append: child => node.appended.push(child), remove() { const at = body.indexOf(node); if (at >= 0) body.splice(at, 1); } };
    created.push(node);
    return node;
  };
  const target = { before: node => inserted.push(node), closest: () => null };
  const document = {
    documentElement: { lang, classList: { toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); } } },
    body: { classList: { contains: name => (kidsPage && name === 'kids-page') || (home && name === 'page-home') }, append: node => body.push(node) },
    head: { append() {} },
    scripts: [{ getAttribute: () => '/app.0123456789abcdef.js' }],
    createElement: make,
    querySelector: selector => {
      if (selector.includes('data-site-profile')) return noHeader ? null : { before: node => header.push(node) };
      if (selector === '.language-route-link') return alternate ? { getAttribute: () => alternate } : null;
      if (selector === 'main') return { prepend: node => main.push(node) };
      if (selector === '.ra-illustrated-intro') return home ? { after: node => homeNotes.push(node) } : null;
      if (selector.includes('#shuffleChallenge')) return playArea ? target : null;
      return null;
    },
    querySelectorAll: selector => (selector === 'a.ra-signup' ? header.splice(0).map(() => ({ remove() {} })) : selector === '.seo-qa-card.members-only' && lockedCards ? [target] : []),
    getElementById: id => (id === 'authForm' && authForm ? {} : id === 'raSaveNote' ? body.find(node => node.id === 'raSaveNote') ?? null : null),
    addEventListener(type, handler) { (listeners[type] ||= []).push(handler); },
    removeEventListener(type, handler) { listeners[type] = (listeners[type] || []).filter(item => item !== handler); },
  };
  const window = { addEventListener() {} };
  if (analytics !== null) {
    window.JakhPrivacy = { analyticsAllowed: () => analytics };
    window.gtag = (kind, name, params) => events.push([kind, name, { ...params }]);
  }
  vm.runInNewContext(gate, { document, window, location: { pathname: path, search, hash: '', hostname: 'riddlearabia.com', origin: 'https://riddlearabia.com', replace: target => replaced.push(target) }, URL, URLSearchParams,
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => { if (storageBlocked) throw new Error('blocked'); store.set(key, value); } }, sessionStorage: { getItem: key => sessionStore.get(key) ?? null, setItem: (key, value) => sessionStore.set(key, value), removeItem: key => sessionStore.delete(key) },
    Event: class {}, Date: FakeDate, Number, Object, String, JSON, Math, encodeURIComponent, fetch: () => { throw new Error('app pages confirm the session themselves'); } });
  const act = (count = 1, target = { closest: () => null }) => { for (let i = 0; i < count; i += 1) (listeners.pointerdown || []).slice().forEach(handler => handler({ target })); };
  return { classes, inserted, header, replaced, store, sessionStore, main, homeNotes, created, events, listeners, body, clock, act, api: window.raGate };
}

test('a guest plays every game with no registration panel; kids pages never ask for an account', () => {
  const guest = runGate();
  assert.equal(guest.api.member(), false);
  assert.ok(guest.classes.has('ra-guest'));
  assert.equal(guest.inserted.length, 0, 'no panel takes the place of the game');
  assert.equal(guest.body.length, 0, 'nothing is shown before the guest has played');

  const kids = runGate({ kidsPage: true, path: '/kids-riddles/toolkit/' });
  assert.equal(kids.inserted.length, 0);
  assert.equal(kids.header.length, 0, 'kids pages carry no sign-up button');
  assert.equal(kids.listeners.pointerdown, undefined, 'kids pages never watch for a sign-up moment');
  kids.api.offerSave();
  assert.equal(kids.body.length, 0, 'kids pages never show the sign-up note');

  const member = runGate({ hint: '1' });
  assert.equal(member.api.member(), true);
  assert.equal(member.classes.has('ra-guest'), false);
  member.api.sync(false);
  assert.ok(member.classes.has('ra-guest'));
  assert.equal(member.store.get('ra-member'), '0');
});

test('after a while of play a guest gets one skippable note offering a free account', () => {
  const guest = runGate();
  guest.act(20);
  assert.equal(guest.body.length, 0, 'taps alone are not enough in the first moments');
  guest.clock.now += 46_000;
  guest.act(1);
  assert.equal(guest.body.length, 1);
  const note = guest.body[0];
  assert.equal(note.id, 'raSaveNote');
  assert.equal(note.dataset.gate, 'save');
  assert.match(note.html, /<h2 id="raSaveNoteTitle">Enjoying the game\?<\/h2>/u);
  assert.match(note.html, /save your progress and favourites on any device/u);
  assert.doesNotMatch(note.html, /ra-gate-lock/u, 'the note is an offer, not a lock');
  assert.match(note.html, /href="\/mind-lab\?profile=1&signup=1&next=%2Fchess"/u);
  assert.equal(note.appended.at(-1).textContent, 'Not now');
  note.appended.at(-1).handlers.click();
  assert.equal(guest.body.length, 0, 'Not now closes it');
  guest.act(30);
  assert.equal(guest.body.length, 0, 'shown once per page');
  assert.ok(Number(guest.store.get('ra-save-nudge')) > 20_000, 'only the day it was shown is stored');

  const today = Math.floor(Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()) / 86_400_000);
  const resting = runGate({ nudge: String(today - 1) });
  resting.clock.now += 60_000;
  resting.act(20);
  resting.api.offerSave();
  assert.equal(resting.body.length, 0, 'it stays away for a few days once shown');
  const later = runGate({ nudge: String(today - 3) });
  later.clock.now += 60_000;
  later.act(8);
  assert.equal(later.body.length, 1, 'and comes back after them');

  const arabic = runGate({ lang: 'ar', path: '/ar/games/chess/' });
  arabic.api.offerSave();
  assert.match(arabic.body[0].html, /هل تستمتع باللعب؟/u);
  assert.match(arabic.body[0].html, /href="\/ar\/mind-lab\/\?profile=1&signup=1&next=%2Far%2Fgames%2Fchess%2F"/u);

  const notAGame = runGate({ playArea: false, path: '/riddles' });
  notAGame.clock.now += 60_000;
  notAGame.act(20);
  assert.equal(notAGame.body.length, 0, 'only game pages watch for play');

  const member = runGate({ hint: '1' });
  member.api.offerSave();
  assert.equal(member.body.length, 0, 'members never see it');
  const signingIn = runGate();
  signingIn.api.offerSave();
  signingIn.api.sync(true);
  assert.equal(signingIn.body.length, 0, 'signing in removes it');

  const blocked = runGate({ storageBlocked: true });
  blocked.api.offerSave();
  assert.equal(blocked.body.length, 1, 'works without storage');

  const shuffle = read('shuffle-challenge.js');
  assert.match(shuffle, /view = 'summary';\n\s+focusSoon\('#shuffleSummaryTitle'\);\n\s+\/\/ [^\n]+\n\s+globalThis\.raGate\?\.offerSave\?\.\(\);/u, 'a finished Shuffle round offers the note');
});

test('a new member is welcomed once, on the next page they open', () => {
  const joining = runGate({ path: '/mind-lab', authForm: true });
  joining.api.sync(true);
  assert.equal(joining.sessionStore.get('ra-welcome'), '1');
  assert.equal(joining.main.length, 0, 'nothing appears behind the open form');

  const next = runGate({ hint: '1', session: { 'ra-welcome': '1' } });
  assert.equal(next.main.length, 1);
  assert.equal(next.main[0].className, 'ra-welcome');
  assert.equal(next.main[0].appended[0].textContent, 'Welcome! Every level is now open to you.');
  assert.equal(next.sessionStore.has('ra-welcome'), false, 'shown once');
  assert.equal(runGate({ hint: '1' }).main.length, 0);
  assert.equal(runGate({ session: { 'ra-welcome': '1' } }).main.length, 0, 'a guest is never welcomed as a member');
  assert.equal(runGate({ hint: '1', lang: 'ar', path: '/ar/', session: { 'ra-welcome': '1' } }).main[0].appended[0].textContent, 'أهلًا بك! كل المستويات متاحة لك الآن.');
});

test('the home page greets a member with their streak and makes no account request', () => {
  const pad = number => String(number).padStart(2, '0');
  const iso = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const old = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 3);
  const note = run => run.homeNotes.at(-1);

  const active = runGate({ hint: '1', home: true, path: '/', streak: { v: 1, last: iso(yesterday), count: 4 } });
  assert.equal(note(active).textContent, 'Welcome back. Your Shuffle Challenge streak: 4 days. ');
  assert.equal(note(active).appended[0].href, '/daily');
  assert.equal(note(active).appended[0].textContent, 'Keep it going');

  const lapsed = runGate({ hint: '1', home: true, path: '/', streak: { v: 1, last: iso(old), count: 9 } });
  assert.equal(note(lapsed).textContent, 'Welcome back. ');
  assert.equal(note(lapsed).appended[0].textContent, 'Play today\u2019s Shuffle Challenge');
  assert.equal(note(runGate({ hint: '1', home: true, path: '/', streak: { v: 1, last: iso(today), count: 1 } })).textContent, 'Welcome back. Your Shuffle Challenge streak: 1 day. ');

  const arabic = runGate({ hint: '1', home: true, lang: 'ar', path: '/ar/', streak: { v: 1, last: iso(today), count: 3 } });
  assert.equal(note(arabic).textContent, 'مرحبًا بعودتك. عدد أيام سلسلتك في تحدي الخلطة: 3. ');
  assert.equal(note(arabic).appended[0].href, '/ar/daily/');

  assert.equal(runGate({ home: true, path: '/' }).homeNotes.length, 0, 'guests see the ordinary home page');
  assert.equal(runGate({ hint: '1', path: '/chess' }).homeNotes.length, 0);
  assert.equal(runGate({ hint: '1', home: true, path: '/', streak: { v: 2, last: 'x', count: -1 } }).homeNotes.at(-1).textContent, 'Welcome back. ');
});

test('the sign-up funnel is counted only with analytics consent and carries no personal detail', () => {
  const click = (run, target) => run.listeners.click.forEach(handler => handler({ target }));
  const anchor = (href, holder = null) => { const node = { getAttribute: () => href }; node.closest = selector => (selector === '.ra-gate' ? holder : node); return { closest: () => node }; };

  for (const analytics of [null, false]) {
    const silent = runGate({ analytics });
    silent.api.offerSave();
    silent.api.prompt('levels');
    click(silent, anchor('/mind-lab?profile=1&signup=1&next=%2Fchess'));
    assert.deepEqual(silent.events, [], 'nothing is sent without consent');
  }

  const run = runGate({ analytics: true });
  assert.deepEqual(run.events, [], 'opening a game sends nothing');
  run.api.offerSave();
  run.api.prompt('levels');
  click(run, anchor('/mind-lab?profile=1&signup=1&next=%2Fchess'));
  click(run, anchor('/mind-lab?profile=1&signup=1&next=%2Fchess', { id: 'raSaveNote', dataset: { gate: 'save' } }));
  click(run, anchor('/mind-lab?profile=1&next=%2Fchess', { id: 'raGateDialog', dataset: { gate: 'levels' } }));
  click(run, { closest: () => null });
  assert.deepEqual(run.events.map(([, name, params]) => [name, params.gate, params.surface]), [
    ['gate_view', 'save', 'note'],
    ['gate_view', 'levels', 'dialog'],
    ['gate_signup_click', 'header', 'header'],
    ['gate_signup_click', 'save', 'panel'],
    ['gate_signin_click', 'levels', 'dialog'],
  ]);
  for (const [, , params] of run.events) assert.deepEqual(Object.keys(params).sort(), ['gate', 'language', 'surface']);

  const kids = runGate({ analytics: true, kidsPage: true, lang: 'ar', path: '/ar/kids-riddles/riddles/' });
  kids.api.prompt('levels');
  assert.deepEqual(kids.events, [], 'nothing is ever counted on kids pages');
  assert.deepEqual(runGate({ analytics: true, hint: '1' }).events, [], 'members are never counted');
  // The gate sends through the consent module only; it loads no analytics itself.
  assert.doesNotMatch(gate, /googletagmanager|google-analytics|dataLayer/u);
});

test('optional analytics never loads on kids pages', () => {
  const consent = read('privacy-consent.js');
  const loader = consent.slice(consent.indexOf('function loadAnalytics()'), consent.indexOf('const existingScript'));
  assert.match(loader, /document\.body\?\.classList\?\.contains\('kids-page'\)/u);
  assert.match(loader, /window\[ANALYTICS_DISABLE_KEY\] = true;\n\s+return;/u);
});

test('a guest gets a Sign up free button in the page header; a member does not', () => {
  const guest = runGate({ path: '/riddles' });
  assert.equal(guest.header.length, 1);
  assert.equal(guest.header[0].className, 'ra-signup');
  const label = node => node.textContent + node.appended.map(child => child.textContent).join('');
  assert.equal(label(guest.header[0]), 'Sign up free');
  assert.equal(guest.header[0].appended[0].className, 'ra-signup-more');
  assert.equal(guest.header[0].href, '/mind-lab?profile=1&signup=1&next=%2Friddles');
  guest.api.sync(true);
  assert.equal(guest.header.length, 0, 'the button goes away once the visitor is a member');

  const arabic = runGate({ lang: 'ar', path: '/ar/alghaz/' });
  assert.equal(label(arabic.header[0]), 'سجّل مجانًا');
  assert.equal(arabic.header[0].href, '/ar/mind-lab/?profile=1&signup=1&next=%2Far%2Falghaz%2F');

  assert.equal(runGate({ hint: '1' }).header.length, 0);
  const member = runGate({ hint: '1' });
  member.api.sync(false);
  assert.equal(member.header.length, 1, 'signing out brings the button back');
  assert.equal(runGate({ noHeader: true }).header.length, 0, 'pages without the shared header are left alone');
  // The button must stay readable on hover and never push the phone header onto two rows.
  assert.match(gate, /\.site-utilities a\.ra-signup:hover \{ background: var\(--accent-ink/u);
  assert.match(gate, /@media \(max-width: 600px\) \{[^}]*\}\s*html\.ra-guest \.site-utilities \[data-site-profile\] \{ display: none; \}/u);
  assert.match(gate, /@media \(max-width: 479px\) \{ \.ra-signup-more \{ display: none; \} \}/u);
  assert.match(gate, /@media \(max-width: 359px\) \{\s*html\.ra-guest \.site-utilities a \{ padding-inline: \.4rem; \}/u);
});

test('an already signed-in member returns to the page that asked; an open form is never interrupted', () => {
  const search = '?profile=1&next=%2Fsudoku%3Fdate%3D2026-11-17';
  const returning = runGate({ path: '/mind-lab', search });
  returning.api.sync(true);
  assert.deepEqual(returning.replaced, ['/sudoku?date=2026-11-17']);

  const registering = runGate({ path: '/mind-lab', search, authForm: true });
  registering.api.sync(true);
  assert.deepEqual(registering.replaced, [], 'a new member sees their one-time code before leaving');
  assert.equal(registering.api.member(), true);

  for (const next of ['https://attacker.invalid/x', '//attacker.invalid/x', '/api/auth/session', '/mind-lab', '/ar/mind-lab/']) {
    const blocked = runGate({ path: '/mind-lab', search: `?profile=1&next=${encodeURIComponent(next)}` });
    blocked.api.sync(true);
    assert.deepEqual(blocked.replaced, [], `${next} is not a return destination`);
  }
});

test('only a guest on a game page asks the API about the session; kids pages never do', () => {
  const guard = gate.slice(gate.indexOf('const hasApp'), gate.indexOf('fetch('));
  assert.match(guard, /if \(hasApp \|\| member \|\| kidsPage\(\) \|\| !document\.querySelector\(PLAY_AREAS\.join\(','\)\)\) return;/u);
  assert.equal(gate.match(/\bfetch\(/gu).length, 1);
});

test('collection pages keep harder cards in the HTML and declare the registration wall', () => {
  for (const [file, lang] of [['riddles.html', 'en'], ['ar/alghaz/index.html', 'ar'], ['math-riddles.html', 'en'], ['ar/asila-anime/index.html', 'ar']]) {
    const source = read(file);
    const cards = [...source.matchAll(/<article class="seo-qa-card( members-only)?" id="([^"]+)"/gu)];
    assert.ok(cards.length >= 8, `${file}: cards stay in the page`);
    const levels = new Map();
    for (const [, locked, id] of cards) {
      const slug = id.replace(/-\d+$/u, '');
      if (!levels.has(slug)) levels.set(slug, new Map(JSON.parse(read(`data/${slug}.json`)).map(item => [item.id, item.difficulty])));
      assert.equal(Boolean(locked), levels.get(slug).get(id) !== 'easy', `${file}: ${id} is locked exactly when it is above Piece of Cake`);
    }
    const graph = JSON.parse(source.match(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/u)[1])['@graph'];
    const page = graph.find(node => node['@type'] === 'WebPage');
    assert.equal(page.isAccessibleForFree, false, `${file}: page declares gated content`);
    assert.deepEqual(page.hasPart, { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.members-only' });
    assert.equal(page.inLanguage, lang);
    assert.equal(graph.find(node => node['@type'] === 'Quiz').isAccessibleForFree, undefined, `${file}: no contradictory free claim`);
  }
});

test('party, friendship and kids pages declare that they are free to use', () => {
  const pages = ['most-likely-to', 'how-well-do-you-know-me', 'secret-word-impostor', 'panic-mode', 'friendship-court']
    .flatMap(slug => [`${slug}.html`, `ar/games/${slug}/index.html`]);
  for (const file of pages) {
    const graph = JSON.parse(read(file).match(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/u)[1])['@graph'];
    assert.equal(graph.find(node => node['@type'] === 'VideoGame')?.isAccessibleForFree, true, `${file}: the game is free to play`);
  }
  for (const file of ['kids-riddles/activities/kids-3-4-logic-01/index.html', 'kids-riddles/riddles/index.html', 'ar/topics/kids-riddles/index.html']) {
    const data = JSON.parse(read(file).match(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/u)[1]);
    assert.equal(data.isAccessibleForFree, true, `${file}: free`);
    assert.equal(data.hasPart, undefined, `${file}: no registration-wall part`);
  }
});

test('public copy no longer says games or kids activities are for members', () => {
  const stale = /Free for members|for member families|Free with an account|Create a free account to play|مجانية للأعضاء|مجانًا للأعضاء|للعائلات الأعضاء|أنشئ حسابًا مجانيًا لتلعب/u;
  for (const file of ['index.html', 'ar/index.html', 'app.js', 'account-gate.js', 'akshifha-copy.js', 'party-games-copy.js', 'friendship-games-copy.js',
    'tv-trivia-copy.js', 'tv-shows-trivia.html', 'ar/topics/tv-shows-trivia/index.html', 'kids-riddles.html', 'ar/topics/kids-riddles/index.html', 'most-likely-to.html',
    'ar/games/most-likely-to/index.html', 'scripts/generate-kids-pages.mjs', 'scripts/generate-arabic-routes.mjs']) {
    assert.doesNotMatch(read(file), stale, `${file}: stale members-only wording`);
  }
});

test('global search shows a guest Piece of Cake questions only', () => {
  const search = read('search-leaderboard.js');
  assert.match(app, /fetchJson,\n\s+isGuest,\n\s+loadCardIndex,/u, 'the search module receives the guest check and the level list');
  assert.match(search, /if \(isGuest\(\)\) \{\n\s+const levels = await loadCardIndex\(\)\.catch\(\(\) => \(\{\}\)\);\n\s+hits = allHits\.filter\(hit => levels\[hit\.id\]\?\.\[1\] === 'easy'\);/u);
  for (const lang of ['Results from harder levels are for members', 'نتائج المستويات الأصعب للأعضاء']) assert.ok(search.includes(lang));
  const index = JSON.parse(read('data/card-index.json'));
  assert.ok(Object.values(index).every(entry => typeof entry[1] === 'string'), 'every card has a level for the guest filter');
});
