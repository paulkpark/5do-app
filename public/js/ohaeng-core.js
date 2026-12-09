/* ===== ohaeng-core.js — 간단 오행 + 차크라 밸런스 (pure computation) =====

   Two readings from one birth date, each from its own tradition, never mixed:

   1. 오행 (Five Elements) — Korean saju. The four pillars come from the
      만세력 engine Soul Code already ships (akashic-frequency/public/
      saju-data.js: 절기 month boundaries, JDN day pillar). We only COUNT
      here: the 8 visible characters (6 without a birth time), stem element
      + branch "main" element, no hidden-stem weighting — the common
      "simple count" most Korean 만세력 sites show.

      NB: calcSajuAccurate() always returns four pillars and its own `counts`
      include the hour pillar even when the hour is unknown (it then defaults
      to 甲子, adding a phantom wood + water). So we recount from `pillars`
      and drop the hour pillar ourselves when there is no time.

   2. 차크라 밸런스 — Vedic (Jyotisha). Planet positions come from Soul Code's
      calcVedic() (astronomy-engine + Lahiri ayanamsha). Each chakra takes the
      dignity of the graha that one documented correspondence assigns to it
      (D. Frawley, "Astrology of the Seers"):
        Saturn→Root, Jupiter→Sacral, Mars→Solar plexus, Venus→Heart,
        Mercury→Throat, Sun+Moon→Third eye.
      The crown has no planet in that scheme; we score it from how EVEN the
      other six are, and say so on the page.

   Neither reading is a measurement. The page carries that disclaimer; this
   file only makes the numbers reproducible.

   A classic script: sets window.OhaengCore (globalThis under node's vm, which
   is how tests load it — the package is "type": "module"). */

(function (root) {
  'use strict';

  // ── 오행 ─────────────────────────────────────────────────────────
  var EL = ['wood', 'fire', 'earth', 'metal', 'water'];
  var STEM_EL   = ['wood','wood','fire','fire','earth','earth','metal','metal','water','water'];
  var BRANCH_EL = ['water','earth','wood','wood','earth','fire','fire','earth','metal','metal','earth','water'];
  var STEM_KO   = ['갑','을','병','정','무','기','경','신','임','계'];
  var STEM_HJ   = ['甲','乙','丙','丁','戊','己','庚','辛','壬','癸'];
  var BRANCH_KO = ['자','축','인','묘','진','사','오','미','신','유','술','해'];
  var BRANCH_HJ = ['子','丑','寅','卯','辰','巳','午','未','申','酉','戌','亥'];

  // 생(generates) / 극(controls) cycles
  var GEN  = { wood: 'fire', fire: 'earth', earth: 'metal', metal: 'water', water: 'wood' };
  var CTRL = { wood: 'earth', earth: 'water', water: 'fire', fire: 'metal', metal: 'wood' };
  function generatedBy(e) { for (var k in GEN) if (GEN[k] === e) return k; }
  function controlledBy(e) { for (var k in CTRL) if (CTRL[k] === e) return k; }

  // 시진 index (0=자 … 11=해) → "HH:MM" for both engines.
  // 자시 maps to 00:00, not 23:00: calcSajuAccurate treats 23:xx as the
  // NEXT day's 子 hour (야자시), and a user picking "자시" from a list means
  // the 子 hour of the date they typed.
  function hourStrFromShichen(idx) {
    if (idx == null || idx < 0 || idx > 11) return '';
    var h = idx * 2;
    return (h < 10 ? '0' : '') + h + ':00';
  }

  function fiveElements(saju, hasHour) {
    var pillars = saju.pillars.slice(0, hasHour ? 4 : 3);
    var counts = { wood: 0, fire: 0, earth: 0, metal: 0, water: 0 };
    pillars.forEach(function (p) {
      counts[STEM_EL[p.stem]]++;
      counts[BRANCH_EL[p.branch]]++;
    });
    var total = pillars.length * 2;
    var pct = {};
    EL.forEach(function (e) { pct[e] = Math.round(counts[e] / total * 100); });

    var dm = saju.pillars[2].stem;
    var self = STEM_EL[dm];
    var res = generatedBy(self);                  // 인성 (resource)
    var support = counts[self] + counts[res];
    var drain = total - support;
    var strong = support > drain;                 // 신강 vs 신약, simple count

    // What to add (간이 용신): a strong chart wants output/wealth/officer,
    // a weak chart wants resource/companion. Among those, the scarcest;
    // an absent element in that set wins outright.
    var cands = strong ? [GEN[self], CTRL[self], controlledBy(self)] : [res, self];
    var missing = EL.filter(function (e) { return counts[e] === 0; });
    var needed = null;
    var zeroCand = cands.filter(function (e) { return counts[e] === 0; });
    if (zeroCand.length) needed = zeroCand[0];
    else if (missing.length) needed = missing[0];
    else needed = cands.slice().sort(function (a, b) { return counts[a] - counts[b]; })[0];

    var max = Math.max.apply(null, EL.map(function (e) { return counts[e]; }));
    var dominant = EL.filter(function (e) { return counts[e] === max; });

    return {
      counts: counts, percent: pct, total: total, hasHour: !!hasHour,
      dayMaster: { stem: dm, element: self, yang: dm % 2 === 0,
                   ko: STEM_KO[dm], hanja: STEM_HJ[dm] },
      strong: strong,
      missing: missing,
      weak: EL.filter(function (e) { return counts[e] === 1; }),
      dominant: dominant,
      needed: needed,
      pillars: pillars.map(function (p) {
        return { stem: p.stem, branch: p.branch,
                 ko: STEM_KO[p.stem] + BRANCH_KO[p.branch],
                 hanja: STEM_HJ[p.stem] + BRANCH_HJ[p.branch],
                 stemEl: STEM_EL[p.stem], branchEl: BRANCH_EL[p.branch] };
      }),
    };
  }

  // ── 차크라 (Vedic) ──────────────────────────────────────────────
  // Sidereal sign index 0=Aries … 11=Pisces.
  var SIGN_LORD = ['Mars','Venus','Mercury','Moon','Sun','Mercury','Venus','Mars','Jupiter','Saturn','Saturn','Jupiter'];
  var EXALT = { Sun: 0, Moon: 1, Mars: 9, Mercury: 5, Jupiter: 3, Venus: 11, Saturn: 6 };
  var MOOLA = { Sun: 4, Moon: 1, Mars: 0, Mercury: 5, Jupiter: 8, Venus: 6, Saturn: 10 };
  var OWN = { Sun: [4], Moon: [3], Mars: [0, 7], Mercury: [2, 5], Jupiter: [8, 11], Venus: [1, 6], Saturn: [9, 10] };
  // Natural (naisargika) relationships, Parashara.
  var FRIENDS = { Sun: ['Moon','Mars','Jupiter'], Moon: ['Sun','Mercury'], Mars: ['Sun','Moon','Jupiter'],
                  Mercury: ['Sun','Venus'], Jupiter: ['Sun','Moon','Mars'], Venus: ['Mercury','Saturn'],
                  Saturn: ['Mercury','Venus'] };
  var ENEMIES = { Sun: ['Venus','Saturn'], Moon: [], Mars: ['Mercury'], Mercury: ['Moon'],
                  Jupiter: ['Mercury','Venus'], Venus: ['Sun','Moon'], Saturn: ['Sun','Moon','Mars'] };
  // Combustion orbs (degrees from the Sun).
  var COMBUST = { Moon: 12, Mars: 17, Mercury: 14, Jupiter: 11, Venus: 10, Saturn: 15 };

  var DIGNITY_SCORE = { exalted: 100, moolatrikona: 85, own: 80, friend: 65, neutral: 50, enemy: 35, debilitated: 15 };

  function dignity(planet, sign) {
    if (EXALT[planet] === sign) return 'exalted';
    if ((EXALT[planet] + 6) % 12 === sign) return 'debilitated';
    if (MOOLA[planet] === sign) return 'moolatrikona';
    if (OWN[planet].indexOf(sign) >= 0) return 'own';
    var lord = SIGN_LORD[sign];
    if (FRIENDS[planet].indexOf(lord) >= 0) return 'friend';
    if (ENEMIES[planet].indexOf(lord) >= 0) return 'enemy';
    return 'neutral';
  }

  function angleDist(a, b) { var d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }

  // Score one graha: sign dignity, then −10 if combust, and — only when the
  // birth time is real, because houses hang on the ascendant — ±8 for a
  // strong (kendra/trikona) or difficult (dusthana 6/8/12) house.
  function grahaStrength(p, sunLong, hasTime) {
    var sign = Math.floor(p.longitude / 30) % 12;
    var dig = dignity(p.id, sign);
    var s = DIGNITY_SCORE[dig];
    var notes = [];
    if (p.id !== 'Sun' && COMBUST[p.id] && angleDist(p.longitude, sunLong) < COMBUST[p.id]) {
      s -= 10; notes.push('combust');
    }
    if (hasTime && p.house) {
      if ([1, 4, 5, 7, 9, 10].indexOf(p.house) >= 0) { s += 8; notes.push('strongHouse'); }
      else if ([6, 8, 12].indexOf(p.house) >= 0) { s -= 8; notes.push('hardHouse'); }
    }
    return { id: p.id, sign: sign, dignity: dig, house: p.house, score: Math.max(5, Math.min(100, s)), notes: notes };
  }

  var CHAKRAS = [
    { key: 'root',     n: 1, planets: ['Saturn'] },
    { key: 'sacral',   n: 2, planets: ['Jupiter'] },
    { key: 'solar',    n: 3, planets: ['Mars'] },
    { key: 'heart',    n: 4, planets: ['Venus'] },
    { key: 'throat',   n: 5, planets: ['Mercury'] },
    { key: 'thirdEye', n: 6, planets: ['Sun', 'Moon'] },
    { key: 'crown',    n: 7, planets: [] },
  ];

  function chakraBalance(vedic, hasTime) {
    var byId = {};
    vedic.planets.forEach(function (p) { byId[p.id] = p; });
    var sunLong = byId.Sun.longitude;
    var graha = {};
    ['Sun','Moon','Mars','Mercury','Jupiter','Venus','Saturn'].forEach(function (id) {
      graha[id] = grahaStrength(byId[id], sunLong, hasTime);
    });

    var six = CHAKRAS.slice(0, 6).map(function (c) {
      var sum = 0;
      c.planets.forEach(function (id) { sum += graha[id].score; });
      return { key: c.key, n: c.n, planets: c.planets, score: Math.round(sum / c.planets.length) };
    });
    // Crown: half how EVEN the other six are, half how STRONG they are on
    // average. Evenness alone crowned charts where every planet was merely
    // middling (all ~45, crown 72 — "The Pilgrim" for a flat, weak chart).
    // Evenness: population SD of scores in [5,100] tops out near 47; map
    // SD 0 → 100, SD ≥ 40 → 20.
    var mean = six.reduce(function (a, c) { return a + c.score; }, 0) / 6;
    var sd = Math.sqrt(six.reduce(function (a, c) { return a + (c.score - mean) * (c.score - mean); }, 0) / 6);
    var evenness = Math.round(Math.max(20, 100 - sd * 2));
    var crown = Math.round((evenness + mean) / 2);
    var all = six.concat([{ key: 'crown', n: 7, planets: [], score: crown }]);

    // Archetype: the strongest chakra. Ties go to the lower chakra — it is
    // the foundation the upper ones are read through. If the chart is so
    // even that the crown leads, that is its own archetype.
    var sorted = all.slice().sort(function (a, b) { return b.score - a.score || a.n - b.n; });
    var lead = sorted[0];
    var growth = all.slice(0, 6).sort(function (a, b) { return a.score - b.score || a.n - b.n; })[0];

    return {
      chakras: all, graha: graha, archetype: lead.key, growth: growth.key,
      balance: Math.round(mean), evenness: evenness, hasTime: !!hasTime,
      moonSign: Math.floor(byId.Moon.longitude / 30) % 12,
      sunSign: Math.floor(byId.Sun.longitude / 30) % 12,
    };
  }

  var api = {
    ELEMENTS: EL, CHAKRAS: CHAKRAS, GEN: GEN, CTRL: CTRL,
    hourStrFromShichen: hourStrFromShichen,
    fiveElements: fiveElements,
    dignity: dignity,
    chakraBalance: chakraBalance,
  };
  root.OhaengCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
