---
id: TASK-25
title: 連携サービスに機関別sync healthを表示する
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 10:54'
updated_date: '2026-07-13 11:03'
labels:
  - phase-4
  - frontend
  - operations
  - security
dependencies:
  - TASK-6
  - TASK-12
references:
  - docs/design.md
  - /Users/maylac/workspace/mf-dashboard/src/app/accounts/page.tsx
modified_files:
  - ../mf-dashboard/src/lib/data.ts
  - ../mf-dashboard/src/lib/data.test.mjs
  - ../mf-dashboard/src/lib/asset-lakehouse-data.test.mjs
  - ../mf-dashboard/src/lib/institution-health.ts
  - ../mf-dashboard/src/lib/institution-health.test.mjs
  - ../mf-dashboard/src/lib/institution-health-store.test.mjs
  - ../mf-dashboard/src/app/accounts/page.tsx
  - ../mf-dashboard/src/app/globals.css
priority: high
ordinal: 24000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §3.3/§4.5/§6.1の運用状態をmf-dashboardの連携サービス画面へread-only表示する。口座残高の48時間鮮度とconnectorの試行・成功状態を分離し、画面からsync、Store write、金融機関ログインを行わない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 asset-lakehouse Storeのinstitutionsからname、connector_type、enabled、last_attempted_at、last_synced_atを決定順で読むdata APIを追加し、last_attempted_atがないlegacy schemaとdemo modeでも安全にfallbackしてStore migration/writeを行わない
- [x] #2 機関ごとに有効/無効、最終試行、最終成功を分け、disabled、未試行、未成功、最新試行失敗、成功済みを文字で明示し、口座48時間鮮度と混同しない
- [x] #3 institutionが存在し口座0件でもsync healthを表示し、institutionも口座も0件のみ既存empty stateを表示して、既存口座一覧・残高挙動を維持する
- [x] #4 alh doctorの確認手順を残し、画面からsync、Store write、金融機関ログインを行う操作を追加しない
- [x] #5 legacy schema、healthy、disabled、never attempted/synced、latest failure、institution-only、mixed statesをfixtureで検証し、UI文言、data API順序、read-onlyを証明する
- [x] #6 test、lint、tsc、build、diff、production auditとsynthetic desktop/mobile/empty visual QAが成功し、console error/warning 0、新規dependency・外部送信・実credential・commit/pushなしで完了する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 既存accounts UIとread-only DB境界を固定し、asset modeだけinstitutionsをPRAGMA列検出付きで決定順取得する。2. sync状態判定を純粋関数で定義し、機関別の設定/試行/成功を口座鮮度と別セクションに表示する。3. legacy/current Storeとmixed stateのfixture tests、institution-only/empty表示を検証する。4. 全自動検証とsynthetic desktop/mobile/empty Playwright QA後にBacklogを完了する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
実装: data.tsにInstitutionSyncHealthとgetInstitutionSyncHealthを追加。asset modeでinstitutionsの列をPRAGMA確認し、last_attempted_atがないlegacy schemaはNULL aliasへfallback。SELECTはname COLLATE NOCASE、connector_type、id順、demo modeは空配列で、migration/writeなし。institution-health.tsの純粋関数でdisabled、未試行、未成功、最新試行失敗、成功済みを判定。accounts/page.tsxで接続設定・最終試行・最終成功を口座残高48時間鮮度と別セクションに表示し、institution-only時も表示、双方0件のみ既存empty state。alh doctor案内と画面からsync・Store書込み・金融機関ログインを行わない注意を維持。CSSは既存締め帳スタイル内のledger行とmobile 1列化のみ。

検証: npm test 41/41、npm run lint exit 0（既存seed-demo.tsのunused警告2件のみ）、npx tsc --noEmit成功、npm run build成功、npm audit --omit=dev --audit-level=highは0 vulnerabilities、git diff --check成功、変更対象secret pattern scan該当なし。current/legacy/demo Store、healthy/disabled/untried/never-succeeded/latest-failed/succeeded、institution-only/mixed、決定順、read-only UPDATE拒否、UI文言をfixture testsで確認。Root独立reviewのtargeted testsも13/13合格。

Visual QA: synthetic Storeでmixed desktop 1200x1000、mixed mobile 390x844、institution-only desktop、emptyをPlaywright確認。全ケースconsole error 0 / warning 0。Root独立visual inspectionもmixed/institution-only/emptyすべて合格。証跡: /tmp/playwright/task25/.playwright-cli/page-2026-07-13T10-59-36-215Z.png、/tmp/playwright/task25/.playwright-cli/element-2026-07-13T10-59-51-730Z.png、/tmp/playwright/task25/.playwright-cli/page-2026-07-13T11-00-17-181Z.png、/tmp/playwright/task25/.playwright-cli/element-2026-07-13T11-00-59-246Z.png。新規dependency、実データ、実credential、外部送信、commit/pushなし。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
機関別sync healthをread-only表示した。enabled、最終試行、最終成功と5状態を口座48時間鮮度から分離し、legacy/demo fallback、institution-only、既存empty state、alh doctor導線を維持。全体41/41とRoot targeted 13/13、lint/tsc/build/audit/diff、desktop/mobile/institution-only/empty visual QA、console 0を確認。Root独立コード・visual review合格済み。
<!-- SECTION:FINAL_SUMMARY:END -->
