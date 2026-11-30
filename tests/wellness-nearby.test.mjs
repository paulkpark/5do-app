import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WELLNESS_CATEGORIES, isExcluded, parseNearbyQuery, mergePlaces, createNearbySearch,
} from '../services/wellness.js';

// The owner's scope cut (2026-11-30): wellness is vast, so plain saunas,
// bathhouses, massage, gyms and pilates are out; medical is out on principle.
test('excluded kinds never make it into results', () => {
  for (const n of ['스파랜드 사우나', '○○목욕탕', '힐링 마사지', '파워 헬스장', '바디 필라테스', '행복한의원', '강남피부과']) {
    assert.equal(isExcluded(n), true, n);
  }
  assert.equal(isExcluded('고요 싱잉볼 스튜디오', '서비스,산업 > 교육'), false);
  assert.equal(isExcluded('숲속 명상센터'), false);
});

test('a yoga studio that also teaches pilates is still a yoga studio', () => {
  assert.equal(isExcluded('아침 요가&필라테스'), false);
  assert.equal(isExcluded('아침 필라테스'), true);
});

test('no category keyword searches for something the owner excluded', () => {
  const words = WELLNESS_CATEGORIES.flatMap((c) => c.keywords).join(' ');
  assert.doesNotMatch(words, /사우나|목욕|마사지|헬스|필라테스|스파/);
});

test('every category names a 5DO library folder', () => {
  for (const c of WELLNESS_CATEGORIES) assert.match(c.folder, /^[A-Z][A-Za-z_]+$/, c.key);
});

test('query parsing: Korea only, radius clamped, categories filtered', () => {
  assert.ok(parseNearbyQuery({}).error);
  assert.ok(parseNearbyQuery({ lat: '126.97', lng: '37.56' }).error, 'swapped lat/lng must fail loudly');
  const ok = parseNearbyQuery({ lat: '37.5665', lng: '126.978', radius: '99999', categories: 'yoga,bogus' });
  assert.equal(ok.radius, 20000);
  assert.deepEqual(ok.categories, ['yoga']);
  assert.equal(parseNearbyQuery({ lat: 37.5, lng: 127 }).radius, 3000);
  assert.ok(parseNearbyQuery({ lat: 37.5, lng: 127, categories: 'bogus' }).error);
});

const doc = (id, name, dist, extra = {}) => ({
  id, place_name: name, distance: String(dist), x: '126.98', y: '37.56',
  address_name: '서울 중구', road_address_name: '서울 중구 세종대로 110', place_url: 'https://place.map.kakao.com/' + id,
  category_name: '', ...extra,
});

test('merge dedupes by Kakao id across keywords and sorts by distance', () => {
  const places = mergePlaces([
    { categoryKey: 'sound', documents: [doc('1', '고요 싱잉볼', 800), doc('2', '사운드 힐링룸', 200)] },
    { categoryKey: 'meditation', documents: [doc('1', '고요 싱잉볼', 800), doc('3', '찜질방 명상실', 50)] },
  ]);
  assert.deepEqual(places.map((p) => p.id), ['2', '1']);
  assert.deepEqual(places[1].categories, ['sound', 'meditation']);
  assert.equal(places[1].folder, 'Singing_Bowls', 'first category wins the folder pairing');
  assert.equal(places[1].lat, 37.56);
});

test('search fans out one call per keyword, caches by grid cell, tolerates partial failure', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const q = new URL(url).searchParams.get('query');
    if (q === '명상센터') return { ok: false, status: 500 };
    return { ok: true, json: async () => ({ documents: [doc(q, q + ' 스튜디오', 100)] }) };
  };
  const s = createNearbySearch({ apiKey: 'k', fetchImpl });
  const p = parseNearbyQuery({ lat: 37.5661, lng: 126.978, categories: "sound,meditation" });
  const r1 = await s.search(p);
  assert.equal(calls.length, 4);
  assert.equal(r1.partial, true);
  assert.equal(r1.places.length, 3);
  assert.match(calls[0], /dapi\.kakao\.com\/v2\/local\/search\/keyword\.json/);
  assert.match(calls[0], /x=126\.978&y=37\.5661/, 'Kakao wants x=lng, y=lat');
  const r2 = await s.search({ ...p, lat: p.lat + 0.0001 });
  assert.equal(calls.length, 4, 'same ~100m cell must hit the cache');
  assert.equal(r2.cached, true);
});

test('search without a key reports unconfigured', () => {
  assert.equal(createNearbySearch({ apiKey: '' }).configured, false);
});

// ── Page wiring ─────────────────────────────────────────────────────────────
import fs from 'node:fs';
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('the finder page loads Leaflet from the vendored copy, not a CDN', () => {
  const html = read('public/wellness/index.html');
  assert.doesNotMatch(html, /cdnjs|unpkg|jsdelivr/);
  assert.match(html, /\.\/vendor\/leaflet\/leaflet\.js/);
  assert.match(html, /\.\/vendor\/leaflet\/leaflet\.css/);
  assert.ok(fs.existsSync(new URL('../public/wellness/vendor/leaflet/LICENSE', import.meta.url)));
});

test('the page carries the wellness disclaimer and the no-storage promise', () => {
  const html = read('public/wellness/index.html');
  assert.match(html, /의료 서비스가 아닙니다/);
  assert.match(html, /저장되지 않습니다/);
});

test('the finder asks 5DO to open the paired folder, and 5DO listens', () => {
  assert.match(read('public/wellness/finder.js'), /type: 'openFolder', folder/);
  const app = read('public/5do.html');
  assert.match(app, /e\.data\?\.type === 'openFolder'/);
  assert.match(app, /\/\^\[A-Za-z0-9_\]\+\$\/\.test\(e\.data\.folder\)/, 'folder name must be validated before it touches STATE.path');
});

test('the server never stores coordinates: nearby route reads req.query only', () => {
  const server = read('server.js');
  const route = server.slice(server.indexOf("app.get('/api/wellness/nearby'"), server.indexOf('// Biorhythm helper'));
  assert.match(route, /parseNearbyQuery\(req\.query\)/);
  assert.doesNotMatch(route, /sbAdmin|\.insert\(|\.upsert\(/);
});
