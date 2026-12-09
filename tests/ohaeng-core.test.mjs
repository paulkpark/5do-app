import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// The 간단 오행 page reuses Soul Code's engines rather than copying them, so
// the test loads the same files the page loads, in the same global scope.
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const ctx = { console, Math, Date, window: {} };
vm.createContext(ctx);
vm.runInContext(read('public/js/vendor/astronomy-engine-2.1.19.min.js'), ctx);
ctx.Astronomy = ctx.Astronomy || ctx.window.Astronomy;   // the browser bundle hangs it on window
vm.runInContext(read('akashic-frequency/public/saju-data.js'), ctx);
vm.runInContext(read('akashic-frequency/public/vedic-data.js'), ctx);
vm.runInContext(read('public/js/vendor/korean-lunar-calendar-0.3.6.min.js') + ';this.KoreanLunarCalendar=KoreanLunarCalendar;', ctx);
vm.runInContext(read('public/js/ohaeng-core.js'), ctx);
const core = ctx.window.OhaengCore;

// Objects built inside the vm come from another realm; deepEqual wants plain ones.
const plain = (x) => JSON.parse(JSON.stringify(x));
const saju = (y, m, d, idx) => {
  const h = core.hourStrFromShichen(idx);
  return plain(core.fiveElements(ctx.calcSajuAccurate(y, m, d, h), !!h));
};

// Day-pillar anchors. 2000-01-07 is 甲子 and 2000-01-01 is 戊午 in every
// 만세력. 1990-05-15 is 3,524 days before 2000-01-07; 3524 mod 60 = 44, so it
// is index 16 = 庚辰. (The reference site we were shown labels it 丙辰 in its
// own self-test — that label is wrong, and its own code would fail it.)
test('day pillar anchors', () => {
  assert.equal(saju(2000, 1, 7, -1).pillars[2].hanja, '甲子');
  assert.equal(saju(2000, 1, 1, -1).pillars[2].hanja, '戊午');
  assert.equal(saju(1990, 5, 15, -1).pillars[2].hanja, '庚辰');
});

test('1990-05-15 사시 → 庚午 辛巳 庚辰 辛巳, 금4 화3 토1', () => {
  const r = saju(1990, 5, 15, 5);
  assert.deepEqual(r.pillars.map((p) => p.hanja), ['庚午', '辛巳', '庚辰', '辛巳']);
  assert.deepEqual(r.counts, { wood: 0, fire: 3, earth: 1, metal: 4, water: 0 });
  assert.equal(r.total, 8);
  assert.equal(r.dayMaster.hanja, '庚');
  assert.equal(r.dayMaster.yang, true);
  assert.deepEqual(r.missing, ['wood', 'water']);
});

test('unknown birth time counts 6 characters, not a phantom 甲子 hour', () => {
  const r = saju(1990, 5, 15, -1);
  assert.equal(r.total, 6);
  assert.equal(r.pillars.length, 3);
  assert.deepEqual(r.counts, { wood: 0, fire: 2, earth: 1, metal: 3, water: 0 });
  // calcSajuAccurate's own counts DO include the default hour — that is why we recount
  const raw = ctx.calcSajuAccurate(1990, 5, 15, '');
  assert.equal(Object.values(raw.counts).reduce((a, b) => a + b, 0), 8);
});

test('year pillar turns at 입춘, not 1 January', () => {
  assert.equal(saju(2024, 2, 3, -1).pillars[0].hanja, '癸卯');
  assert.equal(saju(2024, 2, 5, -1).pillars[0].hanja, '甲辰');
});

test('자시 is the 子 hour of the date typed, not the next day (야자시)', () => {
  const r = saju(1990, 5, 15, 0);
  assert.equal(r.pillars[2].hanja, '庚辰');           // day unchanged
  assert.equal(r.pillars[3].hanja, '丙子');           // 庚 day → 丙子 hour
});

test('needed element: an absent element in the helpful set wins', () => {
  // 庚 metal: metal 4 + earth(resource) 1 = 5 of 8 → strong, so the helpful
  // set is output(water) / wealth(wood) / officer(fire). Water and wood are
  // both absent; water comes first in that set.
  assert.equal(saju(1990, 5, 15, 5).needed, 'water');
});

test('needed element is always from the helpful set, or an absent element', () => {
  const G = core.GEN, C = core.CTRL;
  const by = (map, e) => Object.keys(map).find((k) => map[k] === e);
  let weakSeen = 0, strongSeen = 0;
  for (let y = 1950; y <= 2010; y += 3) for (let m = 1; m <= 12; m += 2) {
    const r = saju(y, m, 1 + (y % 27), (y + m) % 12);
    const self = r.dayMaster.element;
    const cands = r.strong ? [G[self], C[self], by(C, self)] : [by(G, self), self];
    r.strong ? strongSeen++ : weakSeen++;
    assert.ok(cands.includes(r.needed) || r.missing.includes(r.needed), `${y}-${m}: ${r.needed}`);
  }
  assert.ok(weakSeen > 10 && strongSeen > 10, `weak ${weakSeen} strong ${strongSeen}`);
});

test('lunar input converts through the Korean (KASI) calendar', () => {
  const k = new ctx.KoreanLunarCalendar();
  assert.ok(k.setLunarDate(2000, 1, 1, false));
  const s = k.getSolarCalendar();
  assert.deepEqual([s.year, s.month, s.day], [2000, 2, 5]);
});

test('Vedic dignity table', () => {
  assert.equal(core.dignity('Sun', 0), 'exalted');       // Aries
  assert.equal(core.dignity('Sun', 6), 'debilitated');   // Libra
  assert.equal(core.dignity('Saturn', 10), 'moolatrikona');
  assert.equal(core.dignity('Saturn', 9), 'own');
  assert.equal(core.dignity('Mars', 4), 'friend');       // Leo, Sun's sign
  assert.equal(core.dignity('Mars', 2), 'enemy');        // Gemini, Mercury's sign
  assert.equal(core.dignity('Jupiter', 9), 'debilitated');
});

test('chakra balance: seven scores in range, archetype and growth are chakras', () => {
  const v = ctx.calcVedic(1990, 5, 15, '10:00');
  const c = plain(core.chakraBalance(v, true));
  assert.equal(c.chakras.length, 7);
  for (const k of c.chakras) assert.ok(k.score >= 5 && k.score <= 100, k.key + ' ' + k.score);
  const keys = core.CHAKRAS.map((k) => k.key);
  assert.ok(keys.includes(c.archetype));
  assert.ok(keys.slice(0, 6).includes(c.growth));
  // 1990-05-15: Sun in sidereal Taurus (enemy sign for the Sun: Venus rules it)
  assert.equal(c.sunSign, 1);
  assert.equal(c.graha.Sun.dignity, 'enemy');
});

test('without a birth time, houses do not move the score', () => {
  const v = ctx.calcVedic(1990, 5, 15, '12:00');
  const c = core.chakraBalance(v, false);
  for (const g of Object.values(c.graha)) {
    assert.ok(!g.notes.includes('strongHouse') && !g.notes.includes('hardHouse'));
  }
});
