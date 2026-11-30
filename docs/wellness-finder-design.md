# 웰니스 파인더 — 설계안 (대한민국 우선)

작성: 2026-11-30 · 상태: **기획 초안 (구현 전)** · 대상: `5do-app`

> 한 줄 요약: "지금 내 상태에 맞는 **공간**을 찾고, 가기 전·머무는 동안·다녀온 뒤를
> **5DO 주파수**로 잇는다." 웰니스 파인더는 별도 앱이 아니라 5DO 플랫폼의
> **오프라인 레이어**다. 트랙(온라인) ↔ 공간(오프라인) ↔ 기기(QTX)를 한 루프로 묶는다.

---

## 0. 결정 필요 사항 (오너 확인)

| # | 질문 | 추천 | 이유 |
|---|------|------|------|
| D1 | 포지셔닝: 전수 디렉토리 vs 큐레이션 | **큐레이션 우선** (서울·경기·제주 150~300곳) | 네이버/카카오와 "많이 나오는" 경쟁은 불가. "5DO가 고른 곳"이라야 주파수 매칭이 말이 됨 |
| D2 | 지도/지오코딩 | **Kakao Local + Kakao Maps JS** | 국내 정확도·무료 쿼터(일 30만)·상업 이용 허용. OSM Nominatim은 유료 서비스에 사용 불가(5DOracle에서 이미 결론) |
| D3 | 진입 형태 | **5DO 탭 먼저**, 독립 호스트는 3단계 이후 | natal-app처럼 같은 코드를 두 번 마운트하면 되므로 나중에 붙여도 비용 없음 |
| D4 | 탭 위치 | 현재 5탭(트랙·생성기·분석·명상·코스믹) 중 **코스믹을 "탐색"으로 흡수**하거나 6번째 탭 | HIG 설계안의 Explore 탭 자리. 코스믹 모니터는 탐색 탭 안의 한 섹션으로 들어가는 게 자연스러움 |
| D5 | 초기 카테고리 | **결정(2026-11-30)**: 사운드 힐링(싱잉볼) · 명상 · 요가 · 치유의 숲 · 템플스테이 · 힐링 공간. **제외**: 일반 사우나·목욕탕·마사지·헬스장·필라테스(범위 통제), 한의원·의료기관(의료법). `services/wellness.js`의 `EXCLUDE`가 단일 진실 | 웰니스는 범위가 방대해 "주파수 ↔ 공간" 매핑이 자연스러운 곳만 |
| D6 | 사업자 과금 | 1단계는 **무료 등록 + 클레임**, 수익화는 3단계 | 공급(장소) 없이 과금 불가. 선순환 먼저 |

---

## 1. 왜 5DO에 붙이는가 (제품 논리)

5DO의 약점은 "앱 안에서만" 일어난다는 것이다. 사용자의 실제 웰니스 행동(싱잉볼 클래스,
숲, 템플스테이)은 앱 밖에 있다. 파인더는 그 행동을 앱으로 끌어오는 **접점**이다.

핵심 연결 고리 — **공간마다 주파수가 있다**:

| 파인더 카테고리 | 5DO 카테고리 매핑 | 사용자 경험 |
|---|---|---|
| 싱잉볼·사운드 힐링 | `Singing_Bowls`, `Solfeggio_Frequencies` | "이 스튜디오의 주파수 미리 듣기" → 방문 후 같은 트랙으로 복습 |
| 명상센터 | `Brainwave_States`, `Akashic_Gateway` | 가이드 명상(ce5) 탭과 연동, 방문 전 10분 준비 세션 |
| 치유의 숲·웰니스 관광지 | `White_Noise`, `Useful_Frequencies` | 현장에서 자연음 + 바이노럴 레이어 (이어폰 산책) |
| 템플스테이 | `Divine_Tunes` | 새벽 예불 시간대 플레이리스트 (믹서 패널 숨김 규칙 그대로) |
| 온천·스파 | `Body_Organ_Therapy`, `Torus_Harmonics` | QTX 출력 큐레이션 카테고리 → PEMF 파트너 매장 배지 |
| 요가·호흡 | `Chakra_Activation` | 차크라 트랙 세트 |

매핑은 `data/category-hooks.json`과 같은 방식의 **에디토리얼 JSON**으로 관리한다
(코드가 아니라 데이터. 오너가 직접 고침).

루프: **찾기 → 가기 전(준비 트랙) → 현장(공간 모드 재생) → 다녀온 뒤(체크인 + 세션 기록 → 플레이리스트) → 데일리 가이드가 다음 공간 추천**.
마지막 단계는 이미 있는 `soul_blueprints` / `/api/daily/guide` 를 재사용한다 — 데일리 가이드 결과에
"오늘의 공간" 한 줄을 추가하는 것뿐.

## 2. 사용자 가치 vs 사업자 가치

**사용자(무료)**: 근처/테마별 탐색, 지도, 공간별 주파수 듣기(무료 카테고리 범위 내), 체크인.
**사용자(Pro)**: 공간 모드 전체 카테고리·바이노럴 레이어, 방문 기록 → 자동 플레이리스트, 데일리 가이드의 공간 추천.
→ 기존 `SUB` 게이팅 규칙과 **동일**. 파인더 전용 티어를 만들지 않는다.

**사업자(3단계)**:
- 무료: 등록·클레임·기본 정보 수정
- 5DO Partner: 상단 노출, "5DO 공식 사운드" 배지, 매장 내 5DO 재생 라이선스, QTX 기기 연계
- 수수료 대신 **월 정액** (국내 Toss 정기결제 — `profiles.tier_source` 모델을 사업자 계정에도 재사용)

## 3. 데이터

### 3.1 소스 (한국)
| 소스 | 용도 | 비고 |
|---|---|---|
| 오너 큐레이션 시드 (CSV/JSON) | 1단계 전부 | 150~300곳. 직접 방문·검증한 곳 우선 |
| 한국관광공사 TourAPI (웰니스 관광지 선정 목록) | 공공 웰니스 관광지 | 공공데이터포털 키. 출처 표기 필수 |
| 산림청 치유의 숲 목록 | 치유의 숲 | 공공데이터 |
| 템플스테이 (한국불교문화사업단) | 사찰 | 공식 예약 링크로 아웃링크 |
| Kakao Local API | 주소→좌표, 키워드 보강, 사업자 등록 시 자동완성 | 서버 프록시 경유, 키는 환경변수 |

**하지 않는 것**: 네이버 플레이스/구글 리뷰 크롤링(약관·저작권). 리뷰는 자체 체크인에서만 생긴다.

### 3.2 스키마 (`supabase-migrations/2026-xx-xx_wellness_places.sql` 초안)

```sql
create extension if not exists postgis;

create table wellness_places (
  id            uuid primary key default gen_random_uuid(),
  slug          text unique not null,
  name_ko       text not null,
  name_en       text,
  category      text not null,          -- sound|meditation|yoga|forest|temple|spa|tourism
  freq_tags     text[] not null default '{}', -- 5DO 카테고리 키 (Singing_Bowls …)
  summary_ko    text, summary_en text,  -- 웰니스 문구 정책 적용 (치료/효능 금지)
  address       text, region text,      -- region: 서울/경기/제주 … 필터용
  geom          geography(point, 4326) not null,
  phone text, website text, booking_url text,
  source        text not null default 'curated', -- curated|tourapi|forest|temple
  source_ref    text,
  qtx_partner   boolean not null default false,
  status        text not null default 'draft',   -- draft|published|hidden
  owner_user_id uuid references auth.users,       -- 클레임 완료 시
  created_at timestamptz default now(), updated_at timestamptz default now()
);
create index on wellness_places using gist (geom);
create index on wellness_places (category, status);

create table wellness_checkins (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users on delete cascade,
  place_id   uuid not null references wellness_places on delete cascade,
  visited_at date not null default current_date,
  mood_before smallint, mood_after smallint,  -- 1~5, 선택
  track_keys text[] default '{}',             -- 현장에서 들은 트랙
  note       text,
  created_at timestamptz default now()
);
create unique index on wellness_checkins (user_id, place_id, visited_at);

create table wellness_claims (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references wellness_places,
  user_id  uuid not null references auth.users,
  status   text not null default 'pending',  -- pending|approved|rejected
  evidence text,                             -- 사업자등록번호 등은 저장하지 않고 검토 후 삭제
  created_at timestamptz default now()
);
```

RLS: `wellness_places`는 `status='published'`만 anon 읽기. 체크인은 본인 행만.
클레임/승인은 서비스 롤(서버)만. 기존 `2026-09-18_profiles_rls_lockdown.sql` 방식 그대로.

## 4. 아키텍처 (기존 패턴 재사용)

```
public/wellness/            ← 프레임워크 없는 플레인 모듈 (natal/ 와 같은 원칙)
  index.html                ← iframe 셸 (5DO 탭) / 독립 호스트 셸 겸용
  finder.js                 ← 목록·필터·상세·체크인
  map.js                    ← Kakao Maps 어댑터 (SDK 로드 실패 시 목록만)
  place-freq.json           ← 카테고리 → 5DO 주파수 매핑 (에디토리얼)
server.js
  GET  /api/wellness/places?lat&lng&radius_km&category&region&q
  GET  /api/wellness/places/:slug
  POST /api/wellness/checkins            (auth)
  GET  /api/wellness/checkins/me         (auth)
  POST /api/wellness/claims              (auth)
  GET  /api/wellness/geocode?q=          (Kakao 프록시, 사업자 등록 폼 전용, rate-limit)
```

- **5DO 탭**: `#wellnessFrame` iframe. 기존 `akashicFrame`과 같은 postMessage 규약
  (`setLang`, 유저/엔타이틀 전달). 재생은 iframe이 부모에 `playTrack(key)` 메시지를 보내고
  **메인 플레이어가 재생** — iframe 안에서 오디오를 만들지 않는다(iOS 백그라운드 재생 제약).
- **독립 호스트(3단계)**: `WELLNESS_HOSTS` + `WELLNESS_CANONICAL_HOST`. `NATAL_HOSTS` 분기와
  동일 코드 경로, `tests/natal-app-routing.test.mjs`에 브랜치 추가.
- **위치**: 브라우저 geolocation은 **요청 시 1회**, 서버에 저장하지 않음(§6 참고). 기본 뷰는
  "서울 전체"로 위치 없이도 쓸 수 있게.
- `5do.html`에는 탭 버튼·iframe·메시지 핸들러 **30줄 이내**만 추가 (god file 규칙).

## 4.5 구현 현황 (2026-11-30)

**0.5단계 — 내 주변 검색(지도)** 먼저 구현. 시드 데이터 없이 Kakao Local 키워드 검색으로 즉시 동작.

- `services/wellness.js` — 카테고리·키워드·제외 규칙·병합·캐시(≈100 m 격자, 10분)
- `GET /api/wellness/categories`, `GET /api/wellness/nearby?lat&lng&radius&categories` (키 없으면 501)
- `public/wellness/` — 플레인 페이지. Leaflet은 `vendor/`에 동봉, 타일은 OSM(프로토타입 한정)
- 5DO 쪽: **6번째 탭 "웰니스"** (`tabWellness` → `pageWellness` iframe). **한국어 UI에서만 표시** — `data-lang-only="ko"`를 `applyLang()`이 적용하고, 영어로 전환하면 탭·페이지 모두 닫힌다(데이터가 한국 한정이므로). 로그인 불필요. 장소의 짝 주파수 폴더는 iframe 메시지 `openFolder`로 연다
- 서버는 좌표를 저장하지 않는다 (테스트가 고정)
- 필요한 설정: Kakao Developers 앱 → REST API 키 → `KAKAO_REST_KEY`

## 5. 단계별 롤아웃

| 단계 | 범위 | 완료 기준 |
|---|---|---|
| **0. 시드** | 큐레이션 150곳 CSV → 마이그레이션 + 임포트 스크립트(`scripts/import-wellness-places.mjs`) | 서울·경기·제주, 카테고리별 최소 15곳, 전부 주파수 태그 보유 |
| **1. 탐색 탭** | 목록·필터·지도·상세·"이 공간의 주파수" 재생 | 5DO 탭에서 동작, iOS Safari 재생 OK, 라우팅 테스트 |
| **2. 루프** | 체크인, 방문 기록 → 플레이리스트, 데일리 가이드 "오늘의 공간" | Pro 게이팅이 `SUB.isPro()`와 일치 |
| **3. 사업자** | 클레임 폼, 관리자 승인(`admin.html` 섹션), Partner 월정액(Toss), QTX 배지 | 첫 유료 파트너 1곳 |
| **4. 독립 호스트** | `WELLNESS_HOSTS`, 랜딩, SEO(sitemap에 장소 슬러그) | canonical 리다이렉트·`/api/` 예외 테스트 |

1단계까지는 **수익 0, 외부 의존 1개(Kakao)**. 여기서 반응을 보고 2단계로.

## 6. 법·정책 체크 (한국)

- **의료법·표시광고법**: 장소 설명에 치료/효능/통증 문구 금지. `tests/category-hooks.test.mjs`의
  BAD 정규식을 장소 `summary_*`에도 적용하는 테스트 추가. 한의원·병원·의료기기 체험장은 **등록 거부**.
- **위치정보법**: 위치를 서버에 저장·식별하면 "위치기반서비스사업 신고" 대상. 1~2단계는
  **클라이언트에서만** 좌표를 쓰고 서버는 반경 쿼리 파라미터만 받는다(저장 안 함). 체크인도
  장소 ID만 저장, 좌표 저장 금지. 3단계 전 법무 확인.
- **공공데이터 출처 표기**: TourAPI·산림청 데이터는 상세 화면에 출처 라인.
- **지도 SDK 약관**: Kakao Maps는 키 도메인 등록, 로고 유지.
- **개인정보**: 체크인 `note`·`mood_*`는 민감정보 아님. 탈퇴 시 cascade 삭제(이미 스키마에 반영).

## 7. 열린 질문 (답에 따라 설계가 갈림)

1. 시드 150곳을 **누가** 모으나 — 오너 직접 vs 지인 네트워크 vs 알바. 품질이 제품의 전부.
2. 코스믹 탭을 탐색 탭으로 흡수할지(D4). 흡수하면 탭이 5개로 유지되어 HIG 설계안과 맞음.
3. QTX 매장 파트너십을 1단계부터 노출할지 — 기기 유통 계획과 동기화 필요.
4. 영문 노출 범위 — 1단계는 ko만, en은 명칭·요약만 번역해 두고 UI는 i18n 키로 준비.

## 8. 다음 작업 (승인 시 바로 착수 가능)

1. `supabase-migrations/…_wellness_places.sql` + RLS
2. `scripts/import-wellness-places.mjs` (CSV → upsert, 주소→좌표는 Kakao 프록시)
3. `public/wellness/` 셸 + `/api/wellness/places` + 5DO 탭 배선
4. `tests/wellness-wording.test.mjs`, 라우팅 테스트 확장
