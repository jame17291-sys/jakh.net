import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { LATER_CONTENT_ADDITIONS_LEDGERS, beforeAdditionsChange, readCurrentTopicFile, readTopicFile } from './content-additions-ledger.mjs';

// The 2026-12-15 corrections from member reports: one card's Arabic question is
// reworded. The 2026-10-25 additions ledger undoes it again so the older
// ledgers keep verifying.
const LEDGER = 'docs/content-review/content-corrections-2026-12-15.json';
const read = relative => JSON.parse(fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8'));
const hash = card => crypto.createHash('sha256').update(JSON.stringify(card)).digest('hex');
const get = (object, dotted) => dotted.split('.').reduce((value, key) => value?.[key], object);

const ledger = read(LEDGER);
const held = new Set(read('docs/content-review/production-quarantine.json').categories.map(category => category.slug));

test('the 2026-12-15 corrections are recorded, pending review, and change only recorded fields', () => {
  assert.ok(LATER_CONTENT_ADDITIONS_LEDGERS.includes(LEDGER), 'earlier ledgers undo these corrections again');
  assert.equal(ledger.schemaVersion, 1);
  assert.equal(ledger.date, '2026-12-15');
  assert.match(ledger.baseCommit, /^[a-f0-9]{7,40}$/u);
  assert.match(ledger.reviewStatus, /pending editorial review/u);
  assert.match(ledger.reviewNote, /No human editor or native-speaker reviewer has checked this change/u);
  assert.deepEqual(ledger.added, [], 'no card is added');
  assert.equal(ledger.counts.addedCards, 0);
  assert.equal(ledger.counts.changedCards, ledger.changes.length);
  assert.equal(new Set(ledger.changes.map(change => change.id)).size, ledger.changes.length, 'each card is corrected once');
  for (const change of ledger.changes) {
    assert.ok(!held.has(change.category), `${change.id}: held categories stay untouched`);
    assert.ok(change.reason?.trim(), `${change.id}: documented reason`);
    const card = readCurrentTopicFile(change.category).find(entry => entry.id === change.id);
    assert.ok(card, `${change.id}: card exists in ${change.category}`);
    assert.equal(hash(card), change.afterHash, `${change.id}: current card matches the ledger`);
    const previous = Object.entries(change.previous || {});
    assert.ok(previous.length > 0, `${change.id}: records what changed`);
    for (const [dotted, value] of previous) {
      assert.match(dotted, /^(?:question|answer)\.(?:en|ar)$/u, `${change.id}: ${dotted} is a text field`);
      assert.notDeepEqual(get(card, dotted), value, `${change.id}: ${dotted} really changed`);
    }
    const restored = beforeAdditionsChange(card, change);
    assert.equal(hash(restored), change.beforeHash, `${change.id}: only the recorded fields changed`);
    assert.deepEqual(card.review, restored.review, `${change.id}: review status is not promoted`);
    assert.deepEqual(readTopicFile(change.category).find(entry => entry.id === change.id), restored, `${change.id}: older ledgers see the card as it was`);
  }
});

test('math-002 keeps its answer and reads the divisor as ½ in Arabic', () => {
  const card = readCurrentTopicFile('math').find(entry => entry.id === 'math-002');
  assert.match(card.question.ar, /على ½/u);
  assert.match(card.question.ar, /؟$/u);
  assert.doesNotMatch(card.question.ar, /[٠-٩]/u, 'one digit system in the Arabic card');
  assert.equal(card.quickFire.answer.ar, '70');
  assert.deepEqual(card.acceptedAnswers, { en: ['70'], ar: ['70'] });
});
