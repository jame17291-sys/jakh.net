// Riddle of the day (owner request, 19 Dec 2026): one shared daily riddle on
// the English and Arabic home pages, with a spoiler-free WhatsApp share.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), 'utf8');
const source = read('riddle-of-the-day.js');
const cards = JSON.parse(read('data/classic-riddles.json'));

function load({ lang = 'en', section = null, fetchImpl } = {}) {
  const window = {};
  const document = {
    documentElement: { lang },
    getElementById: id => (id === 'riddle-of-the-day' ? section : null),
    createElement: () => ({}),
    head: { append() {} },
  };
  vm.runInNewContext(source, { window, document, location: { hash: '' }, Date, Math, JSON, encodeURIComponent, String, Array, Set, Object, Number,
    ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  return window.raRiddleOfTheDay;
}

test('the day turns at midnight Mecca time and riddle #1 is 19 December 2026', () => {
  const api = load();
  const day = api.dayNumber(Date.UTC(2026, 11, 18, 21, 0, 0));
  assert.equal(api.riddleNumber(day), 1, '00:00 in Mecca on 19 Dec');
  assert.equal(api.dayNumber(Date.UTC(2026, 11, 18, 20, 59, 59)), day - 1, '23:59 in Mecca is still the day before');
  assert.equal(api.dayNumber(Date.UTC(2026, 11, 19, 20, 59, 59)), day, 'the same day until midnight in Mecca');
  assert.equal(api.riddleNumber(day + 30), 31);
});

test('everyone gets the same riddle, it changes every day and skips the expert level', () => {
  const api = load();
  const first = api.dayNumber(Date.UTC(2026, 11, 19, 12));
  const playable = cards.filter(card => card.difficulty !== 'very-advanced' && card.subcategory?.en !== 'Ramadan & Eid');
  const seen = new Set();
  for (let day = first; day < first + playable.length; day += 1) {
    const card = api.pick(cards, day);
    assert.ok(card, `day ${day} has a riddle`);
    assert.notEqual(card.difficulty, 'very-advanced');
    assert.notEqual(card.subcategory?.en, 'Ramadan & Eid', 'Ramadan riddles stay on their own page');
    assert.equal(api.pick(JSON.parse(JSON.stringify(cards)).reverse(), day).id, card.id, 'the pick does not depend on file order');
    seen.add(card.id);
  }
  assert.equal(seen.size, playable.length, 'no riddle repeats until every riddle has had its day');
  assert.notEqual(api.pick(cards, first).id, api.pick(cards, first + 1).id);
  const seasonal = { id: 'classic-riddles-999', difficulty: 'easy', subcategory: { en: 'Ramadan & Eid', ar: 'رمضان والعيد' }, question: { en: 'q', ar: 'q' }, answer: { en: 'a', ar: 'a' } };
  assert.equal(api.pick([seasonal], first), null, 'seasonal Ramadan riddles stay on their own page');
  assert.equal(api.pick([], first), null);
  assert.equal(api.pick(null, first), null);
});

test('the WhatsApp share sends the question and a link back, never the answer', () => {
  const api = load();
  const card = api.pick(cards, api.dayNumber(Date.UTC(2026, 11, 20, 12)));
  for (const lang of ['en', 'ar']) {
    const url = new URL(api.shareUrl(lang, 2, card.question[lang]));
    assert.equal(url.origin, 'https://wa.me');
    const text = url.searchParams.get('text');
    assert.ok(text.includes(card.question[lang]), `${lang}: question included`);
    assert.ok(!text.includes(card.answer[lang]) || card.question[lang].includes(card.answer[lang]), `${lang}: no answer`);
    assert.match(text, lang === 'ar' ? /لغز اليوم #2/u : /Riddle of the day #2/u);
    const link = text.match(/https:\/\/riddlearabia\.com\S+/u)[0];
    assert.equal(link, `https://riddlearabia.com${lang === 'ar' ? '/ar/' : '/'}?utm_source=whatsapp&utm_medium=social&utm_campaign=riddle-of-the-day#riddle-of-the-day`);
  }
});

test('both home pages carry the section and load the script; nothing loads elsewhere', () => {
  for (const file of ['index.html', 'ar/index.html']) {
    const page = read(file);
    assert.match(page, /<section class="home-riddle-day shell" id="riddle-of-the-day" hidden><\/section>/u, `${file}: section`);
    assert.match(page, /<script defer src="\/riddle-of-the-day\.js"><\/script>/u, `${file}: script`);
  }
  assert.doesNotMatch(read('riddles.html'), /riddle-of-the-day\.js/u);
  const build = read('scripts/build-static-site.mjs');
  assert.equal(build.match(/"\/riddle-of-the-day\.js"/gu).length, 3, 'fingerprinted like the other page scripts');
});

test('the script stores nothing, sends nothing but consented analytics, and copy is bilingual', () => {
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie|innerHTML/u);
  assert.equal(source.match(/\bfetch\(/gu).length, 1);
  assert.match(source, /fetch\(SOURCE, \{ credentials: 'same-origin', priority: 'low' \}\)/u);
  assert.match(source, /window\.addEventListener\('load', start, \{ once: true \}\)/u, 'the riddles load after the page');
  assert.match(source, /analyticsAllowed\?\.\(\) !== true\) return;/u);
  const api = load();
  assert.deepEqual(Object.keys(api.COPY.en).sort(), Object.keys(api.COPY.ar).sort());
  assert.equal(api.COPY.ar.moreHref, '/ar/alghaz/');
  assert.equal(api.COPY.en.moreHref, '/riddles');
});

test('a missing section means no request', () => {
  let calls = 0;
  load({ fetchImpl: () => { calls += 1; return Promise.resolve({ ok: false }); } });
  assert.equal(calls, 0);
});
