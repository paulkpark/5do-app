/* ===== ohaeng-ui.js — 간단 오행 page (form, result, i18n) =====
   Computation lives in ohaeng-core.js; the pillars and planets come from
   Soul Code's saju-data.js / vedic-data.js. This file is words and DOM.

   Runs three ways:
   - standalone at /ohaeng (its own header, language toggle, CTA to the app)
   - inside 5do.html's 분석 tab (?embed=1, SAME origin): the parent owns the
     language (postMessage setLang) and plays tracks (postMessage playTrack).
   - inside another site, e.g. 5dhealing.co.kr (?embed=1, OTHER origin): no
     header, but tracks open the app in a new tab, and the page reports its
     height ('5do-ohaeng:height') so the host can size the iframe to fit
     instead of showing a scrollbox. Only a height and a scroll hint cross
     that boundary — never anything typed.

   Nothing typed here leaves the device. The last input is kept in
   localStorage so a returning visitor doesn't retype a birth date. */
(function () {
  'use strict';
  var Core = window.OhaengCore;
  var FRAMED = window.self !== window.top;
  // Same-origin parent = the 5DO app itself. Reading parent.location throws
  // across origins, which is exactly the test we want.
  var IN_APP = FRAMED && (function () { try { return window.parent.location.origin === location.origin; } catch (_) { return false; } })();
  var EMBED = IN_APP || (FRAMED && /[?&]embed=1\b/.test(location.search));
  var FOREIGN = EMBED && !IN_APP;
  var STORE = '5do_ohaeng_input_v1';
  var META_URL = 'https://xdjgumqdwedgzwqturcx.supabase.co/storage/v1/object/public/media/meta.json';
  var APP_URL = 'https://www.5do.app/';
  var PAGE_URL = 'https://www.5do.app/ohaeng';

  var LANG = (function () {
    var q = (location.search.match(/[?&]lang=(ko|en)\b/) || [])[1];
    if (q) return q;
    try { var s = localStorage.getItem('5do_lang') || localStorage.getItem('lang'); if (s === 'ko' || s === 'en') return s; } catch (_) {}
    return /^ko\b/i.test(navigator.language || '') ? 'ko' : 'en';
  })();

  // ── words ──────────────────────────────────────────────────────
  var T = {
    ko: {
      title: '간단 오행', heroTitle: '나의 오행과 차크라 밸런스',
      heroSub: '생년월일로 타고난 다섯 기운의 분포와, 베딕 점성학으로 본 차크라 균형을 함께 살펴봅니다. 무료이며 입력한 정보는 이 기기 밖으로 나가지 않습니다.',
      name: '이름', namePh: '선택 입력', cal: '달력', solar: '양력', lunar: '음력', leap: '윤달',
      birth: '생년월일', y: '년', m: '월', d: '일', time: '태어난 시간', unknown: '모름',
      timeHint: '시간을 알면 사주 8글자와 차크라의 하우스까지 반영돼 더 정확해집니다.',
      go: '분석하기', again: '다시 입력', share: '이 페이지 공유', copied: '링크를 복사했어요',
      openApp: '5DO 앱에서 듣기', listen: '듣기', inApp: '5DO 앱 라이브러리',
      resultOf: function (n) { return n ? n + '님의 결과' : '나의 결과'; },
      pillars: '타고난 오행', pYear: '연', pMonth: '월', pDay: '일', pHour: '시',
      essence: '나의 본질', yang: '양', yin: '음',
      dist: '오행 분포', none: '없음', many: '많음', count: function (c) { return c + '개'; },
      chars: function (n) { return n + '글자 기준'; },
      needTitle: function (e) { return '채우면 좋은 기운은 <b>' + e + '</b>입니다'; },
      needWhyStrong: '일간의 힘이 강한 편이라, 그 힘을 써 주고 다스리는 기운 가운데 가장 적은 것을 골랐어요.',
      needWhyWeak: '일간의 힘이 약한 편이라, 일간을 북돋는 기운 가운데 가장 적은 것을 골랐어요.',
      needWhyMissing: '사주에 아예 없는 기운이라 먼저 보완을 권해요.',
      brings: '이 기운이 더해지면', daily: '생활 속에서 채우기',
      color: '색', dir: '방향', season: '계절', taste: '맛', habit: '습관', sound: '5DO 사운드',
      chakraTitle: '타고난 차크라', chakraSub: '베딕 점성학 · 행성의 품격(디그니티)',
      archetype: '나의 아키타입', growthTitle: '키우면 좋은 차크라',
      noTimeChakra: '태어난 시간을 모르면 정오로 계산해요. 달의 별자리와 하우스 보정이 빠져 정확도가 떨어집니다.',
      how: '어떻게 계산했나요?',
      howBody: [
        '<b>오행</b> — 5DO 소울코드와 같은 만세력 엔진으로 연·월·일·시 기둥을 세웁니다(절기 기준 월, 입춘 기준 해). 천간과 지지의 대표 오행만 세는 일반적인 방식이며, 지장간 가중치는 쓰지 않습니다.',
        '<b>차크라</b> — 베딕 점성학(라히리 아야남샤)으로 태어난 순간의 행성 위치를 계산하고, 행성-차크라 대응(데이비드 프롤리, <i>Astrology of the Seers</i>)에 따라 점수를 매깁니다: 토성→뿌리, 목성→천골, 화성→태양신경총, 금성→심장, 수성→목, 해·달→제3의 눈.',
        '점수는 행성이 놓인 별자리에서의 품격(고양·자기 자리·우호·중립·비우호·약화)이 기본이고, 태양에 너무 가까우면(연소) 낮추며, 태어난 시간을 알 때만 하우스(1·4·5·7·9·10 가산, 6·8·12 감산)를 반영합니다.',
        '크라운에는 대응 행성이 없어, 나머지 여섯 차크라가 얼마나 고른지와 평균적으로 얼마나 강한지를 반씩 섞어 계산합니다.'
      ],
      disclaimer: '전통 명리학과 베딕 점성학의 상징 체계에 따른 참고용 해석입니다. 의학적·과학적 진단이 아니며, 건강이나 중요한 결정은 전문가와 상의하세요.',
      required: '생년월일을 확인해 주세요.',
      lunarFail: '해당 음력 날짜를 찾지 못했어요. 윤달 여부를 확인해 주세요.',
      engineFail: '계산 엔진을 불러오지 못했어요. 새로고침해 주세요.',
      dignity: { exalted: '고양', moolatrikona: '물라트리코나', own: '자기 자리', friend: '우호', neutral: '중립', enemy: '비우호', debilitated: '약화' },
      combust: '연소', planet: { Sun: '태양', Moon: '달', Mars: '화성', Mercury: '수성', Jupiter: '목성', Venus: '금성', Saturn: '토성' },
      evenness: '고른 정도 · 평균',
    },
    en: {
      title: '5 Elements', heroTitle: 'Your 5 Elements & Chakra Balance',
      heroSub: 'From your birth date: how the five elements are spread through your Korean saju chart, and your chakra balance read through Vedic astrology. Free, and nothing you enter leaves this device.',
      name: 'Name', namePh: 'Optional', cal: 'Calendar', solar: 'Solar', lunar: 'Lunar', leap: 'Leap month',
      birth: 'Date of birth', y: 'Year', m: 'Month', d: 'Day', time: 'Time of birth', unknown: 'Unknown',
      timeHint: 'With a birth time the chart uses all 8 characters and the Vedic houses, so it reads more precisely.',
      go: 'Analyse', again: 'Start over', share: 'Share this page', copied: 'Link copied',
      openApp: 'Listen in 5DO', listen: 'Play', inApp: '5DO library',
      resultOf: function (n) { return n ? n + "'s reading" : 'Your reading'; },
      pillars: 'Your innate elements', pYear: 'Year', pMonth: 'Month', pDay: 'Day', pHour: 'Hour',
      essence: 'Your core element', yang: 'Yang', yin: 'Yin',
      dist: 'Element spread', none: 'absent', many: 'strong', count: function (c) { return String(c); },
      chars: function (n) { return 'of ' + n + ' characters'; },
      needTitle: function (e) { return 'The element to bring in is <b>' + e + '</b>'; },
      needWhyStrong: 'Your day master is on the strong side, so we picked the scarcest of the elements that use and temper that strength.',
      needWhyWeak: 'Your day master is on the light side, so we picked the scarcest of the elements that support it.',
      needWhyMissing: 'It is entirely absent from your chart, so it comes first.',
      brings: 'What it adds', daily: 'Bringing it into daily life',
      color: 'Colour', dir: 'Direction', season: 'Season', taste: 'Taste', habit: 'Habit', sound: '5DO sound',
      chakraTitle: 'Your innate chakras', chakraSub: 'Vedic astrology · planetary dignity',
      archetype: 'Your archetype', growthTitle: 'The chakra to grow',
      noTimeChakra: 'With no birth time we use noon. The Moon’s sign may be off and houses are left out, so this is rougher.',
      how: 'How is this calculated?',
      howBody: [
        '<b>Five elements</b> — the four pillars come from the same 만세력 engine as 5DO Soul Code (months by solar term, the year turning at Ipchun). We count the main element of each stem and branch, the common simple method, without hidden-stem weighting.',
        '<b>Chakras</b> — planet positions at birth are computed in Vedic (Lahiri sidereal) astrology and scored through one documented planet–chakra correspondence (David Frawley, <i>Astrology of the Seers</i>): Saturn→Root, Jupiter→Sacral, Mars→Solar plexus, Venus→Heart, Mercury→Throat, Sun & Moon→Third eye.',
        'The base score is the planet’s dignity in its sign (exalted, own, friendly, neutral, unfriendly, debilitated). Being too close to the Sun (combust) lowers it, and houses (1, 4, 5, 7, 9, 10 up; 6, 8, 12 down) count only when the birth time is known.',
        'The crown has no planet in this scheme, so it is scored half on how even the other six are and half on how strong they are on average.'
      ],
      disclaimer: 'A reflective reading drawn from the symbolic systems of Korean saju and Vedic astrology. It is not a medical or scientific assessment; talk to a professional about health or important decisions.',
      required: 'Please check the date of birth.',
      lunarFail: 'That lunar date does not exist. Check the leap-month setting.',
      engineFail: 'The calculation engine did not load. Please refresh.',
      dignity: { exalted: 'exalted', moolatrikona: 'moolatrikona', own: 'own sign', friend: 'friendly', neutral: 'neutral', enemy: 'unfriendly', debilitated: 'debilitated' },
      combust: 'combust', planet: { Sun: 'Sun', Moon: 'Moon', Mars: 'Mars', Mercury: 'Mercury', Jupiter: 'Jupiter', Venus: 'Venus', Saturn: 'Saturn' },
      evenness: 'evenness · average',
    }
  };

  var SHICHEN = [
    ['자시 子', 'Zi 子', '23:00–00:59'], ['축시 丑', 'Chou 丑', '01:00–02:59'], ['인시 寅', 'Yin 寅', '03:00–04:59'],
    ['묘시 卯', 'Mao 卯', '05:00–06:59'], ['진시 辰', 'Chen 辰', '07:00–08:59'], ['사시 巳', 'Si 巳', '09:00–10:59'],
    ['오시 午', 'Wu 午', '11:00–12:59'], ['미시 未', 'Wei 未', '13:00–14:59'], ['신시 申', 'Shen 申', '15:00–16:59'],
    ['유시 酉', 'You 酉', '17:00–18:59'], ['술시 戌', 'Xu 戌', '19:00–20:59'], ['해시 亥', 'Hai 亥', '21:00–22:59']
  ];

  var ELEMENT = {
    wood:  { ko: '목', en: 'Wood',  hj: '木', icon: '🌿', color: '#4ADE80',
             nature: { ko: '곧게 자라는 나무의 기운 — 시작하고 뻗어 나가는 힘', en: 'The energy of a growing tree — to begin and to reach outward' },
             brings: { ko: ['새 일을 시작할 추진력', '앞을 내다보는 계획성', '사람을 품는 너그러움'], en: ['Drive to start something new', 'Foresight and planning', 'Generosity toward others'] },
             fill: { color: { ko: '초록 · 청록', en: 'Green, teal' }, dir: { ko: '동쪽', en: 'East' }, season: { ko: '봄', en: 'Spring' },
                     taste: { ko: '신맛', en: 'Sour' }, habit: { ko: '아침 산책, 식물 돌보기, 새 계획 적기', en: 'Morning walks, tending plants, writing a new plan' } },
             track: ['Nature_Resonance', 'forest_bathing_432hz.mp3', '삼림욕 치유음', 'Forest Bathing Healing Sounds'] },
    fire:  { ko: '화', en: 'Fire',  hj: '火', icon: '🔥', color: '#F87171',
             nature: { ko: '위로 타오르는 불의 기운 — 드러내고 밝히는 힘', en: 'The energy of rising flame — to show and to light up' },
             brings: { ko: ['마음을 드러내는 표현력', '일을 데우는 열정', '사람을 모으는 밝음'], en: ['Ease of expression', 'Warmth and enthusiasm', 'A brightness that draws people in'] },
             fill: { color: { ko: '빨강 · 주황', en: 'Red, orange' }, dir: { ko: '남쪽', en: 'South' }, season: { ko: '여름', en: 'Summer' },
                     taste: { ko: '쓴맛', en: 'Bitter' }, habit: { ko: '햇볕 쬐기, 대화와 표현, 가벼운 유산소', en: 'Sunlight, conversation, light cardio' } },
             track: ['Solfeggio_Frequencies', '528hz.mp3', '솔페지오 528Hz', 'Solfeggio 528Hz'] },
    earth: { ko: '토', en: 'Earth', hj: '土', icon: '⛰️', color: '#FBBF24',
             nature: { ko: '모든 것을 받쳐 주는 흙의 기운 — 중심을 잡고 품는 힘', en: 'The energy of the ground — to hold the centre and to contain' },
             brings: { ko: ['흔들리지 않는 안정감', '믿고 맡길 수 있는 신뢰', '사이를 잇는 중재력'], en: ['Steadiness', 'Trustworthiness', 'A gift for mediation'] },
             fill: { color: { ko: '노랑 · 황토', en: 'Yellow, ochre' }, dir: { ko: '중앙', en: 'Centre' }, season: { ko: '환절기', en: 'Turn of seasons' },
                     taste: { ko: '단맛', en: 'Sweet' }, habit: { ko: '맨발 걷기, 규칙적인 식사, 정리정돈', en: 'Barefoot walks, regular meals, tidying' } },
             track: ['Nature_Resonance', 'Earth_Schumann.mp3', '지구 슈만 공명', 'Earth Schumann'] },
    metal: { ko: '금', en: 'Metal', hj: '金', icon: '🔔', color: '#CBD5E1',
             nature: { ko: '단단하게 맺는 쇠의 기운 — 거르고 매듭짓는 힘', en: 'The energy of refined metal — to sift and to finish' },
             brings: { ko: ['끊고 맺는 결단력', '흔들리지 않는 원칙', '끝까지 마무리하는 힘'], en: ['Decisiveness', 'Clear principles', 'Follow-through'] },
             fill: { color: { ko: '흰색 · 은색', en: 'White, silver' }, dir: { ko: '서쪽', en: 'West' }, season: { ko: '가을', en: 'Autumn' },
                     taste: { ko: '매운맛', en: 'Pungent' }, habit: { ko: '깊은 호흡, 비우고 정리하기, 싱잉볼 소리', en: 'Deep breathing, decluttering, singing-bowl tones' } },
             track: ['Crystal_Frequencies', 'Clear_Quartz_Master_Field.mp3', '클리어 쿼츠 마스터 필드', 'Clear Quartz Master Field'] },
    water: { ko: '수', en: 'Water', hj: '水', icon: '💧', color: '#60A5FA',
             nature: { ko: '낮은 곳으로 흐르는 물의 기운 — 스며들고 지혜를 모으는 힘', en: 'The energy of flowing water — to adapt and to gather wisdom' },
             brings: { ko: ['상황에 맞추는 유연함', '깊이 보는 통찰', '쉬어 갈 줄 아는 여유'], en: ['Flexibility', 'Depth of insight', 'The ability to rest'] },
             fill: { color: { ko: '검정 · 남색', en: 'Black, navy' }, dir: { ko: '북쪽', en: 'North' }, season: { ko: '겨울', en: 'Winter' },
                     taste: { ko: '짠맛', en: 'Salty' }, habit: { ko: '충분한 잠, 명상, 물가 산책', en: 'Enough sleep, meditation, walks by water' } },
             track: ['Nature_Resonance', 'Water_Consciousness.mp3', '물의 의식', 'Water Consciousness'] }
  };

  // 5D Healing's own element symbols (design/symbols/elements, 256px cut-downs).
  function symImg(src, cls) {
    return '<img class="sym' + (cls ? ' ' + cls : '') + '" src="' + src + '" alt="" aria-hidden="true" width="256" height="256" decoding="async">';
  }
  function sym(e, cls) { return symImg('/assets/ohaeng/' + e + '.png', cls); }
  // 5D Healing's own chakra symbols (design/symbols/chakras, chakra1 = root … chakra7 = crown).
  function chSym(n, cls) { return symImg('/assets/chakra/chakra' + n + '.png', cls); }

  // The ten day masters (일간), by stem index.
  var STEM_IMAGE = [
    { ko: '큰 나무', en: 'a tall tree', d: { ko: '곧고 우직하게 위로 자라며, 한번 정한 방향을 오래 밀고 갑니다.', en: 'Grows straight and steady, and keeps to a direction once chosen.' } },
    { ko: '꽃과 덩굴', en: 'flowers and vines', d: { ko: '부드럽게 휘어지며 틈을 찾아 뻗어 갑니다. 적응력과 친화력이 장점입니다.', en: 'Bends and finds its way through gaps; adaptable and easy to be with.' } },
    { ko: '태양', en: 'the sun', d: { ko: '숨김없이 밝고 따뜻해, 있는 곳을 환하게 만듭니다.', en: 'Open, bright and warm — it lights up wherever it is.' } },
    { ko: '촛불', en: 'a candle flame', d: { ko: '은은하지만 깊이 비추며, 섬세하게 마음을 살핍니다.', en: 'Quiet but penetrating light; attentive to feeling.' } },
    { ko: '큰 산', en: 'a mountain', d: { ko: '묵직하게 자리를 지키며, 사람들이 기대어 쉬는 사람입니다.', en: 'Holds its ground; others come to lean on it.' } },
    { ko: '논밭', en: 'fertile field', d: { ko: '받아들이고 길러 내는 힘이 있어, 돌보고 키우는 데 강합니다.', en: 'Receives and nurtures; strong at tending and growing things.' } },
    { ko: '바위 · 원석', en: 'raw ore', d: { ko: '강직하고 의리 있으며, 단련될수록 빛이 납니다.', en: 'Upright and loyal; the more it is tempered, the more it shines.' } },
    { ko: '보석', en: 'a cut gem', d: { ko: '섬세하고 기준이 분명해, 다듬어진 아름다움을 압니다.', en: 'Refined, with clear standards and an eye for finish.' } },
    { ko: '큰 강 · 바다', en: 'a great river', d: { ko: '넓게 품고 멀리 흘러가며, 생각의 스케일이 큽니다.', en: 'Wide and far-reaching; thinks on a large scale.' } },
    { ko: '이슬 · 비', en: 'rain and dew', d: { ko: '조용히 스며들어 적시며, 직관과 공감이 깊습니다.', en: 'Seeps in quietly; deep intuition and empathy.' } }
  ];

  var CHAKRA = {
    root:     { n: 1, ko: '뿌리', en: 'Root', sa: 'Muladhara', color: '#EF4444',
                arch: { ko: '대지의 수호자', en: 'The Steward' },
                desc: { ko: '꾸준함과 책임감이 바탕인 사람. 맡은 일을 끝까지 지키고 주변에 안정감을 줍니다.', en: 'Grounded in persistence and responsibility; sees things through and steadies those around them.' },
                grow: { ko: '몸의 감각으로 돌아오기 — 맨발로 땅 딛기, 규칙적인 잠, 천천히 걷기.', en: 'Come back to the body — bare feet on the ground, regular sleep, slow walks.' },
                track: ['Chakra_Activation', 'Chakra1_Root.mp3', '뿌리 챠크라', 'Root Chakra'] },
    sacral:   { n: 2, ko: '천골', en: 'Sacral', sa: 'Svadhisthana', color: '#F97316',
                arch: { ko: '흐름의 창조자', en: 'The Creator' },
                desc: { ko: '즐거움과 영감에서 힘을 얻는 사람. 배우고 나누며 삶을 넓혀 갑니다.', en: 'Draws energy from joy and inspiration; widens life by learning and sharing.' },
                grow: { ko: '즐거움을 허락하기 — 춤, 물가, 손으로 만드는 놀이.', en: 'Allow pleasure — dance, water, making things by hand.' },
                track: ['Chakra_Activation', 'Chakra2_Sacral.mp3', '천골 챠크라', 'Sacral Chakra'] },
    solar:    { n: 3, ko: '태양신경총', en: 'Solar plexus', sa: 'Manipura', color: '#EAB308',
                arch: { ko: '불꽃의 개척자', en: 'The Pioneer' },
                desc: { ko: '결단하고 행동으로 옮기는 사람. 길이 없으면 만들어 갑니다.', en: 'Decides and acts; makes a path where there is none.' },
                grow: { ko: '작은 결정 하나를 오늘 끝내기, 배로 하는 호흡, 햇볕.', en: 'Finish one small decision today, belly breathing, sunlight.' },
                track: ['Chakra_Activation', 'Chakra3_Solar.mp3', '태양신경총 챠크라', 'Solar Plexus Chakra'] },
    heart:    { n: 4, ko: '심장', en: 'Heart', sa: 'Anahata', color: '#22C55E',
                arch: { ko: '연결의 치유자', en: 'The Healer' },
                desc: { ko: '아름다움과 관계 속에서 빛나는 사람. 곁에 있는 이를 편안하게 합니다.', en: 'Shines through beauty and relationship; puts the people nearby at ease.' },
                grow: { ko: '나에게도 다정하기 — 감사 일기, 가슴을 여는 스트레칭.', en: 'Be kind to yourself too — a gratitude note, chest-opening stretches.' },
                track: ['Chakra_Activation', 'Chakra4_Heart.mp3', '심장 챠크라', 'Heart Chakra'] },
    throat:   { n: 5, ko: '목', en: 'Throat', sa: 'Vishuddha', color: '#3B82F6',
                arch: { ko: '진실의 전달자', en: 'The Messenger' },
                desc: { ko: '생각을 말과 글로 엮는 사람. 배우고 전하는 일에서 힘이 납니다.', en: 'Weaves thought into words; energised by learning and passing it on.' },
                grow: { ko: '소리 내기 — 허밍, 노래, 하고 싶던 말 한 줄 쓰기.', en: 'Use your voice — humming, singing, one line you have wanted to say.' },
                track: ['Chakra_Activation', 'Chakra5_Throat.mp3', '목 챠크라', 'Throat Chakra'] },
    thirdEye: { n: 6, ko: '제3의 눈', en: 'Third eye', sa: 'Ajna', color: '#6366F1',
                arch: { ko: '통찰의 현자', en: 'The Seer' },
                desc: { ko: '보이지 않는 흐름을 읽는 사람. 직관과 이성이 함께 움직입니다.', en: 'Reads the currents beneath the surface; intuition and reason move together.' },
                grow: { ko: '고요히 바라보기 — 촛불 응시, 꿈 기록, 화면 없는 저녁.', en: 'Look quietly — candle gazing, a dream journal, an evening without screens.' },
                track: ['Chakra_Activation', 'Chakra6_ThirdEye.mp3', '제3의 눈 챠크라', 'Third Eye Chakra'] },
    crown:    { n: 7, ko: '크라운', en: 'Crown', sa: 'Sahasrara', color: '#A855F7',
                arch: { ko: '균형의 순례자', en: 'The Pilgrim' },
                desc: { ko: '어느 한쪽으로 치우치지 않은 사람. 여러 기운을 고르게 쓰며 큰 그림을 봅니다.', en: 'Leans no one way; draws evenly on many energies and sees the whole.' },
                grow: { ko: '', en: '' },
                track: ['Chakra_Activation', 'Chakra7_Crown.mp3', '크라운 챠크라', 'Crown Chakra'] }
  };

  // ── helpers ────────────────────────────────────────────────────
  function $(s) { return document.querySelector(s); }
  function t(k) { return T[LANG][k]; }
  function L(o) { return o ? (o[LANG] != null ? o[LANG] : o.ko) : ''; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function elName(e) { var x = ELEMENT[e]; return LANG === 'ko' ? x.ko + '(' + x.hj + ')' : x.en + ' ' + x.hj; }

  // Track titles: live from meta.json when it answers, else the built-in name.
  var META = null;
  function loadMeta() {
    if (META) return;
    META = {};
    fetch(META_URL + '?v=' + Math.floor(Date.now() / 3600000)).then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (m) { META = m || {}; }).catch(function () {});
  }
  function trackTitle(tr) {
    var m = META && META[tr[0] + '/' + tr[1]];
    if (m) return LANG === 'ko' ? (m.title_ko || tr[2]) : (m.title_en || tr[3]);
    return LANG === 'ko' ? tr[2] : tr[3];
  }
  function trackButton(tr) {
    var label = IN_APP ? t('listen') : t('openApp');
    return '<button class="track" type="button" data-folder="' + esc(tr[0]) + '" data-file="' + esc(tr[1]) + '">' +
      '<span class="track-play" aria-hidden="true">▶</span><span class="track-name">' + esc(trackTitle(tr)) + '</span>' +
      '<span class="track-cta">' + label + '</span></button>';
  }

  // ── form ───────────────────────────────────────────────────────
  function fillSelect(sel, from, to, pick, suffix) {
    sel.innerHTML = '';
    var step = from <= to ? 1 : -1;
    for (var v = from; step > 0 ? v <= to : v >= to; v += step) {
      var o = document.createElement('option'); o.value = v; o.textContent = v + (suffix || '');
      if (v === pick) o.selected = true; sel.appendChild(o);
    }
  }
  function daysIn(y, m, lunar) { return lunar ? 30 : new Date(y, m, 0).getDate(); }
  function syncDays() {
    var y = +$('#fy').value, m = +$('#fm').value, d = +$('#fd').value;
    fillSelect($('#fd'), 1, daysIn(y, m, $('#calLunar').checked), Math.min(d || 1, daysIn(y, m, $('#calLunar').checked)));
  }
  function buildTimeOptions(pick) {
    var sel = $('#ft'); sel.innerHTML = '';
    var o = document.createElement('option'); o.value = '-1'; o.textContent = t('unknown'); sel.appendChild(o);
    SHICHEN.forEach(function (s, i) {
      var op = document.createElement('option'); op.value = String(i);
      op.textContent = (LANG === 'ko' ? s[0] : s[1]) + '  ' + s[2]; sel.appendChild(op);
    });
    sel.value = String(pick == null ? -1 : pick);
  }
  function readSaved() { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (_) { return null; } }
  function initForm() {
    var saved = readSaved() || {};
    var now = new Date().getFullYear();
    fillSelect($('#fy'), now, 1930, saved.y || 1990);
    fillSelect($('#fm'), 1, 12, saved.m || 1);
    fillSelect($('#fd'), 1, 31, saved.d || 1);
    if (saved.name) $('#fname').value = saved.name;
    if (saved.lunar) $('#calLunar').checked = true;
    if (saved.leap) $('#fleap').checked = true;
    buildTimeOptions(saved.t);
    syncLunar(); syncDays();
    $('#fy').addEventListener('change', syncDays);
    $('#fm').addEventListener('change', syncDays);
    $('#calSolar').addEventListener('change', function () { syncLunar(); syncDays(); });
    $('#calLunar').addEventListener('change', function () { syncLunar(); syncDays(); });
    $('#form').addEventListener('submit', function (e) { e.preventDefault(); analyse(); });
  }
  function syncLunar() { $('#leapRow').hidden = !$('#calLunar').checked; }

  // ── analyse ────────────────────────────────────────────────────
  var LAST = null;
  function analyse() {
    var err = $('#formErr'); err.textContent = '';
    if (typeof window.calcSajuAccurate !== 'function' || typeof window.calcVedic !== 'function' || !Core) { err.textContent = t('engineFail'); return; }
    var input = { name: $('#fname').value.trim().slice(0, 30), y: +$('#fy').value, m: +$('#fm').value, d: +$('#fd').value,
                  lunar: $('#calLunar').checked, leap: $('#fleap').checked, t: +$('#ft').value };
    if (!input.y || !input.m || !input.d) { err.textContent = t('required'); return; }
    var y = input.y, m = input.m, d = input.d;
    if (input.lunar) {
      var k = new window.KoreanLunarCalendar();
      if (!k.setLunarDate(y, m, d, input.leap)) { err.textContent = t('lunarFail'); return; }
      var s = k.getSolarCalendar(); y = s.year; m = s.month; d = s.day;
    }
    try { localStorage.setItem(STORE, JSON.stringify(input)); } catch (_) {}
    var hourStr = Core.hourStrFromShichen(input.t);
    var hasTime = !!hourStr;
    var five = Core.fiveElements(window.calcSajuAccurate(y, m, d, hourStr), hasTime);
    var vedic = window.calcVedic(y, m, d, hourStr || '12:00');
    var chakra = vedic ? Core.chakraBalance(vedic, hasTime) : null;
    LAST = { input: input, five: five, chakra: chakra };
    render();
    $('#form').hidden = true; $('#hero').hidden = true;
    $('#result').hidden = false;
    toTop();
  }

  // ── render ─────────────────────────────────────────────────────
  function render() {
    if (!LAST) return;
    var f = LAST.five, c = LAST.chakra, h = '';
    var dm = f.dayMaster, dmEl = ELEMENT[dm.element], img = STEM_IMAGE[dm.stem];

    h += '<p class="eyebrow">' + esc(t('resultOf')(LAST.input.name)) + '</p>';

    // pillars
    var heads = [t('pYear'), t('pMonth'), t('pDay'), t('pHour')];
    h += '<section class="card"><h2 class="card-title">' + t('pillars') + '</h2><div class="pillars">';
    f.pillars.slice().reverse().forEach(function (p, i, arr) {
      var idx = arr.length - 1 - i;
      h += '<div class="pillar' + (idx === 2 ? ' is-day' : '') + '"><span class="pillar-head">' + heads[idx] + '</span>' +
        '<span class="pillar-ch" style="color:' + ELEMENT[p.stemEl].color + '">' + p.hanja.charAt(0) + '</span>' +
        '<span class="pillar-ch" style="color:' + ELEMENT[p.branchEl].color + '">' + p.hanja.charAt(1) + '</span>' +
        (LANG === 'ko' ? '<span class="pillar-ko">' + p.ko + '</span>' : '') + '</div>';
    });
    h += '</div></section>';

    // essence
    h += '<section class="card essence" style="--el:' + dmEl.color + '"><div class="essence-icon">' + sym(dm.element) + '</div><div>' +
      '<p class="card-kicker">' + t('essence') + '</p>' +
      '<h2 class="essence-title">' + dm.hanja + ' · ' + (dm.yang ? t('yang') : t('yin')) + (LANG === 'en' ? ' ' : '') + elName(dm.element) + ' — ' + esc(L(img)) + '</h2>' +
      '<p class="muted">' + esc(L(img.d)) + '</p><p class="muted small">' + esc(L(dmEl.nature)) + '</p></div></section>';

    // distribution
    var max = Math.max.apply(null, Core.ELEMENTS.map(function (e) { return f.counts[e]; }));
    h += '<section class="card"><div class="card-head"><h2 class="card-title">' + t('dist') + '</h2><span class="tag">' + t('chars')(f.total) + '</span></div><div class="bars">';
    Core.ELEMENTS.forEach(function (e) {
      var x = ELEMENT[e], n = f.counts[e], w = max ? Math.max(n ? 8 : 0, n / max * 100) : 0;
      var badge = n === 0 ? '<span class="badge badge-none">' + t('none') + '</span>' : (n >= 3 ? '<span class="badge badge-many">' + t('many') + '</span>' : '');
      h += '<div class="bar-row"><span class="bar-label">' + sym(e, 'sym-sm') + ' ' + (LANG === 'ko' ? x.ko : x.en) + badge + '</span>' +
        '<span class="bar-track"><span class="bar-fill" style="--w:' + w + '%;background:' + x.color + '"></span></span>' +
        '<span class="bar-val">' + t('count')(n) + ' · ' + f.percent[e] + '%</span></div>';
    });
    h += '</div></section>';

    // needed element
    var ne = ELEMENT[f.needed];
    var why = f.counts[f.needed] === 0 ? t('needWhyMissing') : (f.strong ? t('needWhyStrong') : t('needWhyWeak'));
    h += '<section class="card need" style="--el:' + ne.color + '"><div class="need-icon">' + sym(f.needed) + '</div>' +
      '<h2 class="need-title">' + t('needTitle')(elName(f.needed)) + '</h2><p class="muted small center">' + why + '</p>' +
      '<h3 class="sub">' + t('brings') + '</h3><ul class="list">' + L(ne.brings).map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul>' +
      '<h3 class="sub">' + t('daily') + '</h3><dl class="facts">';
    ['color', 'dir', 'season', 'taste', 'habit'].forEach(function (k) { h += '<dt>' + t(k) + '</dt><dd>' + esc(L(ne.fill[k])) + '</dd>'; });
    h += '</dl><h3 class="sub">' + t('sound') + '</h3>' + trackButton(ne.track) + '</section>';

    // chakra
    if (c) {
      var A = CHAKRA[c.archetype], G = CHAKRA[c.growth];
      h += '<section class="card chakra"><div class="card-head"><h2 class="card-title">' + t('chakraTitle') + '</h2><span class="tag">' + t('chakraSub') + '</span></div>';
      h += '<div class="arch" style="--ch:' + A.color + '"><div class="arch-sym">' + chSym(A.n) + '</div><div><p class="card-kicker">' + t('archetype') + '</p>' +
        '<h3 class="arch-name">' + esc(L(A.arch)) + '</h3><p class="arch-sub">' + A.n + '. ' + esc(L(A)) + ' · ' + A.sa + '</p>' +
        '<p class="muted">' + esc(L(A.desc)) + '</p></div></div><div class="chakra-bars">';
      c.chakras.slice().reverse().forEach(function (k) {
        var C = CHAKRA[k.key];
        var who = k.planets.length ? k.planets.map(function (p) {
          var g = c.graha[p];
          return t('planet')[p] + ' ' + t('dignity')[g.dignity] + (g.notes.indexOf('combust') >= 0 ? ' · ' + t('combust') : '');
        }).join(' / ') : t('evenness');
        h += '<div class="ch-row' + (k.key === c.archetype ? ' is-lead' : '') + (k.key === c.growth ? ' is-grow' : '') + '">' +
          '<span class="ch-ic">' + chSym(C.n, 'sym-sm') + '</span>' +
          '<span class="ch-name">' + esc(L(C)) + '<small>' + esc(who) + '</small></span>' +
          '<span class="bar-track"><span class="bar-fill" style="--w:' + k.score + '%;background:' + C.color + '"></span></span>' +
          '<span class="bar-val">' + k.score + '</span></div>';
      });
      h += '</div>';
      h += '<div class="grow" style="--ch:' + G.color + '"><div class="grow-head"><div class="grow-sym">' + chSym(G.n) + '</div><div><p class="card-kicker">' + t('growthTitle') + '</p>' +
        '<h3 class="grow-name">' + G.n + '. ' + esc(L(G)) + ' <span class="muted">' + G.sa + '</span></h3></div></div>' +
        '<p class="muted">' + esc(L(G.grow)) + '</p>' + trackButton(G.track) + '</div>';
      if (!c.hasTime) h += '<p class="note">' + t('noTimeChakra') + '</p>';
      h += '<details class="how"><summary>' + t('how') + '</summary>' + t('howBody').map(function (p) { return '<p>' + p + '</p>'; }).join('') + '</details>';
      h += '</section>';
    }

    h += '<p class="disclaimer">' + t('disclaimer') + '</p>';
    h += '<div class="actions"><button type="button" class="btn btn-ghost" id="again">' + t('again') + '</button>' +
      '<button type="button" class="btn btn-ghost" id="share">' + t('share') + '</button>' +
      (IN_APP ? '' : '<a class="btn btn-primary" href="' + APP_URL + '"' + (FOREIGN ? ' target="_blank" rel="noopener"' : '') + '>' + t('openApp') + '</a>') + '</div>';

    $('#result').innerHTML = h;
    requestAnimationFrame(function () { $('#result').classList.add('in'); });
    $('#again').addEventListener('click', function () {
      $('#result').hidden = true; $('#result').classList.remove('in'); $('#form').hidden = false; $('#hero').hidden = false;
      toTop();
    });
    $('#share').addEventListener('click', share);
    Array.prototype.forEach.call(document.querySelectorAll('.track'), function (b) {
      b.addEventListener('click', function () { playTrack(b.getAttribute('data-folder'), b.getAttribute('data-file')); });
    });
  }

  function playTrack(folder, file) {
    if (IN_APP) {
      window.parent.postMessage({ type: 'playTrack', folder: folder, file: file }, location.origin);
    } else if (FOREIGN) {
      window.open(APP_URL, '_blank', 'noopener');   // keep the host page; no track deep link yet
    } else {
      location.href = APP_URL;
    }
  }

  // Scroll to the top of the reading. Inside a host site the iframe is sized
  // to its content, so scrolling inside it does nothing — ask the host.
  function toTop() {
    var smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
    if (FOREIGN) { try { window.parent.postMessage({ type: '5do-ohaeng:top' }, '*'); } catch (_) {} }
  }

  // Report content height to a foreign host (see the snippet in
  // docs/ohaeng-embed.md). '*' is fine: a pixel height is all it carries.
  function reportHeight() {
    if (!FOREIGN) return;
    // body, not documentElement: the root's scrollHeight is never less than
    // the iframe's own height, so the frame could grow but never shrink back.
    var h = Math.ceil(document.body.getBoundingClientRect().height);
    if (h === reportHeight.last) return;
    reportHeight.last = h;
    try { window.parent.postMessage({ type: '5do-ohaeng:height', height: h }, '*'); } catch (_) {}
  }

  function share() {
    var url = PAGE_URL + (LANG === 'en' ? '?lang=en' : '');
    if (navigator.share) { navigator.share({ title: '5DO · ' + t('heroTitle'), url: url }).catch(function () {}); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () {
      var b = $('#share'); var o = b.textContent; b.textContent = t('copied'); setTimeout(function () { b.textContent = o; }, 1600);
    });
  }

  // ── language ───────────────────────────────────────────────────
  function applyLang() {
    document.documentElement.lang = LANG;
    Array.prototype.forEach.call(document.querySelectorAll('[data-t]'), function (el) {
      var v = t(el.getAttribute('data-t')); if (typeof v === 'string') el.textContent = v;
    });
    $('#fname').placeholder = t('namePh');
    var keep = $('#ft').value; buildTimeOptions(keep === '' ? -1 : +keep);
    Array.prototype.forEach.call(document.querySelectorAll('.lang-pick button'), function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-lang') === LANG ? 'true' : 'false');
    });
    document.title = (LANG === 'ko' ? '간단 오행 · 차크라 밸런스 — 5DO' : '5 Elements & Chakra Balance — 5DO');
    render();
  }
  function setLang(l) {
    if (l !== 'ko' && l !== 'en') return;
    LANG = l; applyLang();
  }

  function init() {
    if (EMBED) document.documentElement.classList.add('embed');
    if (FOREIGN) document.documentElement.classList.add('foreign');
    if (FOREIGN) Array.prototype.forEach.call(document.querySelectorAll('footer a'), function (x) { x.target = '_blank'; x.rel = 'noopener'; });
    initForm();
    applyLang();
    loadMeta();
    Array.prototype.forEach.call(document.querySelectorAll('.lang-pick button'), function (b) {
      b.addEventListener('click', function () { setLang(b.getAttribute('data-lang')); });
    });
    window.addEventListener('message', function (e) {
      if (e.origin !== location.origin) return;
      if (e.data && e.data.type === 'setLang') setLang(e.data.lang);
    });
    if (IN_APP) { try { window.parent.postMessage({ type: 'requestLang' }, location.origin); } catch (_) {} }
    if (FOREIGN) {
      if (window.ResizeObserver) new ResizeObserver(reportHeight).observe(document.body);
      window.addEventListener('load', reportHeight);
      reportHeight();
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
