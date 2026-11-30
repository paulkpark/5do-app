/* Wellness finder — nearby places on a map, paired with 5DO frequencies.
 *
 * Plain script, no framework (same rule as natal-app). Works standalone at
 * /wellness/ and inside a 5DO iframe: the parent sends {type:'setLang'} and we
 * send {type:'openFolder', folder} when the user taps a place's frequency.
 * Coordinates stay in the browser except as query params of one search call.
 */
(function () {
  'use strict';

  var T = {
    ko: {
      title: '주변 웰니스', locate: '내 위치', radius: '반경', redo: '이 지역에서 다시 검색',
      searching: '검색 중…', found: function (n) { return n + '곳'; }, none: '이 반경에는 해당 공간이 없어요. 반경을 넓혀 보세요.',
      geoDenied: '위치 권한이 없어 서울 시청 기준으로 보여드려요. 지도를 옮긴 뒤 "이 지역에서 다시 검색"을 눌러 주세요.',
      geoNone: '이 브라우저는 위치를 지원하지 않아 서울 시청 기준으로 보여드려요.',
      notConfigured: '장소 검색이 아직 설정되지 않았어요 (서버에 KAKAO_REST_KEY 필요).',
      failed: '장소 검색에 실패했어요. 잠시 후 다시 시도해 주세요.',
      partial: '일부 카테고리는 불러오지 못했어요.',
      map: '카카오맵', freq: '5DO 주파수', call: '전화',
      footer: '장소 정보: 카카오 로컬. 5DO는 웰니스·엔터테인먼트 서비스이며 의료 서비스가 아닙니다. 위치는 검색에만 쓰이고 저장되지 않습니다.',
      me: '내 위치',
    },
    en: {
      title: 'Wellness nearby', locate: 'My location', radius: 'Radius', redo: 'Search this area',
      searching: 'Searching…', found: function (n) { return n + ' places'; }, none: 'Nothing in this radius. Try a wider one.',
      geoDenied: 'Location permission was denied, so this is centered on Seoul City Hall. Move the map and tap "Search this area".',
      geoNone: 'This browser has no geolocation, so this is centered on Seoul City Hall.',
      notConfigured: 'Place search is not configured yet (server needs KAKAO_REST_KEY).',
      failed: 'Place search failed. Please try again shortly.',
      partial: 'Some categories could not be loaded.',
      map: 'Kakao Map', freq: '5DO frequency', call: 'Call',
      footer: 'Place data: Kakao Local. 5DO is a wellness and entertainment service, not a medical service. Your location is used for the search only and never stored.',
      me: 'You',
    },
  };
  var COLORS = { sound: '#7C5CFC', meditation: '#3ECFCF', yoga: '#FF6B9D', forest: '#4ADE80', temple: '#FFB86C', healing: '#9B7FFF' };
  var SEOUL = { lat: 37.5665, lng: 126.9780 };

  var lang = (new URLSearchParams(location.search).get('lang') || document.documentElement.lang || 'ko').slice(0, 2);
  if (!T[lang]) lang = 'ko';
  var t = function (k) { return T[lang][k]; };

  var $ = function (id) { return document.getElementById(id); };
  var map, meMarker, layer, categories = [], active = {}, places = [], markers = {}, lastSearch = null;
  var inFrame = window.parent && window.parent !== window;

  function applyLang() {
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-t]').forEach(function (el) { el.textContent = t(el.getAttribute('data-t')); });
    renderChips();
    renderList();
  }

  function notice(msg, kind) {
    var n = $('notice'); n.textContent = msg || ''; n.className = 'notice' + (kind ? ' ' + kind : '');
  }

  function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m'; }

  function dot(color) {
    return L.divIcon({ className: '', html: '<div class="marker-dot" style="background:' + color + '"></div>', iconSize: [14, 14], iconAnchor: [7, 7] });
  }

  function initMap(center) {
    map = L.map('map', { zoomControl: false, attributionControl: true }).setView([center.lat, center.lng], 14);
    L.control.zoom({ position: 'topright' }).addTo(map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    layer = L.layerGroup().addTo(map);
    map.on('moveend', function () {
      if (!lastSearch) return;
      var c = map.getCenter();
      var moved = map.distance(c, L.latLng(lastSearch.lat, lastSearch.lng));
      $('redo').classList.toggle('show', moved > lastSearch.radius * 0.4);
    });
  }

  function setMe(center) {
    var icon = L.divIcon({ className: '', html: '<div class="marker-me" title="' + t('me') + '"></div>', iconSize: [18, 18], iconAnchor: [9, 9] });
    if (meMarker) meMarker.setLatLng([center.lat, center.lng]); else meMarker = L.marker([center.lat, center.lng], { icon: icon, zIndexOffset: 1000 }).addTo(map);
  }

  function renderChips() {
    var box = $('chips'); box.innerHTML = '';
    categories.forEach(function (c) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.setAttribute('aria-pressed', active[c.key] ? 'true' : 'false');
      b.innerHTML = '<span>' + c.icon + '</span><span>' + (c[lang] || c.ko) + '</span>';
      b.addEventListener('click', function () {
        active[c.key] = !active[c.key];
        if (!Object.keys(active).some(function (k) { return active[k]; })) active[c.key] = true; // never zero
        renderChips(); renderList(); drawMarkers();
      });
      box.appendChild(b);
    });
  }

  function visible() {
    return places.filter(function (p) { return p.categories.some(function (k) { return active[k]; }); });
  }

  function catLabel(key) {
    var c = categories.find(function (x) { return x.key === key; });
    return c ? c.icon + ' ' + (c[lang] || c.ko) : key;
  }

  function drawMarkers() {
    layer.clearLayers(); markers = {};
    visible().forEach(function (p) {
      var m = L.marker([p.lat, p.lng], { icon: dot(COLORS[p.categories[0]] || '#7C5CFC') })
        .bindPopup(p.name).on('click', function () { highlight(p.id, true); });
      m.addTo(layer); markers[p.id] = m;
    });
  }

  function highlight(id, scroll) {
    document.querySelectorAll('.card').forEach(function (el) { el.classList.toggle('active', el.dataset.id === id); });
    if (scroll) { var el = document.querySelector('.card[data-id="' + id + '"]'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  }

  function openFolder(folder) {
    if (inFrame) { try { window.parent.postMessage({ type: 'openFolder', folder: folder }, '*'); return; } catch (_) {} }
    window.open('/', '_blank', 'noopener');
  }

  function renderList() {
    var ul = $('list'); ul.innerHTML = '';
    var vis = visible();
    $('count').textContent = places.length ? t('found')(vis.length) : '';
    if (lastSearch && !vis.length) { var e = document.createElement('li'); e.className = 'empty'; e.textContent = t('none'); ul.appendChild(e); return; }
    vis.forEach(function (p) {
      var li = document.createElement('li'); li.className = 'card'; li.dataset.id = p.id;
      var tags = p.categories.map(function (k) { return '<span class="tag">' + catLabel(k) + '</span>'; }).join('');
      li.innerHTML =
        '<div class="name"></div><div class="dist">' + fmtDist(p.distance) + '</div>' +
        '<div class="addr"></div><div class="tags">' + tags + '</div>' +
        '<div class="actions">' +
          (p.folder ? '<button type="button" class="btn freq" data-folder="' + p.folder + '">▶ ' + t('freq') + ' · ' + p.folder.replace(/_/g, ' ') + '</button>' : '') +
          (p.url ? '<a class="btn" target="_blank" rel="noopener" href="' + p.url + '">' + t('map') + '</a>' : '') +
          (p.phone ? '<a class="btn" href="tel:' + p.phone.replace(/[^\d+]/g, '') + '">' + t('call') + '</a>' : '') +
        '</div>';
      li.querySelector('.name').textContent = p.name;
      li.querySelector('.addr').textContent = p.address;
      li.addEventListener('click', function (ev) {
        if (ev.target.closest('a, button')) return;
        highlight(p.id, false);
        var m = markers[p.id]; if (m) { map.panTo([p.lat, p.lng]); m.openPopup(); }
      });
      var fb = li.querySelector('.freq');
      if (fb) fb.addEventListener('click', function () { openFolder(fb.dataset.folder); });
      ul.appendChild(li);
    });
  }

  function search(center) {
    var radius = Number($('radius').value);
    $('status').textContent = t('searching'); $('locate').disabled = true; $('redo').classList.remove('show');
    var q = 'lat=' + center.lat.toFixed(6) + '&lng=' + center.lng.toFixed(6) + '&radius=' + radius;
    return fetch('/api/wellness/nearby?' + q).then(function (r) {
      if (r.status === 501) throw new Error('not_configured');
      if (!r.ok) throw new Error('failed');
      return r.json();
    }).then(function (data) {
      places = data.places || []; lastSearch = { lat: center.lat, lng: center.lng, radius: radius };
      $('status').textContent = '';
      notice(data.partial ? t('partial') : '', 'warn');
      drawMarkers(); renderList();
      if (places.length) {
        var b = L.latLngBounds(visible().map(function (p) { return [p.lat, p.lng]; })); b.extend([center.lat, center.lng]);
        map.fitBounds(b.pad(0.15), { maxZoom: 15 });
      }
    }).catch(function (e) {
      $('status').textContent = '';
      notice(t(e.message === 'not_configured' ? 'notConfigured' : 'failed'), 'err');
    }).finally(function () { $('locate').disabled = false; });
  }

  function locate() {
    if (!navigator.geolocation) { notice(t('geoNone'), 'warn'); setMe(SEOUL); return search(SEOUL); }
    $('locate').disabled = true;
    navigator.geolocation.getCurrentPosition(function (pos) {
      var c = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      notice(''); setMe(c); map.setView([c.lat, c.lng], 14); search(c);
    }, function () {
      notice(t('geoDenied'), 'warn'); $('locate').disabled = false; search(SEOUL);
    }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 });
  }

  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'setLang' && T[e.data.lang]) { lang = e.data.lang; applyLang(); }
  });

  $('locate').addEventListener('click', locate);
  $('redo').addEventListener('click', function () { var c = map.getCenter(); search({ lat: c.lat, lng: c.lng }); });
  $('radius').addEventListener('change', function () { if (lastSearch) search(lastSearch); });

  initMap(SEOUL);
  fetch('/api/wellness/categories').then(function (r) { return r.json(); }).then(function (d) {
    categories = d.categories || []; categories.forEach(function (c) { active[c.key] = true; });
    applyLang();
    if (!d.configured) { notice(t('notConfigured'), 'err'); return; }
    locate();
  }).catch(function () { notice(t('failed'), 'err'); });
})();
