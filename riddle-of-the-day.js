/* Riddle of the day (لغز اليوم) on the English and Arabic home pages.
   Everyone gets the same riddle on the same day, so friends can compare.
   The day turns at midnight Mecca time (UTC+3), because most visitors are in
   Saudi Arabia. Riddles come from the public Classic Riddles topic, skipping
   the expert level so a daily riddle stays a short puzzle, and skipping the
   seasonal Ramadan & Eid riddles, which have their own page. The WhatsApp share
   sends the question and a link back, never the answer. Nothing is stored and
   nothing is sent anywhere except the optional analytics the visitor allowed. */
(() => {
  'use strict';
  const SOURCE = '/data/classic-riddles.json';
  const DAY_OFFSET_MS = 3 * 60 * 60 * 1000;
  const DAY_MS = 86_400_000;
  // Riddle #1 is 19 December 2026 in Mecca.
  const FIRST_DAY = Date.UTC(2026, 11, 19) / DAY_MS;
  const LEVELS = new Set(['easy', 'medium', 'hard']);
  const SEASONAL = 'Ramadan & Eid';
  const ORIGIN = 'https://riddlearabia.com';

  const COPY = {
    en: {
      eyebrow: 'Same riddle for everyone today',
      title: n => `Riddle of the day #${n}`,
      reveal: 'Show the answer',
      hide: 'Hide the answer',
      answer: 'Answer:',
      share: 'Share on WhatsApp',
      more: 'More riddles',
      moreHref: '/riddles',
      next: 'A new riddle every day at midnight, Mecca time.',
      home: '/',
      shareText: (n, question, url) => `Riddle of the day #${n} on Riddle Arabia 🧩\n${question}\nCan you solve it? ${url}`,
    },
    ar: {
      eyebrow: 'اللغز نفسه للجميع اليوم',
      title: n => `لغز اليوم #${n}`,
      reveal: 'اعرض الحل',
      hide: 'أخفِ الحل',
      answer: 'الحل:',
      share: 'شارك عبر واتساب',
      more: 'ألغاز أخرى',
      moreHref: '/ar/alghaz/',
      next: 'لغز جديد كل يوم عند منتصف الليل بتوقيت مكة المكرمة.',
      home: '/ar/',
      shareText: (n, question, url) => `لغز اليوم #${n} من ريدل أرابيا 🧩\n${question}\nهل تعرف الحل؟ ${url}`,
    },
  };

  // Day number in Mecca time (days since 1 January 1970).
  function dayNumber(now = Date.now()) {
    return Math.floor((now + DAY_OFFSET_MS) / DAY_MS);
  }

  function riddleNumber(day) {
    return day - FIRST_DAY + 1;
  }

  // A fixed shuffle of the riddle ids, so neighbouring days do not follow the
  // topic's order. FNV-1a keeps it identical in every browser.
  function hash(text) {
    let value = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      value ^= text.charCodeAt(index);
      value = Math.imul(value, 0x01000193) >>> 0;
    }
    return value;
  }

  function playable(cards) {
    return (Array.isArray(cards) ? cards : []).filter(card => card && typeof card.id === 'string' && LEVELS.has(card.difficulty)
      && card.subcategory?.en !== SEASONAL
      && typeof card.question?.en === 'string' && typeof card.question?.ar === 'string'
      && typeof card.answer?.en === 'string' && typeof card.answer?.ar === 'string')
      .sort((left, right) => (hash(`riddle-of-the-day:${left.id}`) - hash(`riddle-of-the-day:${right.id}`)) || left.id.localeCompare(right.id, 'en'));
  }

  function pick(cards, day) {
    const list = playable(cards);
    if (!list.length) return null;
    return list[((day % list.length) + list.length) % list.length];
  }

  function shareUrl(lang, n, question) {
    const copy = COPY[lang];
    const link = `${ORIGIN}${copy.home}?utm_source=whatsapp&utm_medium=social&utm_campaign=riddle-of-the-day#riddle-of-the-day`;
    return `https://wa.me/?text=${encodeURIComponent(copy.shareText(n, question, link))}`;
  }

  function track(name) {
    try {
      if (window.JakhPrivacy?.analyticsAllowed?.() !== true) return;
      window.gtag?.('event', name, { feature: 'riddle_of_the_day' });
    } catch (_) {}
  }

  const STYLE = `
.home-riddle-day { margin-block: 1.5rem; }
.home-riddle-day .riddle-day-card { box-sizing: border-box; padding: 1.5rem 1.25rem; background: var(--panel, #fffdf8); color: var(--text, #322016);
  border: 1px solid var(--line-strong, rgba(72,42,23,.24)); border-radius: var(--radius, 24px); box-shadow: var(--shadow, 0 3px 10px rgba(70,39,19,.08)); }
.home-riddle-day h2 { margin: .25rem 0 .75rem; }
.home-riddle-day .riddle-day-question { font-size: 1.2rem; line-height: 1.7; margin: 0 0 1rem; }
.home-riddle-day .riddle-day-answer { margin: 0 0 1rem; padding: .75rem 1rem; border-radius: 16px; background: var(--panel-strong, #f5e4c9); }
.home-riddle-day .riddle-day-actions { display: flex; flex-wrap: wrap; gap: .6rem; align-items: center; }
.home-riddle-day .riddle-day-actions > * { min-height: 44px; }
.home-riddle-day .riddle-day-next { margin: 1rem 0 0; color: var(--muted, #725846); font-size: .9rem; }
`;

  function render(section, lang, card, n) {
    const copy = COPY[lang];
    const question = card.question[lang];
    const answer = card.answer[lang];
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);

    const box = document.createElement('div');
    box.className = 'riddle-day-card';
    const eyebrow = document.createElement('p');
    eyebrow.className = 'eyebrow';
    eyebrow.textContent = copy.eyebrow;
    const title = document.createElement('h2');
    title.id = 'riddleDayTitle';
    title.textContent = copy.title(n);
    const text = document.createElement('p');
    text.className = 'riddle-day-question';
    text.textContent = question;
    const answerLine = document.createElement('p');
    answerLine.className = 'riddle-day-answer';
    answerLine.id = 'riddleDayAnswer';
    answerLine.hidden = true;
    const label = document.createElement('strong');
    label.textContent = `${copy.answer} `;
    answerLine.append(label, document.createTextNode(answer));

    const actions = document.createElement('div');
    actions.className = 'riddle-day-actions';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'primary-btn';
    toggle.textContent = copy.reveal;
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', answerLine.id);
    toggle.addEventListener('click', () => {
      const open = answerLine.hidden;
      answerLine.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? copy.hide : copy.reveal;
      if (open) track('riddle_day_reveal');
    });
    const share = document.createElement('a');
    share.className = 'ghost-btn';
    share.href = shareUrl(lang, n, question);
    share.target = '_blank';
    share.rel = 'noopener noreferrer';
    share.textContent = copy.share;
    share.addEventListener('click', () => track('riddle_day_share'));
    const more = document.createElement('a');
    more.className = 'ghost-btn';
    more.href = copy.moreHref;
    more.textContent = copy.more;
    actions.append(toggle, share, more);

    const next = document.createElement('p');
    next.className = 'riddle-day-next';
    next.textContent = copy.next;

    box.append(eyebrow, title, text, answerLine, actions, next);
    section.replaceChildren(box);
    section.setAttribute('aria-labelledby', title.id);
    section.hidden = false;
    // A shared link points here; the section was empty when the page arrived.
    if (location.hash === '#riddle-of-the-day') section.scrollIntoView({ block: 'start' });
  }

  window.raRiddleOfTheDay = Object.freeze({ dayNumber, riddleNumber, pick, shareUrl, COPY });

  const section = document.getElementById('riddle-of-the-day');
  if (!section || typeof fetch !== 'function') return;
  const lang = (document.documentElement.lang || '').toLowerCase().startsWith('ar') ? 'ar' : 'en';
  const day = dayNumber();
  // Read the riddles only after the page has finished loading, so the home
  // page's own text and pictures always come first.
  const start = () => fetch(SOURCE, { credentials: 'same-origin', priority: 'low' })
    .then(response => (response.ok ? response.json() : null))
    .then(cards => {
      const card = pick(cards, day);
      if (card) render(section, lang, card, riddleNumber(day));
    })
    .catch(() => {});
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
})();
