---
id: TASK-21
title: 取引明細の検索・絞り込みと振替状態表示
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 03:55'
updated_date: '2026-07-13 04:08'
labels: []
dependencies:
  - TASK-18
references:
  - docs/design.md
modified_files:
  - ../mf-dashboard/src/lib/db.ts
  - ../mf-dashboard/src/lib/data.ts
  - ../mf-dashboard/src/lib/cf-search.ts
  - ../mf-dashboard/src/lib/cf-search.test.mjs
  - ../mf-dashboard/src/app/cf/page.tsx
  - ../mf-dashboard/src/app/globals.css
  - ../mf-dashboard/src/lib/asset-lakehouse-data.test.mjs
  - ../mf-dashboard/src/lib/legacy-portfolio-price-date.test.mjs
ordinal: 20000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §1.2の取引明細要件をmf-dashboardの収支画面へ反映する。現在月固定・先頭50件だけの表示を、URLで再現可能なGET絞り込みへ拡張し、月・キーワード・カテゴリ・口座・通貨・振替状態を検索できるようにする。Storeはread-onlyのまま維持する。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 収支画面で月・キーワード・カテゴリ・口座・通貨・振替状態をGETパラメータで組み合わせて絞り込める
- [x] #2 asset-lakehouseのnone/candidate/confirmed/rejectedを明細で区別し、legacy demoは既存is_transferから安全に互換表示する
- [x] #3 候補/確定振替を通常支出と誤認しないbadgeと説明を既存の家計の締め帳UI内で表示する
- [x] #4 検索結果件数と上限・空結果・絞り込み解除が明確で、URL再読込でも同じ結果になる
- [x] #5 SQL値はbindingし、入力値をSQLへ連結せず、dashboardからStoreへ書き込まない
- [x] #6 mixed JPY/USDと各transfer stateのdata tests、desktop/mobile visual QA、test/lint/tsc/build/diff/auditが成功する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 既存getTransactions利用者を維持し、asset compatibility viewへstable transaction/account keyとtransfer state/pair keyをadditiveに通す。2. CF専用search APIを固定SQL fragment+bound parametersで追加し、月/keyword/category/account/currency/transfer state、total/limit/truncated、filter optionsを返す。3. /cfをasync searchParams対応にし、月はページ全体、その他filterは明細だけへ適用するGET form、解除、件数/上限/空結果、transfer badge/pair説明を既存台帳UIへ追加する。4. legacy none/confirmed、mixed JPY/USD、全transfer state、複合filter/SQL binding/limitをfixture testsで検証する。5. test/lint/tsc/build/diff/audit、synthetic Storeのdesktop/mobile visual QA後にBacklogをfinalizeする。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
実装: /cfをGET searchParams対応にし、月はページ全体、keyword/category/account/currency/transferStateは明細だけへ適用。固定SQL断片+named bindingでtotal/limit/truncatedを返し、Store viewのstable key/transfer state/pair keyをread-only self joinで表示した。legacyはis_transferからnone/confirmedへ互換変換する。

自動検証: npm test 37/37、npm run lint exit 0（既存seed-demo.ts warning 2件のみ）、npx tsc --noEmit、npm run build、git diff --check、npm audit --omit=dev --audit-level=high（production 0 vulnerabilities）が成功。full npm auditは変更外のdev toolchain既知問題7件（high 3: flatted/minimatch/picomatch）を報告したためaudit fixは未実施。

Visual QA: synthetic Store DBのみ使用。desktop 1200x900とmobile 390x844で複合条件1件、候補pair説明、通常/candidate/confirmed/rejected全badge、空結果、解除、URL reload同一結果を確認。console errors/warnings 0。screenshots: /tmp/playwright/task21/cf-filter-desktop.png, /tmp/playwright/task21/cf-all-desktop.png, /tmp/playwright/task21/cf-filter-mobile.png。実データ・credential・dashboard writeは使用なし。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
収支画面へURL再現可能な取引検索、件数/上限/空結果、4種の振替状態badgeとasset Storeのpair説明を追加した。legacy互換とread-onlyを維持し、asset/legacy data tests、production dependency audit、build、desktop/mobile Playwright QAで検証した。
<!-- SECTION:FINAL_SUMMARY:END -->
