# CI 워크플로 (활성화 대기)

`validate-and-deploy.yml`은 데이터 검증(`scripts/validate_data.mjs`)과 단위 테스트
(`tests/test_indicators.mjs`)를 통과해야만 배포 단계로 넘어가는 게이트입니다.

GitHub App 토큰에 `workflows` 권한이 없어 `.github/workflows/`로 직접 푸시할 수 없었습니다.
활성화하려면 다음 중 하나를 하면 됩니다.

1. 저장소 Settings → Actions → General 에서 워크플로 권한을 허용한 뒤
   `mkdir -p .github/workflows && git mv ci/validate-and-deploy.yml .github/workflows/` 후 push
2. GitHub 웹에서 `.github/workflows/validate-and-deploy.yml` 파일을 직접 생성해 아래 내용을 붙여넣기

현재 GitHub Pages는 `main` 브랜치 루트에서 배포되므로, 워크플로가 없어도 push 시 사이트는 갱신됩니다.
다만 "검증·테스트 통과 시에만 배포" 게이트는 워크플로가 활성화되어야 적용됩니다.
