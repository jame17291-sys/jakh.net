import {
  ROUND_SIZE, LEVELS, normalizeLevel, planRound, replacementId, restoreRound, reveal, answerCard, retopicCurrent,
  replaceCurrent, isFinished, roundScore, rememberSeen, updateBest,
  restoreStreak, recordStreakDay, currentStreak, localDay, shareText,
} from './shuffle-challenge-engine.js';
import { AR_COUNT, arabicCount } from './arabic-count.js';
import { SHUFFLE_STATS_KEY, recordShuffleRound, recordShuffleShare } from './achievements.js';

const KEYS = { round: 'ra-shuffle-round-v1', seen: 'ra-shuffle-seen-v1', best: 'ra-shuffle-best-v1', level: 'ra-shuffle-level-v1', streak: 'ra-shuffle-streak-v1' };
const LONG_QUESTION = 170;
const LONG_ANSWER = 90;
const COLOR = /^(?:var\(--[a-z0-9-]+\)|#[0-9a-f]{3,8})$/iu;
const LEVEL_COLOR = { easy: 'var(--easy)', medium: 'var(--medium)', hard: 'var(--hard)', 'very-advanced': 'var(--advanced)' };

const COPY = {
  en: {
    setupTitle: 'Pick your level',
    setupNote: '10 cards from 10 different topics, drawn at random from all {n}.',
    levelLegend: 'Level',
    hints: { mixed: 'Any level', easy: 'Easy', medium: 'Medium', hard: 'Hard', 'very-advanced': 'Expert' },
    mixed: 'Mixed',
    start: 'Shuffle & play',
    savedNote: 'Your round and best scores stay on this device.',
    loading: 'Shuffling the deck…',
    unavailable: 'The topic list could not load right now. Please try again shortly.',
    loadError: 'This card could not load. Check your connection and try again.',
    retry: 'Try again',
    progress: 'Card {i} of {n}',
    known: '{n} known',
    showAnswer: 'Show answer',
    skip: 'Skip',
    answer: 'Answer',
    knew: 'I knew it',
    missed: 'Not this time',
    newRound: 'New shuffle',
    doneEyebrow: 'Round complete',
    doneTitle: 'You knew {k} of {n}',
    best: 'Your best at this level: {b} of {n}',
    playAgain: 'Shuffle again',
    changeLevel: 'Change level',
    recap: 'Topics in this round',
    results: { knew: 'Knew it', missed: 'Not this time', skipped: 'Skipped' },
    explore: 'Open topic',
    streakLabel: 'Daily streak',
    streakDays: '{n} in a row',
    streakOne: 'Started today',
    streakNone: 'Finish a round today to start a streak.',
    streakKeep: 'Play again tomorrow to keep it going.',
    streakBest: 'Best: {n}',
    share: 'Share result',
    shareTitle: 'Riddle Arabia Shuffle Challenge',
    trophies: 'Trophy case',
    trophiesNote: '{e} of {n} earned · kept on this device',
    trophyNew: 'New',
    trophyLocked: 'Locked',
    trophiesMore: 'All trophies ({n})',
    shareCopied: 'Result copied. Paste it anywhere.',
  },
  ar: {
    setupTitle: 'اختر المستوى',
    setupNote: '10 بطاقات من 10 موضوعات مختلفة، تُسحب عشوائيًا من بين {n}.',
    levelLegend: 'المستوى',
    hints: { mixed: 'كل المستويات', easy: 'سهل', medium: 'متوسط', hard: 'صعب', 'very-advanced': 'صعب جدًا' },
    mixed: 'منوّع',
    start: 'اخلط وابدأ',
    savedNote: 'تبقى جولتك وأفضل نتائجك على هذا الجهاز فقط.',
    loading: 'جارٍ خلط البطاقات…',
    unavailable: 'تعذّر تحميل قائمة الموضوعات الآن. حاول مرة أخرى بعد قليل.',
    loadError: 'تعذّر تحميل هذه البطاقة. تحقّق من اتصالك ثم حاول مجددًا.',
    retry: 'حاول مجددًا',
    progress: 'البطاقة {i} من {n}',
    known: 'إجابات معروفة: {n}',
    showAnswer: 'اكشف الإجابة',
    skip: 'تخطَّ',
    answer: 'الإجابة',
    knew: 'كنت أعرفها',
    missed: 'لم أعرفها هذه المرة',
    newRound: 'خلطة جديدة',
    doneEyebrow: 'انتهت الجولة',
    doneTitle: 'النتيجة: {k} من {n}',
    best: 'أفضل نتيجة لك في هذا المستوى: {b} من {n}',
    playAgain: 'اخلط مرة أخرى',
    changeLevel: 'غيّر المستوى',
    recap: 'موضوعات هذه الجولة',
    results: { knew: 'كنت أعرفها', missed: 'لم أعرفها', skipped: 'تم التخطي' },
    explore: 'افتح الموضوع',
    streakLabel: 'سلسلة الأيام',
    streakDays: '{n} على التوالي',
    streakOne: 'بدأت اليوم',
    streakNone: 'أنهِ جولة اليوم لتبدأ سلسلتك.',
    streakKeep: 'العب غدًا مرة أخرى لتحافظ عليها.',
    streakBest: 'الأفضل: {n}',
    share: 'شارك النتيجة',
    shareTitle: 'خلطة ريدل أرابيا',
    trophies: 'خزانة الجوائز',
    trophiesNote: 'حصلت على {e} من {n} · تبقى على هذا الجهاز',
    trophyNew: 'جديد',
    trophyLocked: 'مقفل',
    trophiesMore: 'كل الجوائز ({n})',
    shareCopied: 'تم نسخ النتيجة. الصقها في أي مكان.',
  },
};

const fill = (text, values) => text.replace(/\{(\w+)\}/gu, (_, key) => String(values[key] ?? ''));

export function createShuffleChallenge(api) {
  const root = document.getElementById('shuffleChallenge');
  if (!root) return null;
  const e = api.escapeHtml;
  const topicCards = new Map();
  let lang = api.state.lang === 'ar' ? 'ar' : 'en';
  let copy = COPY[lang];
  let round = restoreRound(api.loadJson(KEYS.round, null), api.isRecordUnavailable);
  let level = normalizeLevel(api.loadJson(KEYS.level, round?.level || 'mixed'));
  let view = !round ? 'setup' : isFinished(round) ? 'summary' : 'play';
  let renderToken = 0;
  let pendingFocus = null;
  let freshTrophies = new Set();
  const statsState = () => api.loadJson(SHUFFLE_STATS_KEY, null);

  const topics = () => api.topics();
  const topicMeta = slug => topics().find(topic => topic.slug === slug);
  const levelLabel = value => value === 'mixed' ? copy.mixed : api.levelLabel(value);
  // «من بين» takes the genitive dual (موضوعين).
  const topicCount = count => lang === 'ar'
    ? arabicCount(count, { ...AR_COUNT.topic, two: 'موضوعين' })
    : `${count} ${count === 1 ? 'topic' : 'topics'}`;
  const saveRound = () => api.saveJson(KEYS.round, round);
  const streakState = () => restoreStreak(api.loadJson(KEYS.streak, null));
  const dayCount = count => lang === 'ar' ? arabicCount(count, AR_COUNT.day) : `${count} ${count === 1 ? 'day' : 'days'}`;
  const streakLine = count => count === 1 ? copy.streakOne : fill(copy.streakDays, { n: dayCount(count) });

  // Shown on the level picker and the recap: the live count, or an invitation
  // when there is none. Never a scolding when a streak has lapsed.
  function streakMarkup(justFinished = false) {
    const streak = streakState(), count = currentStreak(streak, localDay());
    const note = count ? copy.streakKeep : copy.streakNone;
    const best = streak.best > count ? `<span class="shuffle-streak-best">${e(fill(copy.streakBest, { n: dayCount(streak.best) }))}</span>` : '';
    return `<p class="shuffle-streak${count ? ' has-streak' : ''}${justFinished ? ' is-fresh' : ''}" aria-live="polite">
      <span class="shuffle-streak-icon" aria-hidden="true">${count ? '🔥' : '📅'}</span>
      <span class="shuffle-streak-text"><span class="shuffle-streak-head"><span class="shuffle-streak-label">${e(copy.streakLabel)}</span>${count ? ` <strong>${e(streakLine(count))}</strong>` : ''}</span><span class="shuffle-streak-note">${e(note)}</span>${best}</span>
    </p>`;
  }

  function loadCards(slug) {
    if (!topicCards.has(slug)) {
      const pending = api.loadTopicCards(slug).catch(error => { topicCards.delete(slug); throw error; });
      topicCards.set(slug, pending);
    }
    return topicCards.get(slug);
  }

  function focusSoon(selector) { pendingFocus = selector; }
  function applyFocus() {
    if (!pendingFocus) return;
    const target = root.querySelector(pendingFocus);
    pendingFocus = null;
    target?.focus({ preventScroll: false });
  }

  function setupMarkup() {
    const count = topics().length;
    const options = LEVELS.map(value => {
      const label = levelLabel(value), hint = copy.hints[value];
      return `<label class="shuffle-level-option" style="--level-color:${LEVEL_COLOR[value] || 'var(--accent)'}">
        <input type="radio" name="shuffleLevel" value="${e(value)}" ${value === level ? 'checked' : ''} />
        <span class="shuffle-level-name">${e(label)}</span>${hint && hint !== label ? `<span class="shuffle-level-hint">${e(hint)}</span>` : ''}
      </label>`;
    }).join('');
    return `<section class="shuffle-panel shuffle-setup" aria-labelledby="shuffleSetupTitle">
      <h2 id="shuffleSetupTitle" tabindex="-1">${e(copy.setupTitle)}</h2>
      <p class="shuffle-setup-note">${e(fill(copy.setupNote, { n: topicCount(count) }))}</p>
      <fieldset class="shuffle-levels"><legend class="sr-only">${e(copy.levelLegend)}</legend>${options}</fieldset>
      <button type="button" class="primary-btn shuffle-start" data-shuffle="start">🔀 ${e(copy.start)}</button>
      ${streakMarkup()}
      <p class="shuffle-fine-print">${e(copy.savedNote)}</p>
    </section>`;
  }

  function progressMarkup() {
    const score = roundScore(round), current = Math.min(round.position + 1, round.items.length);
    const percent = Math.round((round.position / round.items.length) * 100);
    return `<div class="shuffle-progress">
      <span class="shuffle-progress-count">${e(fill(copy.progress, { i: current, n: round.items.length }))}</span>
      <span class="shuffle-progress-bar" aria-hidden="true"><span style="width:${percent}%"></span></span>
      <span class="shuffle-progress-score">✓ ${e(fill(copy.known, { n: score.knew }))}</span>
    </div>`;
  }

  function cardMarkup(card, meta) {
    const item = round.items[round.position];
    const question = card.question[lang], answer = card.answer[lang];
    const topicColor = COLOR.test(meta?.color || '') ? meta.color : 'var(--accent)';
    const subtopic = typeof card.subcategory?.[lang] === 'string' ? card.subcategory[lang].trim() : '';
    // Focus moves to "I knew it" after a reveal, so both choices are described
    // by the answer and a screen reader announces it with the focused button.
    const actions = round.revealed
      ? `<button type="button" class="primary-btn shuffle-knew" data-shuffle="knew" aria-describedby="shuffleAnswer">✓ ${e(copy.knew)}</button>
         <button type="button" class="ghost-btn shuffle-missed" data-shuffle="missed" aria-describedby="shuffleAnswer">✗ ${e(copy.missed)}</button>`
      : `<button type="button" class="primary-btn shuffle-reveal" data-shuffle="reveal">${e(copy.showAnswer)}</button>
         <button type="button" class="ghost-btn shuffle-skip" data-shuffle="skip">${e(copy.skip)}</button>`;
    return `<article class="shuffle-card${round.revealed ? ' is-revealed' : ''}" style="--topic-color:${topicColor};--level-color:${LEVEL_COLOR[card.difficulty] || 'var(--accent)'}" data-card-id="${e(item.id)}">
      <header class="shuffle-card-head">
        <span class="shuffle-topic"><span aria-hidden="true">${e(meta?.emoji || '🎯')}</span> ${e(meta?.title?.[lang] || item.slug)}${subtopic ? `<span class="shuffle-subtopic"><span aria-hidden="true"> · </span><span class="sr-only">${lang === 'ar' ? '، ' : ', '}</span>${e(subtopic)}</span>` : ''}</span>
        <span class="shuffle-level-badge">${e(api.levelLabel(card.difficulty))}</span>
      </header>
      <h2 class="shuffle-question${question.length > LONG_QUESTION ? ' is-long' : ''}" tabindex="-1">${e(question)}</h2>
      ${round.revealed ? `<div class="shuffle-answer" id="shuffleAnswer"><p class="shuffle-answer-label">${e(copy.answer)}</p><p class="shuffle-answer-text${answer.length > LONG_ANSWER ? ' is-long' : ''}">${e(answer)}</p></div>` : ''}
      <footer class="shuffle-actions">${actions}</footer>
    </article>`;
  }

  function stageMarkup(inner) {
    return `<section class="shuffle-stage" aria-label="${e(fill(copy.progress, { i: round.position + 1, n: round.items.length }))}">
      ${progressMarkup()}
      ${inner}
      <div class="shuffle-stage-foot"><button type="button" class="text-btn" data-shuffle="new">↺ ${e(copy.newRound)}</button></div>
    </section>`;
  }

  function summaryMarkup() {
    const score = roundScore(round), bests = api.loadJson(KEYS.best, {});
    const best = Number.isInteger(bests?.[round.level]) ? bests[round.level] : score.knew;
    const icon = { knew: '✓', missed: '✗', skipped: '→' };
    const recap = round.items.map(item => {
      const meta = topicMeta(item.slug), result = item.result || 'skipped';
      return `<li class="shuffle-recap-item is-${e(result)}">
        <span class="shuffle-recap-icon" aria-hidden="true">${icon[result]}</span>
        <span class="shuffle-recap-topic"><span aria-hidden="true">${e(meta?.emoji || '🎯')}</span> ${e(meta?.title?.[lang] || item.slug)}</span>
        <span class="shuffle-recap-result">${e(copy.results[result])}</span>
        <a class="shuffle-recap-link" href="${e(api.topicRoute(item.slug, lang))}">${e(copy.explore)}<span class="sr-only"> · ${e(meta?.title?.[lang] || item.slug)}</span></a>
      </li>`;
    }).join('');
    return `<section class="shuffle-panel shuffle-summary" aria-labelledby="shuffleSummaryTitle">
      <p class="shuffle-eyebrow">${e(copy.doneEyebrow)} · ${e(levelLabel(round.level))}</p>
      <h2 id="shuffleSummaryTitle" tabindex="-1">${e(fill(copy.doneTitle, { k: score.knew, n: score.total }))}</h2>
      <p class="shuffle-best">${e(fill(copy.best, { b: best, n: ROUND_SIZE }))}</p>
      ${streakMarkup(true)}
      <div class="shuffle-summary-actions">
        <button type="button" class="primary-btn" data-shuffle="again">🔀 ${e(copy.playAgain)}</button>
        ${typeof api.share === 'function' ? `<button type="button" class="ghost-btn shuffle-share" data-shuffle="share">📋 ${e(copy.share)}</button>` : ''}
        <button type="button" class="ghost-btn" data-shuffle="level">${e(copy.changeLevel)}</button>
      </div>
      <h3 class="shuffle-recap-title">${e(copy.recap)}</h3>
      <ol class="shuffle-recap">${recap}</ol>
      <div class="shuffle-trophy-case" data-shuffle-trophies></div>
    </section>`;
  }

  // The trophy case fills in after the recap renders: earned first, then the
  // locked ones with what they need, so each one points at something to try.
  async function fillTrophyCase(token) {
    if (typeof api.trophies !== 'function') return;
    let data;
    try { data = await api.trophies(); } catch (_) { return; }
    const mount = root.querySelector('[data-shuffle-trophies]');
    if (token !== renderToken || !mount || !data?.module) return;
    const { module, earned } = data;
    const earnedIds = new Set(earned.map(a => a.id));
    const all = module.ACHIEVEMENTS;
    const item = a => {
      const got = earnedIds.has(a.id), fresh = got && freshTrophies.has(a.id);
      return `<li class="shuffle-trophy${got ? ' is-earned' : ' is-locked'}${fresh ? ' is-new' : ''}">
        <span class="shuffle-trophy-icon" aria-hidden="true">${got ? e(a.icon) : '🔒'}</span>
        <span class="shuffle-trophy-text"><span class="shuffle-trophy-name">${e(module.title(a, lang))}${fresh ? ` <span class="shuffle-trophy-flag">${e(copy.trophyNew)}</span>` : ''}${got ? '' : `<span class="sr-only"> · ${e(copy.trophyLocked)}</span>`}</span><span class="shuffle-trophy-desc">${e(module.description(a, lang))}</span></span>
      </li>`;
    };
    // Earned trophies first, then the next few to aim for (Shuffle and streak
    // ones before the rest), with everything else behind a native expander.
    const rank = { shuffle: 0, streak: 1 };
    const locked = all.filter(a => !earnedIds.has(a.id)).sort((a, b) => (rank[a.group] ?? 2) - (rank[b.group] ?? 2));
    const shown = [...all.filter(a => earnedIds.has(a.id)), ...locked.slice(0, 4)];
    const rest = locked.slice(4);
    mount.innerHTML = `<h3 class="shuffle-recap-title">${e(copy.trophies)}</h3>
      <p class="shuffle-trophies-note">${e(fill(copy.trophiesNote, { e: earned.length, n: all.length }))}</p>
      <ul class="shuffle-trophies">${shown.map(item).join('')}</ul>
      ${rest.length ? `<details class="shuffle-trophies-more"><summary>${e(fill(copy.trophiesMore, { n: all.length }))}</summary><ul class="shuffle-trophies">${rest.map(item).join('')}</ul></details>` : ''}`;
  }

  // A card that fails to load can be retried or skipped; a failed start can only be retried.
  const messageMarkup = (text, retry) => `<div class="shuffle-card shuffle-message" role="status"><p>${e(text)}</p><footer class="shuffle-actions"><button type="button" class="primary-btn" data-shuffle="${retry}">${e(copy.retry)}</button>${retry === 'retry' ? `<button type="button" class="ghost-btn" data-shuffle="skip">${e(copy.skip)}</button>` : ''}</footer></div>`;

  // The topic that holds a card now, from the public card index. Topic merges
  // move cards but keep their ids, so a saved round can still find them.
  async function currentTopicOf(id) {
    try {
      const slug = (await api.loadCardIndex())?.[id]?.[0];
      return typeof slug === 'string' && topicMeta(slug) ? slug : null;
    } catch (_) { return null; }
  }

  function followMovedCard(slug) {
    round = slug ? retopicCurrent(round, slug) : answerCard(round, 'skipped');
    finishIfDone();
    saveRound();
    render();
  }

  async function renderPlay(token) {
    const item = round.items[round.position];
    root.innerHTML = stageMarkup(`<div class="shuffle-card shuffle-message" aria-busy="true"><p>${e(copy.loading)}</p></div>`);
    if (topics().length && !topicMeta(item.slug)) {
      const slug = await currentTopicOf(item.id);
      if (token === renderToken) followMovedCard(slug);
      return;
    }
    let cards;
    try { cards = await loadCards(item.slug); } catch (_) {
      if (token === renderToken) { root.innerHTML = stageMarkup(messageMarkup(copy.loadError, 'retry')); applyFocus(); }
      return;
    }
    if (token !== renderToken) return;
    const card = cards.find(entry => entry.id === item.id);
    if (!card) {
      const slug = await currentTopicOf(item.id);
      if (token !== renderToken) return;
      if (slug && slug !== item.slug) { followMovedCard(slug); return; }
    }
    if (!card?.question?.[lang] || !card?.answer?.[lang]) {
      const id = replacementId(cards, { level: round.level, exclude: round.items.map(entry => entry.id), slug: item.slug });
      round = id ? replaceCurrent(round, id) : answerCard(round, 'skipped');
      finishIfDone();
      saveRound();
      render();
      return;
    }
    root.innerHTML = stageMarkup(cardMarkup(card, topicMeta(item.slug)));
    applyFocus();
    const next = round.items[round.position + 1];
    if (next) loadCards(next.slug).catch(() => {});
  }

  function render() {
    const token = ++renderToken;
    root.dataset.view = view;
    root.setAttribute('aria-busy', 'false');
    if (view === 'setup') { root.innerHTML = setupMarkup(); applyFocus(); return; }
    if (view === 'summary' && round) { root.innerHTML = summaryMarkup(); applyFocus(); void fillTrophyCase(token); return; }
    if (view === 'error') { root.innerHTML = messageMarkup(copy.unavailable, 'start'); applyFocus(); return; }
    void renderPlay(token);
  }

  async function start() {
    freshTrophies = new Set();
    root.setAttribute('aria-busy', 'true');
    root.innerHTML = `<div class="shuffle-card shuffle-message" aria-busy="true"><p>${e(copy.loading)}</p></div>`;
    let index;
    try { index = await api.loadCardIndex(); } catch (_) { index = null; }
    const plan = index ? planRound({ index, topics: topics().map(topic => topic.slug), level, seen: api.loadJson(KEYS.seen, []) }) : null;
    if (!plan?.items.length) { view = 'error'; render(); return; }
    round = plan;
    saveRound();
    api.trackEvent('shuffle_round_start', { level });
    view = 'play';
    focusSoon('.shuffle-question');
    render();
  }

  function finishIfDone() {
    if (!isFinished(round)) return;
    const score = roundScore(round);
    api.saveJson(KEYS.best, updateBest(api.loadJson(KEYS.best, {}), round.level, score.knew));
    api.saveJson(KEYS.seen, rememberSeen(api.loadJson(KEYS.seen, []), round.items.map(item => item.id)));
    api.saveJson(KEYS.streak, recordStreakDay(streakState(), localDay()));
    api.saveJson(SHUFFLE_STATS_KEY, recordShuffleRound(statsState(), round));
    api.trackEvent('shuffle_round_complete', { level: round.level, known: score.knew });
    announceTrophies();
    view = 'summary';
    focusSoon('#shuffleSummaryTitle');
    // A guest who finishes a round may get a skippable note offering a free account.
    globalThis.raGate?.offerSave?.();
  }

  // Friends land on the public Shuffle page in the same language; the ref
  // parameter only marks the visit as a shared one, never who shared it.
  async function share() {
    if (!round || !isFinished(round) || typeof api.share !== 'function') return;
    const count = currentStreak(streakState(), localDay());
    const url = new URL(lang === 'ar' ? '/ar/daily/' : '/daily', 'https://riddlearabia.com').href;
    const text = shareText(round, { lang, levelLabel: levelLabel(round.level), streakLabel: count > 1 ? streakLine(count) : '', url });
    api.trackEvent('shuffle_share', { level: round.level, known: roundScore(round).knew });
    const outcome = await api.share({ title: copy.shareTitle, text, url, copiedMessage: copy.shareCopied });
    if (outcome && outcome !== 'cancelled') {
      api.saveJson(SHUFFLE_STATS_KEY, recordShuffleShare(statsState()));
      api.unlockCheck?.();
    }
  }

  // Newly earned trophies are flagged on the recap and announced by app.js's
  // toast; the flagged set is cleared on the next round so "New" means new.
  function announceTrophies() {
    if (typeof api.trophies !== 'function') return;
    const before = new Set(api.loadJson(trophyKey(), []));
    api.unlockCheck?.();
    api.trophies().then(({ earned }) => { freshTrophies = new Set(earned.filter(a => !before.has(a.id)).map(a => a.id)); }).catch(() => {});
  }
  const trophyKey = () => api.state.dbUser ? `jakh-ach-${api.state.dbUser.id}` : 'jakh-ach-guest';

  function act(action) {
    if (action === 'start' || action === 'again') { void start(); return; }
    if (action === 'level' || action === 'new') {
      round = null; api.saveJson(KEYS.round, null);
      view = 'setup'; focusSoon('#shuffleSetupTitle'); render(); return;
    }
    if (action === 'retry') { focusSoon('.shuffle-question'); render(); return; }
    if (action === 'share') { void share(); return; }
    if (!round || isFinished(round)) return;
    if (action === 'reveal') { round = reveal(round); focusSoon('.shuffle-knew'); }
    else if (['knew', 'missed', 'skip'].includes(action)) {
      round = answerCard(round, action === 'skip' ? 'skipped' : action);
      focusSoon('.shuffle-question');
      finishIfDone();
    } else return;
    saveRound();
    render();
  }

  root.addEventListener('click', event => {
    const button = event.target.closest('[data-shuffle]');
    if (button && root.contains(button)) act(button.dataset.shuffle);
  });
  root.addEventListener('change', event => {
    if (event.target.name !== 'shuffleLevel') return;
    level = normalizeLevel(event.target.value);
    api.saveJson(KEYS.level, level);
  });

  render();
  return {
    // Shared page refreshes re-run rerender(); only rebuild when the language changed.
    refresh() {
      const next = api.state.lang === 'ar' ? 'ar' : 'en';
      if (next === lang) return;
      lang = next; copy = COPY[lang];
      render();
    },
  };
}
