// ─── Wellness Finder service ───
// "What wellness places are near me?" — answered with Kakao Local keyword
// search, fanned out over a short, deliberately narrow category list and merged
// into one de-duplicated, distance-sorted result.
//
// The category list is the product decision, not a technicality. Wellness as a
// search term is enormous; the owner chose (2026-11-30) to leave out plain
// saunas, bathhouses, massage shops, gyms and pilates studios, and anything
// medical is excluded on principle (의료법 — the app never points at treatment).
// Both exclusions live in EXCLUDE below so they are one edit, and so a test can
// pin them.
//
// Each category carries the 5DO library folder it pairs with: that pairing is
// the whole reason the finder lives inside a frequency app rather than beside
// one. Keep the folder keys equal to the Supabase `media` bucket folder names.

export const WELLNESS_CATEGORIES = [
  { key: 'sound',      ko: '사운드 힐링', en: 'Sound healing',   icon: '🔔',
    keywords: ['싱잉볼', '사운드힐링'],        folder: 'Singing_Bowls' },
  { key: 'meditation', ko: '명상',        en: 'Meditation',      icon: '🧘',
    keywords: ['명상', '명상센터'],            folder: 'Brainwave_States' },
  { key: 'yoga',       ko: '요가',        en: 'Yoga',            icon: '🪷',
    keywords: ['요가'],                        folder: 'Chakra_Activation' },
  { key: 'forest',     ko: '치유의 숲',   en: 'Forest bathing',  icon: '🌲',
    keywords: ['치유의숲', '산림욕장'],        folder: 'White_Noise' },
  { key: 'temple',     ko: '템플스테이',  en: 'Temple stay',     icon: '🏯',
    keywords: ['템플스테이'],                  folder: 'Divine_Tunes' },
  { key: 'healing',    ko: '힐링 공간',   en: 'Healing spaces',  icon: '✨',
    keywords: ['힐링센터', '웰니스센터'],      folder: 'Solfeggio_Frequencies' },
];

export const CATEGORY_KEYS = WELLNESS_CATEGORIES.map((c) => c.key);

// Matched against place name + Kakao category path. Medical first, then the
// owner's scope cut. 요가 studios that also say 필라테스 are kept (see isExcluded).
export const EXCLUDE = /병원|의원|한의원|약국|클리닉|의료|성형|피부과|사우나|목욕탕|찜질방|스파랜드|마사지|안마|헬스|피트니스|필라테스|GYM/i;
const YOGA_KEEP = /요가/;

export function isExcluded(name, categoryPath = '') {
  const hay = `${name || ''} ${categoryPath || ''}`;
  if (!EXCLUDE.test(hay)) return false;
  // "요가&필라테스" studios are yoga studios; a pure pilates studio is not.
  if (/필라테스/.test(hay) && YOGA_KEEP.test(hay)
      && !/병원|의원|한의원|약국|클리닉|의료|사우나|목욕탕|찜질방|마사지|안마|헬스|피트니스/.test(hay)) return false;
  return true;
}

// Korea-only for now: reject coordinates far outside the peninsula so a
// mis-ordered lat/lng (a classic) fails loudly instead of returning nothing.
export const KR_BOUNDS = { latMin: 33.0, latMax: 38.7, lngMin: 124.5, lngMax: 132.0 };
export const RADIUS_MIN = 500, RADIUS_MAX = 20000, RADIUS_DEFAULT = 3000;

export function parseNearbyQuery(q = {}) {
  const lat = Number(q.lat), lng = Number(q.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { error: 'lat and lng are required numbers' };
  if (lat < KR_BOUNDS.latMin || lat > KR_BOUNDS.latMax || lng < KR_BOUNDS.lngMin || lng > KR_BOUNDS.lngMax) {
    return { error: 'outside service area (Korea)' };
  }
  let radius = Number(q.radius);
  if (!Number.isFinite(radius)) radius = RADIUS_DEFAULT;
  radius = Math.min(RADIUS_MAX, Math.max(RADIUS_MIN, Math.round(radius)));
  let categories = CATEGORY_KEYS;
  if (typeof q.categories === 'string' && q.categories.trim()) {
    const asked = q.categories.split(',').map((s) => s.trim()).filter(Boolean);
    categories = CATEGORY_KEYS.filter((k) => asked.includes(k));
    if (!categories.length) return { error: 'no known categories in ' + q.categories };
  }
  return { lat, lng, radius, categories };
}

// Kakao returns x=lng, y=lat as strings. Keep the Kakao id: it is what lets the
// same studio found under two keywords collapse into one row.
export function normalizePlace(doc, categoryKey) {
  const cat = WELLNESS_CATEGORIES.find((c) => c.key === categoryKey);
  return {
    id: String(doc.id),
    name: doc.place_name,
    categories: [categoryKey],
    folder: cat ? cat.folder : null,
    address: doc.road_address_name || doc.address_name || '',
    phone: doc.phone || '',
    lat: Number(doc.y),
    lng: Number(doc.x),
    distance: Number(doc.distance) || 0,
    url: doc.place_url || '',
    kakaoCategory: doc.category_name || '',
  };
}

// results: [{ categoryKey, documents }] → one list, deduped by id, nearest first.
export function mergePlaces(results) {
  const byId = new Map();
  for (const { categoryKey, documents } of results) {
    for (const doc of documents || []) {
      if (isExcluded(doc.place_name, doc.category_name)) continue;
      const p = normalizePlace(doc, categoryKey);
      const prev = byId.get(p.id);
      if (!prev) { byId.set(p.id, p); continue; }
      if (!prev.categories.includes(categoryKey)) prev.categories.push(categoryKey);
    }
  }
  return [...byId.values()].sort((a, b) => a.distance - b.distance);
}

// ~100 m grid: two users on the same block share one upstream fan-out.
export function cacheKeyFor({ lat, lng, radius, categories }) {
  return `${lat.toFixed(3)},${lng.toFixed(3)},${radius},${categories.join('+')}`;
}

const KAKAO_URL = 'https://dapi.kakao.com/v2/local/search/keyword.json';

async function kakaoKeyword(fetchImpl, key, { query, lat, lng, radius }) {
  const u = new URL(KAKAO_URL);
  u.searchParams.set('query', query);
  u.searchParams.set('x', String(lng));
  u.searchParams.set('y', String(lat));
  u.searchParams.set('radius', String(radius));
  u.searchParams.set('sort', 'distance');
  u.searchParams.set('size', '15');
  const r = await fetchImpl(u.toString(), { headers: { Authorization: 'KakaoAK ' + key } });
  if (!r.ok) throw new Error(`kakao ${r.status} for "${query}"`);
  const j = await r.json();
  return j.documents || [];
}

export function createNearbySearch({ apiKey, fetchImpl = globalThis.fetch, ttlMs = 10 * 60 * 1000, maxEntries = 300, now = Date.now } = {}) {
  const cache = new Map();
  function remember(k, v) {
    if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
    cache.set(k, { at: now(), v });
  }
  return {
    configured: !!apiKey,
    async search(params) {
      const k = cacheKeyFor(params);
      const hit = cache.get(k);
      if (hit && now() - hit.at < ttlMs) return { ...hit.v, cached: true };
      const jobs = [];
      for (const key of params.categories) {
        const cat = WELLNESS_CATEGORIES.find((c) => c.key === key);
        for (const query of cat.keywords) {
          jobs.push(kakaoKeyword(fetchImpl, apiKey, { query, lat: params.lat, lng: params.lng, radius: params.radius })
            .then((documents) => ({ categoryKey: key, documents }))
            .catch((e) => ({ categoryKey: key, documents: [], error: e.message })));
        }
      }
      const results = await Promise.all(jobs);
      const errors = results.filter((r) => r.error).map((r) => r.error);
      // Every upstream call failed → surface it; partial failure → best effort.
      if (errors.length && errors.length === results.length) throw new Error(errors[0]);
      const v = {
        center: { lat: params.lat, lng: params.lng },
        radius: params.radius,
        categories: params.categories,
        places: mergePlaces(results),
        partial: errors.length > 0,
        fetchedAt: new Date(now()).toISOString(),
      };
      remember(k, v);
      return v;
    },
  };
}
