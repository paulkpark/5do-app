# 간단 오행 — 다른 사이트에 넣기 (5dhealing.co.kr 등)

페이지 주소: **https://www.5do.app/ohaeng** (모바일·데스크탑 모두 그대로 동작)

## 1. 링크만 걸기 (가장 간단)

메뉴·버튼·배너의 링크를 아래로 지정합니다. 새 창으로 열기를 권장합니다.

```
https://www.5do.app/ohaeng
```

영어로 열려면 `https://www.5do.app/ohaeng?lang=en`.

## 2. 페이지 안에 넣기 (iframe)

아임웹: 편집 → 섹션 추가 → **코드(HTML)** 위젯에 아래를 그대로 붙여넣습니다.

```html
<iframe id="fivedo-ohaeng"
  src="https://www.5do.app/ohaeng?embed=1&lang=ko"
  title="간단 오행 · 5DO"
  style="display:block;width:100%;max-width:640px;height:1200px;margin:0 auto;border:0;border-radius:20px;background:#060A12"
  loading="lazy"></iframe>
<script>
  // 간단 오행이 자기 높이를 알려 주면 iframe 높이를 맞춥니다(스크롤 상자 없음).
  window.addEventListener('message', function (e) {
    if (e.origin !== 'https://www.5do.app' || !e.data) return;
    var f = document.getElementById('fivedo-ohaeng');
    if (!f) return;
    if (e.data.type === '5do-ohaeng:height') f.style.height = e.data.height + 'px';
    if (e.data.type === '5do-ohaeng:top') f.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
</script>
```

- 스크립트를 허용하지 않는 위젯이면 `<iframe>` 줄만 넣어도 됩니다. 그때는 높이 1200px 상자 안에서 스크롤됩니다.
- `embed=1` 이면 5DO 머리글이 숨고, 추천 트랙·「5DO 앱에서 듣기」는 **새 탭**으로 5DO 앱을 엽니다(호스트 페이지는 그대로).
- 입력한 생년월일은 iframe 밖으로 나가지 않습니다. 부모 페이지로 보내는 것은 높이(px)와 "맨 위로" 신호뿐입니다.

## 동작 방식 (개발 메모)

`public/js/ohaeng-ui.js` 가 세 가지 경우를 구분합니다.

| 상황 | 판정 | 트랙 버튼 | 언어 |
|---|---|---|---|
| 독립 페이지 | iframe 아님 | 앱으로 이동 | `?lang` → 저장값 → 브라우저 |
| 5DO 앱 분석 탭 | 같은 출처 부모 | `playTrack` 메시지로 앱에서 재생 | 앱이 `setLang` |
| 다른 사이트 | 다른 출처 부모 + `embed=1` | 새 탭으로 앱 | `?lang` |
