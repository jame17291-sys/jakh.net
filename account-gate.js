/* Account gate. Since 19 Dec 2026 (owner decision) every game, the Shuffle
   Challenge and Kids Learning & Play are open to guests. Levels above Piece of
   Cake stay for members. After a guest has played a while, a small skippable
   note offers a free account. Kids pages never ask for an account.
   This is a browser-side membership prompt, not a security boundary: the
   question bank stays public data. It never reads or stores account details,
   only a yes/no hint so returning members are not shown prompts, and the day
   the sign-up note was last shown. */
(() => {
  'use strict';
  const HINT_KEY = 'ra-member';
  const CHECKED_KEY = 'ra-member-checked';
  const NUDGE_KEY = 'ra-save-nudge';
  const WELCOME_KEY = 'ra-welcome';
  const STREAK_KEY = 'ra-shuffle-streak-v1';
  const root = document.documentElement;

  // Play areas of every kind of game. Guests play them freely; they only tell
  // the gate that this page is a game, so the sign-up note can follow play.
  const PLAY_AREAS = [
    'body[data-page="game"] main > :not(.hero):not(.mm-wrapper):not(.ra-gate)',
    '.mm-wrapper > :not(.mm-hero):not(.ra-gate)',
    '#puzzle-stage:not([hidden]) .puzzle-frame > :not(.puzzle-title-row):not(.ra-gate)',
    '#party-app',
    '#ak-loading', '#ak-game', '#ak-casebook',
    '#shuffleChallenge',
    '#tvTrivia > :not(.tv-hero):not(.ra-gate)',
  ];
  // The note waits until a guest has really played: this many taps or key
  // presses on the page, and this long since it opened.
  const NUDGE_ACTIONS = 8;
  const NUDGE_DELAY_MS = 45_000;
  // Once shown, it stays away on this browser for this many days.
  const NUDGE_QUIET_DAYS = 3;
  const LOCKED_CARDS = '.seo-qa-card.members-only';

  const COPY = {
    en: {
      saveTitle: 'Enjoying the game?',
      saveBody: 'Create a free account to save your progress and favourites on any device and join the leaderboard.',
      levelsTitle: 'Harder levels are for members',
      levelsBody: count => `Piece of Cake questions are open to everyone. Create a free account to unlock Brain Tickler, Head Scratcher and Brick Wall${count ? ` (${count} more here)` : ''}.`,
      register: 'Create free account',
      signIn: 'Sign in',
      signUp: 'Sign up',
      signUpMore: ' free',
      welcome: 'Welcome! Every level is now open to you.',
      dismiss: 'Close',
      homeBack: 'Welcome back.',
      homeStreak: days => `Your Shuffle Challenge streak: ${days} ${days === 1 ? 'day' : 'days'}.`,
      homeKeep: 'Keep it going',
      homePlay: 'Play today\u2019s Shuffle Challenge',
      close: 'Not now',
    },
    ar: {
      saveTitle: 'هل تستمتع باللعب؟',
      saveBody: 'أنشئ حسابًا مجانيًا لتحفظ تقدّمك ومفضلتك على أي جهاز وتنضم إلى لوحة الصدارة.',
      levelsTitle: 'المستويات الأصعب للأعضاء',
      levelsBody: count => `أسئلة المستوى السهل متاحة للجميع. أنشئ حسابًا مجانيًا لفتح المستويات: متوسط، صعب، صعب جدًا${count ? ` (عدد الأسئلة المقفلة هنا: ${count})` : ''}.`,
      register: 'أنشئ حسابًا مجانيًا',
      signIn: 'تسجيل الدخول',
      signUp: 'سجّل',
      signUpMore: ' مجانًا',
      welcome: 'أهلًا بك! كل المستويات متاحة لك الآن.',
      dismiss: 'إغلاق',
      homeBack: 'مرحبًا بعودتك.',
      homeStreak: days => `عدد أيام سلسلتك في تحدي الخلطة: ${days}.`,
      homeKeep: 'واصل السلسلة',
      homePlay: 'العب تحدي الخلطة اليوم',
      close: 'ليس الآن',
    },
  };

  const STYLE = `
html.ra-guest ${LOCKED_CARDS} { display: none !important; }
.ra-gate { box-sizing: border-box; width: min(100% - 2rem, 640px); margin: 1.5rem auto; padding: 1.5rem 1.25rem; text-align: center;
  background: var(--panel, #fffdf8); color: var(--text, #322016); border: 1px solid var(--line-strong, rgba(72,42,23,.24));
  border-radius: var(--radius, 24px); box-shadow: var(--shadow, 0 3px 10px rgba(70,39,19,.08)); }
.ra-gate-lock { display: inline-grid; place-items: center; width: 3rem; height: 3rem; margin-bottom: .5rem; border-radius: 50%;
  background: var(--panel-strong, #f5e4c9); color: var(--accent, #94431f); }
.ra-gate h2 { margin: 0 0 .5rem; font-size: 1.35rem; line-height: 1.3; color: var(--text, #322016); }
.ra-gate p { margin: 0 auto 1rem; max-width: 46ch; color: var(--muted, #725846); line-height: 1.6; }
.ra-gate-actions { display: flex; flex-wrap: wrap; gap: .6rem; justify-content: center; }
.ra-gate-actions a, .ra-gate-actions button { display: inline-flex; align-items: center; justify-content: center; min-height: 44px;
  padding: .65rem 1.2rem; border-radius: 999px; font: inherit; font-weight: 700; text-decoration: none; cursor: pointer; }
.ra-gate-primary { background: var(--accent, #94431f); color: #fff; border: 1px solid var(--accent, #94431f); }
.ra-gate-secondary { background: transparent; color: var(--accent-ink, #733217); border: 1px solid var(--line-strong, rgba(72,42,23,.24)); }
.ra-gate-actions a:focus-visible, .ra-gate-actions button:focus-visible { outline: 3px solid var(--accent-3, #c5832e); outline-offset: 2px; }
.site-utilities a.ra-signup { padding-inline: .95rem; border-radius: 999px; background: var(--accent, #94431f); color: #fff; white-space: nowrap; }
.site-utilities a.ra-signup:hover { background: var(--accent-ink, #733217); }
.site-utilities a.ra-signup:focus-visible { outline: 3px solid var(--accent-3, #c5832e); outline-offset: 2px; }
@media (max-width: 600px) {
  .site-utilities a.ra-signup { padding-inline: .7rem; }
  html.ra-guest .site-utilities [data-site-profile] { display: none; }
}
/* Small phones show the short label so the header can never wrap, whatever the font. */
.ra-signup-more { white-space: pre; }
@media (max-width: 479px) { .ra-signup-more { display: none; } }
@media (max-width: 359px) {
  html.ra-guest .site-utilities a { padding-inline: .4rem; }
  .site-utilities a.ra-signup { font-size: .8125rem; }
}
aside.ra-gate[data-gate="save"] { position: fixed; inset-inline: 0; bottom: max(1rem, env(safe-area-inset-bottom)); z-index: 60; margin: 0 auto;
  padding: 1rem 1.1rem; max-height: calc(100dvh - 2rem); overflow: auto; }
aside.ra-gate[data-gate="save"] h2 { font-size: 1.15rem; }
aside.ra-gate[data-gate="save"] p { margin-bottom: .75rem; }
@media print { aside.ra-gate[data-gate="save"] { display: none; } }
.ra-welcome, .ra-home-member { box-sizing: border-box; width: min(100% - 2rem, 640px); margin: .75rem auto; padding: .7rem 1rem; text-align: center;
  background: var(--panel-strong, #f5e4c9); color: var(--text, #322016); border: 1px solid var(--line-strong, rgba(72,42,23,.24)); border-radius: 16px; line-height: 1.6; }
.ra-welcome { display: flex; gap: .75rem; align-items: center; justify-content: center; flex-wrap: wrap; }
.ra-welcome button { min-height: 44px; padding: .4rem 1rem; border-radius: 999px; font: inherit; font-weight: 700; cursor: pointer;
  background: transparent; color: var(--accent-ink, #733217); border: 1px solid var(--line-strong, rgba(72,42,23,.24)); }
.ra-home-member a { color: var(--accent-ink, #733217); font-weight: 700; text-decoration: underline; }
.ra-welcome button:focus-visible, .ra-home-member a:focus-visible { outline: 3px solid var(--accent-3, #c5832e); outline-offset: 2px; }
dialog.ra-gate { position: fixed; inset: 0; margin: auto; max-height: calc(100dvh - 2rem); overflow: auto; }
dialog.ra-gate::backdrop { background: rgba(50, 32, 22, .55); }
`;
  const LOCK_ICON = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

  function readHint() {
    try { return localStorage.getItem(HINT_KEY) === '1'; } catch (_) { return false; }
  }
  let member = readHint();

  const kidsPage = () => document.body?.classList?.contains('kids-page') === true;

  // The sign-up note is shown at most once every few days on this browser.
  // Only the day it was last shown is stored.
  const dayNumber = date => Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  function nudgeResting() {
    try {
      const last = Number(localStorage.getItem(NUDGE_KEY));
      return Number.isInteger(last) && last > 0 && dayNumber(new Date()) - last < NUDGE_QUIET_DAYS;
    } catch (_) { return false; }
  }

  const lang = () => (root.lang || '').toLowerCase().startsWith('ar') || /^\/ar(?:\/|$)/.test(location.pathname) ? 'ar' : 'en';

  // Funnel counts for the owner: note or panel seen, sign-up or sign-in
  // chosen. Sent only after the visitor allowed analytics, and only the kind
  // of panel, where it was shown and the page language. Never on kids pages.
  const counted = new Set();
  function track(name, gate, surface, once = false) {
    try {
      if (kidsPage()) return;
      if (window.JakhPrivacy?.analyticsAllowed?.() !== true) return;
      const key = `${name}|${gate}|${surface}`;
      if (once && counted.has(key)) return;
      counted.add(key);
      window.gtag?.('event', name, { gate, surface, language: lang() });
    } catch (_) {}
  }

  function accountHref(register) {
    const next = location.pathname + location.search + location.hash;
    return `${lang() === 'ar' ? '/ar/mind-lab/' : '/mind-lab'}?profile=1${register ? '&signup=1' : ''}&next=${encodeURIComponent(next)}`;
  }

  function panelMarkup(kind, count, id) {
    const copy = COPY[lang()];
    const body = kind === 'levels' ? copy.levelsBody(count) : copy[`${kind}Body`];
    return `${kind === 'save' ? '' : `<span class="ra-gate-lock">${LOCK_ICON}</span>\n`}<h2 id="${id}">${copy[`${kind}Title`]}</h2>
<p>${body}</p>
<div class="ra-gate-actions"><a class="ra-gate-primary" href="${accountHref(true)}">${copy.register}</a><a class="ra-gate-secondary" href="${accountHref(false)}">${copy.signIn}</a></div>`;
  }

  function panel(kind, count = 0, id = 'raGateTitle') {
    const section = document.createElement('section');
    section.className = 'ra-gate';
    section.dataset.gate = kind;
    section.setAttribute('aria-labelledby', id);
    section.innerHTML = panelMarkup(kind, count, id);
    return section;
  }

  // Guests get a clear way in from every page header. On phones it takes the
  // place of the Profile link; the form it opens also has a Sign in tab.
  // The label is "Sign up free", shortened to "Sign up" on small phones.
  // Kids pages never ask for an account.
  function headerButton() {
    document.querySelectorAll('a.ra-signup').forEach(node => node.remove());
    const profile = document.querySelector('.site-utilities [data-site-profile]');
    if (member || !profile || kidsPage()) return;
    const link = document.createElement('a');
    link.className = 'ra-signup';
    link.href = accountHref(true);
    link.textContent = COPY[lang()].signUp;
    const more = document.createElement('span');
    more.className = 'ra-signup-more';
    more.textContent = COPY[lang()].signUpMore;
    link.append(more);
    profile.before(link);
  }

  // Shown once, on the first page a visitor opens after signing in or up.
  function welcome() {
    try {
      if (!member || sessionStorage.getItem(WELCOME_KEY) !== '1') return;
      sessionStorage.removeItem(WELCOME_KEY);
    } catch (_) { return; }
    const main = document.querySelector('main');
    if (!main) return;
    const copy = COPY[lang()];
    const note = document.createElement('div');
    note.className = 'ra-welcome';
    note.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.textContent = copy.welcome;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = copy.dismiss;
    close.addEventListener('click', () => note.remove());
    note.append(text, close);
    main.prepend(note);
  }

  // The home page makes no account request, so a member is greeted with what
  // this browser already knows: the Shuffle Challenge streak.
  function streakDays() {
    try {
      const record = JSON.parse(localStorage.getItem(STREAK_KEY) || 'null');
      if (!record || record.v !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(record.last) || !Number.isInteger(record.count) || record.count < 1) return 0;
      const day = value => Math.round(Date.UTC(+value.slice(0, 4), +value.slice(5, 7) - 1, +value.slice(8, 10)) / 86_400_000);
      const now = new Date();
      const gap = Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000) - day(record.last);
      return gap === 0 || gap === 1 ? record.count : 0;
    } catch (_) { return 0; }
  }
  function homeNote() {
    document.querySelectorAll('.ra-home-member').forEach(node => node.remove());
    const intro = member && document.body.classList.contains('page-home') ? document.querySelector('.ra-illustrated-intro') : null;
    if (!intro) return;
    const copy = COPY[lang()];
    const days = streakDays();
    const note = document.createElement('p');
    note.className = 'ra-home-member';
    note.textContent = `${copy.homeBack} ${days ? `${copy.homeStreak(days)} ` : ''}`;
    const link = document.createElement('a');
    link.href = lang() === 'ar' ? '/ar/daily/' : '/daily';
    link.textContent = days ? copy.homeKeep : copy.homePlay;
    note.append(link);
    intro.after(note);
  }

  function apply() {
    root.classList.toggle('ra-guest', !member);
    homeNote();
    document.querySelectorAll('section.ra-gate[data-auto]').forEach(node => node.remove());
    if (member) document.getElementById('raSaveNote')?.remove();
    headerButton();
    if (member) return;
    const lockedCards = document.querySelectorAll(LOCKED_CARDS);
    if (lockedCards.length) {
      const section = panel('levels', lockedCards.length, 'raLevelsGateTitle');
      section.dataset.auto = '';
      lockedCards[0].before(section);
      track('gate_view', 'levels', 'panel', true);
    }
  }

  // After a guest has played a while, a small note offers a free account.
  // It can be closed, it does not take focus, and once shown it stays away
  // for a few days.
  function saveNote() {
    if (member || kidsPage() || nudgeResting() || document.getElementById('raSaveNote')) return;
    const note = document.createElement('aside');
    note.id = 'raSaveNote';
    note.className = 'ra-gate';
    note.dataset.gate = 'save';
    note.setAttribute('aria-labelledby', 'raSaveNoteTitle');
    note.innerHTML = panelMarkup('save', 0, 'raSaveNoteTitle');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'ra-gate-secondary';
    close.textContent = COPY[lang()].close;
    close.addEventListener('click', () => note.remove());
    note.querySelector('.ra-gate-actions').append(close);
    try { localStorage.setItem(NUDGE_KEY, String(dayNumber(new Date()))); } catch (_) {}
    track('gate_view', 'save', 'note', true);
    document.body.append(note);
  }

  let watching = false;
  function watchPlay() {
    if (watching || member || kidsPage() || nudgeResting() || !document.querySelector(PLAY_AREAS.join(','))) return;
    watching = true;
    const opened = Date.now();
    let actions = 0;
    const onAction = event => {
      if (event?.target?.closest?.('.ra-gate, .site-header')) return;
      actions += 1;
      if (actions < NUDGE_ACTIONS || Date.now() - opened < NUDGE_DELAY_MS) return;
      document.removeEventListener('pointerdown', onAction, true);
      document.removeEventListener('keydown', onAction, true);
      saveNote();
    };
    document.addEventListener('pointerdown', onAction, true);
    document.addEventListener('keydown', onAction, true);
  }

  // Topic pages render their own cards; app.js passes the grid and the full
  // topic so the panel can say how many cards a guest is not shown.
  function levels(grid, cards) {
    document.getElementById('raLevelsGate')?.remove();
    const count = member || !grid ? 0 : cards.filter(card => card.difficulty !== 'easy').length;
    if (!count) return;
    const section = panel('levels', count, 'raLevelsGateTitle');
    section.id = 'raLevelsGate';
    track('gate_view', 'levels', 'panel', true);
    (document.getElementById('loadMoreBtn') || grid).after(section);
  }

  function prompt(kind = 'play') {
    if (member) return false;
    document.getElementById('raGateDialog')?.remove();
    const dialog = document.createElement('dialog');
    dialog.id = 'raGateDialog';
    dialog.className = 'ra-gate';
    dialog.dataset.gate = kind;
    track('gate_view', kind, 'dialog');
    dialog.setAttribute('aria-labelledby', 'raGateDialogTitle');
    dialog.innerHTML = panelMarkup(kind, 0, 'raGateDialogTitle');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'ra-gate-secondary';
    close.textContent = COPY[lang()].close;
    close.addEventListener('click', () => dialog.close());
    dialog.querySelector('.ra-gate-actions').append(close);
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    return true;
  }

  // A member who was already signed in, but whose browser had no hint yet, is
  // sent back to the page that showed them the panel. While a sign-in or
  // registration form is open the app handles the return itself, so a new
  // member always sees their one-time code first.
  function returnToSender() {
    const query = new URLSearchParams(location.search);
    if (query.get('profile') !== '1' || !query.get('next') || document.getElementById('authForm')) return false;
    try {
      const target = new URL(query.get('next'), location.origin);
      if (target.origin !== location.origin || !/^\/(?!api|(ar\/)?mind-lab)[a-z0-9/.-]+$/.test(target.pathname)) return false;
      location.replace(target.pathname + target.search + target.hash);
      return true;
    } catch (_) {
      return false;
    }
  }

  function sync(isMember) {
    const next = isMember === true;
    try { localStorage.setItem(HINT_KEY, next ? '1' : '0'); } catch (_) {}
    if (next === member) return;
    member = next;
    if (member) { try { sessionStorage.setItem(WELCOME_KEY, '1'); } catch (_) {} }
    if (member && returnToSender()) return;
    apply();
    watchPlay();
    document.getElementById('raGateDialog')?.remove();
    document.getElementById('raLevelsGate')?.remove();
  }

  // Games may call offerSave() when a guest finishes a round, so the note
  // follows a real finish rather than only a count of taps.
  window.raGate = Object.freeze({ member: () => member, prompt, levels, sync, offerSave: saveNote });

  const style = document.createElement('style');
  style.textContent = STYLE;
  document.head.append(style);
  apply();
  welcome();
  watchPlay();

  // A guest choosing a harder level on a topic page gets the prompt instead of an empty list.
  document.addEventListener('change', event => {
    const select = event.target;
    if (member || select?.id !== 'difficultySelect' || ['all', 'easy'].includes(select.value)) return;
    select.value = 'all';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    prompt('levels');
  }, true);

  document.addEventListener('click', event => {
    const link = event.target?.closest?.('.ra-gate a, a.ra-signup');
    if (!link) return;
    const holder = link.closest('.ra-gate');
    const surface = !holder ? 'header' : holder.id === 'raGateDialog' ? 'dialog' : 'panel';
    track(/[?&]signup=1/.test(link.getAttribute('href') || '') ? 'gate_signup_click' : 'gate_signin_click', holder?.dataset.gate || 'header', surface);
  });

  window.addEventListener('storage', event => {
    if (event.key === HINT_KEY && (event.newValue === '1') !== member) sync(event.newValue === '1');
  });

  // Pages running the main app confirm the session themselves and call sync().
  // Other pages ask only when a guest is on a game page, so a signed-in
  // member whose browser has no hint is not offered an account there. Hubs,
  // collections, kids pages and members' pages make no account request.
  const hasApp = [...document.scripts].some(script => /(?:^|\/)app\.(?:[a-f0-9]{16}\.)?js(?:\?|$)/.test(script.getAttribute('src') || ''));
  if (hasApp || member || kidsPage() || !document.querySelector(PLAY_AREAS.join(','))) return;
  let lastCheck = 0;
  try { lastCheck = Number(sessionStorage.getItem(CHECKED_KEY)) || 0; } catch (_) {}
  if (Date.now() - lastCheck < 60_000) return;
  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  const api = local ? `${location.protocol}//${location.hostname}:8787` : 'https://api.riddlearabia.com';
  fetch(`${api}/api/auth/session`, { credentials: 'include', headers: { Accept: 'application/json' } })
    .then(response => {
      if (response.status === 401 || response.status === 403) return { authenticated: false };
      return response.ok ? response.json() : null;
    })
    .then(session => {
      if (!session || typeof session.authenticated !== 'boolean') return;
      try { sessionStorage.setItem(CHECKED_KEY, String(Date.now())); } catch (_) {}
      sync(session.authenticated);
    })
    .catch(() => {});
})();
