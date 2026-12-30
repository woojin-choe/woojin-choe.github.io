# 최우진 · 프로젝트 및 수상 기록

2026년 하반기 프로젝트, 대회 수상 및 교육 수료를 정리한 개인 홈페이지입니다.

홈페이지: https://woojin-choe.github.io/

## 구성

- `index.html`: 실적표, 프로젝트별 탭, 프로젝트 회고, 수상 및 데모 사진
- `.nojekyll`: 별도 Jekyll 처리 없이 정적 파일 게시

사진·스타일·스크립트가 HTML 안에 포함되어 별도 설치나 빌드가 필요하지 않습니다.

## GitHub Pages 설정

저장소 Settings → Pages → Deploy from a branch → `main` / `(root)`를 선택합니다.

## 수정

`index.html`을 수정하고 `main`에 푸시하면 GitHub Pages에서 갱신됩니다.

## GitHub Pages 배포

`main`에 푸시하면 `.github/workflows/pages.yml`이 정적 파일을 GitHub Pages에 배포합니다.
별도 Jekyll 빌드는 하지 않으며 홈페이지와 `mice/` 공개 데모만 배포물에 포함합니다.
데모 주소: https://woojin-choe.github.io/mice/web/index.html
