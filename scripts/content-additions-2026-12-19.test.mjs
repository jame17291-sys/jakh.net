import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import {
  LATER_CONTENT_ADDITIONS_LEDGERS, beforeAdditionsChange, readCurrentTopicFile, readLaterContentAdditionsLedgers,
} from './content-additions-ledger.mjs';
import { RIDDLE_ARABIA_SEO_PAGES } from './riddlearabia-seo.mjs';

// The 2026-12-19 Ramadan riddles: 30 new Classic Riddles cards in a new
// subtopic, Ramadan & Eid, featured on the new Ramadan riddles collection.
// They only append cards; earlier ledgers take them out again to keep verifying.
const LEDGER = 'docs/content-review/content-additions-2026-12-19.json';
const SUBTOPIC = { en: 'Ramadan & Eid', ar: 'رمضان والعيد' };
const CATEGORY = 'classic-riddles';
const read = relative => JSON.parse(fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8'));
const hash = card => crypto.createHash('sha256').update(JSON.stringify(card)).digest('hex');
const normalise = text => text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
const LEVELS = ['easy', 'medium', 'hard', 'very-advanced'];
const counts = cards => ({
  total: cards.length,
  levels: Object.fromEntries(LEVELS.map(level => [level, cards.filter(card => card.difficulty === level).length])),
});

const ledger = read(LEDGER);
const catalog = read('data/catalog.json');
const index = read('data/card-index.json');
const held = new Set(read('docs/content-review/production-quarantine.json').categories.map(category => category.slug));
const slugs = catalog.categories.map(category => category.slug);
// Cards that later ledgers appended (the 2026-12-19 Ramadan riddles) are taken
// out, so this checks the topic as these additions left it.
const laterLedgers = readLaterContentAdditionsLedgers().slice(LATER_CONTENT_ADDITIONS_LEDGERS.indexOf(LEDGER) + 1);
const laterAdded = new Set(laterLedgers.flatMap(later => later.added.filter(entry => entry.category === CATEGORY).map(entry => entry.id)));
// Wording that later ledgers corrected (the 2026-12-29 Ramadan riddles) is undone too.
const undoLater = cards => [...laterLedgers].reverse().reduce((list, later) => {
  const changes = new Map((later.changes || []).filter(entry => entry.category === CATEGORY).map(entry => [entry.id, entry]));
  return list.map(card => (changes.has(card.id) ? beforeAdditionsChange(card, changes.get(card.id)) : card));
}, cards);
const current = undoLater(readCurrentTopicFile(CATEGORY).filter(card => !laterAdded.has(card.id)));
// The topic as the ledgers up to and including the previous one left it.
const before = current.filter(card => !new Set(ledger.added.map(entry => entry.id)).has(card.id));
const addedIds = new Set(ledger.added.map(entry => entry.id));

const arabicChecks = (card, label) => {
  const arabic = [card.question.ar, card.answer.ar].join(' ');
  assert.ok(!(/[0-9]/u.test(arabic) && /[٠-٩]/u.test(arabic)), `${label}: one digit system per Arabic card`);
  assert.match(card.question.ar, /؟$/u, `${label}: Arabic question mark at the end`);
  assert.doesNotMatch(arabic, /\?/u, `${label}: no Latin question mark in Arabic`);
  assert.doesNotMatch(arabic, /ال[ـ-]?[A-Za-z]/u, `${label}: no Arabic article attached to Latin text`);
  assert.doesNotMatch(arabic, /["']/u, `${label}: «» instead of straight quotes`);
  assert.doesNotMatch(`${card.question.en} ${card.answer.en}`, /[؀-ۿ]/u, `${label}: English text has no Arabic script`);
  assert.match(card.question.en, /[?]$/u, `${label}: English question mark at the end`);
};

test('the 2026-12-19 Ramadan riddles are recorded, pending review, and only append Classic Riddles cards', () => {
  assert.ok(LATER_CONTENT_ADDITIONS_LEDGERS.includes(LEDGER), 'earlier ledgers take these cards out again');
  assert.equal(ledger.schemaVersion, 1);
  assert.equal(ledger.date, '2026-12-19');
  assert.match(ledger.baseCommit, /^[a-f0-9]{7,40}$/u);
  assert.match(ledger.reviewStatus, /pending editorial review/u);
  assert.match(ledger.reviewNote, /No human editor or native-speaker reviewer has checked these cards/u, 'the ledger does not claim a human review');
  assert.deepEqual(ledger.changes, [], 'no existing card changes');
  assert.equal(ledger.counts.addedCards, 30);
  assert.equal(ledger.added.length, ledger.counts.addedCards);
  assert.equal(ledger.counts.changedCards, 0);
  assert.equal(addedIds.size, ledger.added.length, 'each card is added once');
  for (const entry of ledger.added) {
    assert.equal(entry.category, CATEGORY, `${entry.id}: only Classic Riddles grows`);
    assert.ok(entry.reason?.trim(), `${entry.id}: documented reason`);
    assert.ok(Array.isArray(entry.sources), `${entry.id}: sources listed`);
  }
  assert.deepEqual(current.slice(0, before.length), before, 'the existing cards keep their order and content');
  assert.deepEqual(current.slice(before.length).map(card => card.id), ledger.added.map(entry => entry.id), 'the new cards are appended in ledger order');
  // Corrections recorded in later ledgers are undone first, so this checks the
  // topic files as these additions left them.
  const laterCorrections = readLaterContentAdditionsLedgers().slice(LATER_CONTENT_ADDITIONS_LEDGERS.indexOf(LEDGER) + 1).reverse();
  const asLeftByThisLedger = slug => laterCorrections.reduce((cards, later) => {
    cards = cards.filter(card => !later.added.some(entry => entry.id === card.id));
    const changes = new Map((later.changes || []).filter(entry => entry.category === slug).map(entry => [entry.id, entry]));
    return cards.map(card => (changes.has(card.id) ? beforeAdditionsChange(card, changes.get(card.id)) : card));
  }, readCurrentTopicFile(slug));
  assert.deepEqual(laterCorrections.map(later => later.date), ['2026-12-29'], 'only the 2026-12-29 wording corrections came later');
  assert.deepEqual(asLeftByThisLedger(CATEGORY), current, 'undoing them gives the cards as these additions left them');
});

test('added cards are complete, recorded in full, and take fresh ids that follow their topic', () => {
  const highest = Math.max(...before.map(card => Number(card.id.split('-').pop())));
  const subtopics = new Set(before.map(card => JSON.stringify(card.subcategory)));
  for (const entry of ledger.added) {
    const card = current.find(item => item.id === entry.id);
    assert.ok(card, `${entry.id}: present in ${CATEGORY}`);
    assert.equal(current[entry.position]?.id, entry.id, `${entry.id}: recorded position`);
    assert.equal(hash(card), entry.afterHash, `${entry.id}: current card matches the ledger`);
    assert.deepEqual(card, entry.card, `${entry.id}: recorded in full`);
    assert.equal(index[entry.id]?.[0], CATEGORY, `${entry.id}: indexed under its topic`);
    assert.match(entry.id, /^classic-riddles-\d{3}$/u, `${entry.id}: the topic's id convention`);
    assert.ok(Number(entry.id.split('-').pop()) > highest, `${entry.id}: a fresh id after the topic's existing ones`);
    assert.deepEqual(Object.keys(card), ['id', 'difficulty', 'subcategory', 'question', 'answer', 'review'], `${entry.id}: the topic's card schema`);
    assert.deepEqual(card.review, { status: 'pending' }, `${entry.id}: pending review`);
    assert.ok(LEVELS.includes(card.difficulty), `${entry.id}: valid level`);
    assert.deepEqual(card.subcategory, SUBTOPIC, `${entry.id}: the Ramadan & Eid subtopic`);
    assert.ok(!subtopics.has(JSON.stringify(card.subcategory)), `${entry.id}: a new subtopic`);
    for (const lang of ['en', 'ar']) {
      assert.ok(card.question[lang]?.trim() && card.answer[lang]?.trim(), `${entry.id}: bilingual ${lang}`);
    }
    arabicChecks(card, entry.id);
  }
  const allIds = slugs.flatMap(slug => readCurrentTopicFile(slug).map(card => card.id));
  assert.equal(new Set(allIds).size, allIds.length, 'card ids are unique across the whole bank');
});

test('the Ramadan riddles stay with customs, food and family life, and their sums work out', () => {
  const text = ledger.added.map(entry => `${entry.card.question.en} ${entry.card.answer.en}`).join(' ');
  assert.doesNotMatch(text, /Quran|Qur'an|prayer|pray|mosque|halal|haram|zakat|sin\b/iu, 'no religious rulings or texts');
  const answer = id => ledger.added.find(entry => entry.id === id).card.answer.en;
  assert.match(answer('classic-riddles-158'), /^5:35 PM$/u); // 6:00 PM - 45 min + 20 min
  assert.match(answer('classic-riddles-159'), /^4 iftars$/u); // 60 / (5 x 3)
  assert.match(answer('classic-riddles-160'), /^15 lanterns$/u); // 1 + 2 + 3 + 4 + 5
  assert.match(answer('classic-riddles-161'), /^Tuesday$/u); // day 29 is a Monday
  assert.match(answer('classic-riddles-162'), /^4:11 AM$/u); // 3:50 + 3 x 7 min
  assert.match(answer('classic-riddles-164'), /^10 hours and 18 minutes/u); // 6:17 PM to 4:35 AM
  assert.match(answer('classic-riddles-166'), /^10 dirhams/u); // 4x + 60 = 100
  assert.match(answer('classic-riddles-167'), /^20 /u); // 20, 10, 5, 2
  assert.match(answer('classic-riddles-168'), /^About 3 seconds$/u); // 1020 / 340
  assert.match(answer('classic-riddles-169'), /^11 /u); // 50 / 5 + 1
  assert.match(answer('classic-riddles-170'), /^26 /u); // 26 -> 12 -> 5
  assert.match(answer('classic-riddles-171'), /^13 hours and 29 minutes/u); // 13 h + 29 x 1 min
});

test('no new riddle repeats a prompt from the riddle, logic, math, kids-riddle or story-mystery banks', () => {
  const others = new Map();
  for (const slug of ['classic-riddles', 'logic-puzzles', 'math', 'kids-riddles', 'story-mysteries']) {
    for (const card of readCurrentTopicFile(slug).filter(item => !addedIds.has(item.id))) {
      for (const lang of ['en', 'ar']) others.set(`${lang}/${normalise(card.question[lang])}`, card.id);
    }
  }
  const seen = new Map();
  for (const entry of ledger.added) {
    for (const lang of ['en', 'ar']) {
      const key = `${lang}/${normalise(entry.card.question[lang])}`;
      assert.ok(!others.has(key), `${entry.id}: repeats the prompt of ${others.get(key)}`);
      assert.ok(!seen.has(key), `${entry.id}: repeats the prompt of ${seen.get(key)}`);
      seen.set(key, entry.id);
    }
  }
});

test('card totals, the topic size and its catalog description follow the additions', () => {
  let publicCards = 0;
  let sourceCards = 0;
  for (const slug of slugs) {
    const size = readCurrentTopicFile(slug).filter(card => !laterAdded.has(card.id)).length;
    sourceCards += size;
    if (!held.has(slug)) publicCards += size;
  }
  assert.deepEqual(ledger.counts.publicCards, { before: 3_398, after: 3_428 });
  assert.deepEqual(ledger.counts.sourceCards, { before: 3_676, after: 3_706 });
  assert.equal(publicCards, ledger.counts.publicCards.after);
  assert.equal(sourceCards, ledger.counts.sourceCards.after);
  assert.deepEqual(ledger.topics, [{ slug: CATEGORY, before: counts(before), after: counts(current) }]);
  assert.equal(current.length, 138);
  const meta = catalog.categories.find(category => category.slug === CATEGORY);
  assert.equal(meta.count, 138 + laterAdded.size);
  const [change] = ledger.descriptionChanges;
  assert.equal(change.slug, CATEGORY);
  // A later ledger may change the description again; it records this one as its previous value.
  const laterChange = laterLedgers.flatMap(later => later.descriptionChanges || []).find(entry => entry.slug === CATEGORY);
  assert.deepEqual(laterChange ? laterChange.previous : meta.description, change.description, 'the recorded description was live');
  assert.match(change.previous.ar, / 108 أسئلة /u);
  assert.match(change.description.ar, / 138 سؤالًا /u, 'the Arabic description states the new size');
  assert.deepEqual(meta.topics.find(topic => topic.en === SUBTOPIC.en), { ...SUBTOPIC, count: 30 }, 'the catalog lists the new subtopic');
});

test('every new card is featured exactly once, on the collection the ledger names', () => {
  const featuredOn = new Map();
  for (const page of RIDDLE_ARABIA_SEO_PAGES) {
    for (const [, id] of page.cards || []) {
      if (addedIds.has(id)) featuredOn.set(id, [...(featuredOn.get(id) || []), page.key]);
    }
  }
  for (const entry of ledger.added) {
    assert.deepEqual(featuredOn.get(entry.id), [entry.featuredOn], `${entry.id}: featured on ${entry.featuredOn} only`);
  }
  const size = key => RIDDLE_ARABIA_SEO_PAGES.find(page => page.key === key).cards.length;
  assert.equal(size('ramadan-riddles'), 30);
  const page = RIDDLE_ARABIA_SEO_PAGES.find(item => item.key === 'ramadan-riddles');
  assert.deepEqual(page.cards.map(([, id]) => id), ledger.added.map(entry => entry.id), 'one riddle per night, easy to hard, in ledger order');
  assert.deepEqual(page.paths, { en: '/ramadan-riddles', ar: '/ar/fawazir-ramadan/' });
  assert.match(page.titles.ar, /^فوازير رمضان 2027 مع الحل/u);
  assert.match(page.titles.en, /^Ramadan Riddles 2027 With Answers/u);
});
