import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Reported from the app (Cosmic tab, English): the signal-mapping chips read
// "솔라풍 → noise brightness", "X선 → pulse". The right half had a data-i18n key;
// the left half was a bare <strong> nobody had keyed. cosmic.html carries its
// own dictionary, so tests/i18n-coverage (which reads 5do.html) never saw it.

const html = fs.readFileSync(new URL('../public/cosmic.html', import.meta.url), 'utf8');

export function unkeyedKorean(src) {
  let b = src.slice(src.indexOf('<body'));
  b = b.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, '');
  const out = [];
  for (const m of b.matchAll(/(<([a-z0-9]+)\b[^>]*>)([^<]*[가-힣][^<]*)</g)) {
    // Keyed (data-i18n), filled by script (id), carries both languages
    // (data-ko), or the language picker's own "한국어".
    if (/data-i18n=|\bid=|data-ko=|data-lang="ko"/.test(m[1])) continue;
    out.push(`${m[1]} ${m[3].trim()}`);
  }
  return out;
}

test('every Korean label in the Cosmic markup can be swapped for English', () => {
  assert.deepEqual(unkeyedKorean(html), [], 'these stay Korean on an English screen');
});

test('the check still catches a bare Korean label', () => {
  assert.equal(unkeyedKorean('<body><strong style="x">X선</strong></body>').length, 1);
});

test('the signal sources have English names', () => {
  for (const [k, en] of [['signal.srcwind', 'Solar wind'], ['signal.srcxray', 'X-ray'], ['signal.srcsch', 'Schumann']]) {
    assert.match(html, new RegExp(`data-i18n="${k.replace('.', '\\.')}"`));
    assert.match(html, new RegExp(`'${k.replace('.', '\\.')}':'${en}'`));
  }
});

test('intro card text with markup is set as markup, and the Korean echo line hides in English', () => {
  // card1 carries <strong>; textContent printed the tag itself.
  assert.match(html, /getElementById\('card1Body'\)\.innerHTML = t\.card1\[1\]/);
  assert.match(html, /subKo: '',/);
  assert.match(html, /subKo\.hidden = !t\.subKo/);
});
