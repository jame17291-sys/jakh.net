import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { LATER_CONTENT_ADDITIONS_LEDGERS, beforeAdditionsChange, readCurrentTopicFile } from './content-additions-ledger.mjs';

// The 2026-12-29 corrections: eleven of the thirty Ramadan riddles added on
// 2026-12-19 get a clearer question. No answer changes. The additions ledgers
// undo these corrections again so they keep verifying.
const LEDGER = 'docs/content-review/content-corrections-2026-12-29.json';
const ADDITIONS = 'docs/content-review/content-additions-2026-12-19.json';
const CATEGORY = 'classic-riddles';
const read = relative => JSON.parse(fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8'));
const hash = card => crypto.createHash('sha256').update(JSON.stringify(card)).digest('hex');
const get = (object, dotted) => dotted.split('.').reduce((value, key) => value?.[key], object);

const ledger = read(LEDGER);
const added = new Map(read(ADDITIONS).added.map(entry => [entry.id, entry.card]));
const cards = readCurrentTopicFile(CATEGORY);
const card = number => cards.find(entry => entry.id === `classic-riddles-${number}`);

test('the 2026-12-29 corrections are recorded, pending review, and change only recorded question text', () => {
  assert.equal(LATER_CONTENT_ADDITIONS_LEDGERS.indexOf(LEDGER), LATER_CONTENT_ADDITIONS_LEDGERS.indexOf(ADDITIONS) + 1, 'undone before the additions are taken out');
  assert.equal(ledger.schemaVersion, 1);
  assert.equal(ledger.date, '2026-12-29');
  assert.match(ledger.baseCommit, /^[a-f0-9]{7,40}$/u);
  assert.match(ledger.reviewStatus, /pending editorial review/u);
  assert.match(ledger.reviewNote, /No human editor or native-speaker reviewer has checked these changes/u, 'the ledger does not claim a human review');
  assert.deepEqual(ledger.added, [], 'no card is added');
  assert.deepEqual(ledger.descriptionChanges, []);
  assert.deepEqual(ledger.counts, { addedCards: 0, changedCards: 11 });
  assert.equal(ledger.changes.length, ledger.counts.changedCards);
  assert.equal(new Set(ledger.changes.map(change => change.id)).size, ledger.changes.length, 'each card is corrected once');
  for (const change of ledger.changes) {
    assert.equal(change.category, CATEGORY);
    assert.ok(change.reason?.trim(), `${change.id}: documented reason`);
    const current = cards.find(entry => entry.id === change.id);
    assert.ok(current, `${change.id}: card exists`);
    assert.equal(hash(current), change.afterHash, `${change.id}: current card matches the ledger`);
    const previous = Object.entries(change.previous);
    assert.ok(previous.length > 0, `${change.id}: records what changed`);
    for (const [dotted, value] of previous) {
      assert.match(dotted, /^question\.(?:en|ar)$/u, `${change.id}: only the question changes`);
      assert.notEqual(get(current, dotted), value, `${change.id}: ${dotted} really changed`);
    }
    const restored = beforeAdditionsChange(current, change);
    assert.equal(hash(restored), change.beforeHash, `${change.id}: only the recorded fields changed`);
    assert.deepEqual(restored, added.get(change.id), `${change.id}: undone, it is the card the additions recorded`);
    assert.deepEqual(current.review, { status: 'pending' }, `${change.id}: review status is not promoted`);
    assert.match(current.question.ar, /؟$/u, `${change.id}: Arabic question mark at the end`);
    assert.match(current.question.en, /\?$/u, `${change.id}: English question mark at the end`);
    assert.doesNotMatch(`${current.question.ar} ${current.answer.ar}`, /[٠-٩?"']/u, `${change.id}: one digit system and Arabic punctuation`);
  }
});

test('the corrected questions no longer give the answer away or allow a second one', () => {
  assert.doesNotMatch(card(147).question.ar, /سحور/u, 'the dawn drummer riddle does not name suhoor');
  assert.doesNotMatch(`${card(146).question.en} ${card(146).question.ar}`, /ends|لينتهي/u, 'the iftar riddle does not say what ends the fast');
  assert.match(card(157).question.en, /Levant/u);
  assert.match(card(157).question.ar, /بلاد الشام/u);
  assert.match(card(160).question.en, /new lanterns/u);
  assert.match(card(160).question.ar, /الفوانيس الجديدة/u);
  assert.equal(card(160).answer.en, '15 lanterns'); // 1 + 2 + 3 + 4 + 5
});
