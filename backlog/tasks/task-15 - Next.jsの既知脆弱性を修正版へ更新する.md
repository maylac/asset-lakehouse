---
id: TASK-15
title: Next.jsの既知脆弱性を修正版へ更新する
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 02:29'
updated_date: '2026-07-13 02:33'
labels:
  - security
  - supply-chain
  - maintenance
dependencies: []
references:
  - /Users/maylac/workspace/mf-dashboard/package.json
  - /Users/maylac/workspace/mf-dashboard/package-lock.json
modified_files:
  - ../mf-dashboard/package.json
  - ../mf-dashboard/package-lock.json
priority: high
ordinal: 15000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
mf-dashboardのproduction dependency監査でNext.js 16.1.6にhigh 1件・moderate 1件が集約されている。OWASP A03 Supply Chain Failures対策として、ReactやUI実装を変えず、fixAvailableとして提示された同一メジャーのNext.js 16.2.10へexact更新し、lockfileの完全性と実行互換性を検証する。実データ・credentials・外部アカウントは使用しない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 package.jsonのNext.jsがexact 16.2.10で、React・React DOMおよびUI/feature source filesは変更されない
- [x] #2 package-lockの変更はNext.js更新と必要な推移依存関係・integrity metadataに限定される
- [x] #3 npm audit --omit=devがproduction vulnerability 0件で終了する
- [x] #4 npm test、npm run lint、TypeScript、production build、git diff --checkが成功する
- [x] #5 docker compose build alh-dashboardが成功し、コンテナ用dependency/install/build経路にも互換性がある
- [x] #6 実データ・credentials・外部アカウントを使用せず、commit/pushを行わない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 既存監査でNext 16.1.6由来のhigh 1件・moderate 1件とfixAvailable 16.2.10を記録する。2. npm install --save-exact next@16.2.10で直接依存を更新する。3. 16.2.10が固定する脆弱なpostcss 8.4.31だけを8.5.10へ限定overrideし、React・UI/feature filesを不変に保つ。4. 自動テスト・lint・raw TypeScript・production build・Docker build・diff-check・production auditを実行する。5. Backlogに監査証跡と差分境界を記録してDoneにする。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Initial npm audit --omit=dev: Next 16.1.6 aggregated high 1 and moderate 1; fixAvailable Next 16.2.10 same major. Exact Next update removed all Next high advisories, but the current registry audit still reported GHSA-qx2v-qp2m-jg93 because Next 16.2.10 pins postcss 8.4.31. npm audit fix --dry-run did not provide a safe forward fix and proposed a breaking Next 9.3.3 path, so it was not applied. Added the narrow OWASP A03 mitigation overrides.postcss=8.5.10; npm ls confirms next@16.2.10 -> postcss@8.5.10 overridden. React and React DOM remain exact 19.2.3. Lockfile changes are limited to Next/@next env and SWC packages, their dependency metadata/integrities, and the required postcss 8.5.10 dependency metadata/integrity. TASK-15 changed only package.json and package-lock.json; existing unrelated dirty UI/feature work was preserved. Validation: npm test 29/29 passed; npm run lint passed with 0 errors and 2 pre-existing seed-demo warnings; rtk proxy npx tsc --noEmit passed; npm run build passed on Next 16.2.10; git diff --check passed; npm audit --omit=dev found 0 vulnerabilities. Docker: ASSET_LAKEHOUSE_STORE_DIR=/tmp/task15-store CLOUDFLARE_TUNNEL_TOKEN=task15-build-only docker compose build alh-dashboard passed, including npm ci and Next production build. The values were synthetic interpolation placeholders only; no container was started and no real Store or credential was used. Built image runtime packages verified next 16.2.10, postcss 8.5.10, react/react-dom 19.2.3. Source-tree hash stayed 5099edac6e684730e4f7d5ed0dba686159bd355ee3e90b0e11ecc86c1dc25686 across validation. No commit or push.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Upgraded mf-dashboard from Next.js 16.1.6 to exact 16.2.10 and narrowly overrode its vulnerable PostCSS pin to patched 8.5.10, reducing production audit findings from high 1/moderate 1 to zero without changing React or UI/feature files. Verified local tests, lint, TypeScript, production build, Docker npm-ci/build, lockfile integrity, runtime package versions, diff-check, and production audit; no real data, credentials, commit, or push.
<!-- SECTION:FINAL_SUMMARY:END -->
