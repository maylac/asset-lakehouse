---
id: TASK-22
title: 資産推移を通貨別の日次グラフで表示する
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 10:41'
updated_date: '2026-07-13 10:52'
labels:
  - phase-4
  - frontend
  - correctness
  - currency
dependencies:
  - TASK-18
references:
  - docs/design.md
  - /Users/maylac/workspace/mf-dashboard/src/lib/data.ts
modified_files:
  - ../mf-dashboard/src/app/bs/page.tsx
  - ../mf-dashboard/src/app/bs/AssetCharts.tsx
  - ../mf-dashboard/src/app/globals.css
  - ../mf-dashboard/src/lib/data.test.mjs
  - ../mf-dashboard/src/lib/asset-lakehouse-data.test.mjs
priority: high
ordinal: 21000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §1.2の資産推移要件をmf-dashboardの資産画面へ反映する。既存getAssetHistoryのLOCF契約をそのまま利用し、FX換算やStore書込を追加せず、総資産の日次推移を通貨ごとに確認できるようにする。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 資産画面にgetAssetHistory由来の総資産日次推移を表示し、異なる通貨を合算しない
- [x] #2 各通貨の表示に対象期間・最新基準日・基準日数を明示し、1点だけの履歴も意味を失わず表示する
- [x] #3 履歴0件では取込への導線を含む明確な空状態を表示し、資産内訳や口座データが存在しても誤って非表示にしない
- [x] #4 グラフと同値の通貨別日付・総資産を表でも確認でき、色だけに依存しない
- [x] #5 既存LOCF・legacy JPY・mixed JPY/USD fixtureで順序・非合算・空状態を検証し、Store read-onlyを維持する
- [x] #6 test/lint/tsc/build/diff/auditとsynthetic Storeのdesktop/mobile visual QAが成功し、console error/warning 0となる
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. getAssetHistoryの既存LOCF fixtureと資産画面構造を固定する。2. 資産ページへ通貨別の日次推移コンポーネントを追加し、期間・最新基準日・基準日数・空状態・同値表を表示する。3. legacy/mixed currency/empty fixture testsを追加する。4. 自動検証とsynthetic Storeによるdesktop/mobile visual QAを行い、Backlogを完了する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
実装: 既存getAssetHistoryのLOCF結果だけを使い、資産画面へ通貨別の総資産日次LineChartを追加。FX換算・Store変更・依存追加なし。各通貨で対象期間、最新基準日、基準日数、LOCF説明を明示し、details内にグラフと同値の基準日別数値表を提供。履歴0件は連携サービス導線付き空状態。1点履歴は上下10%表示域と明示dotで保持した。

RootレビューP1対応: getAssetHistoryは負債込みsigned totalのため、見出し・Tooltip・数値表をformatSignedCurrencyへ統一し、負値を絶対値化しないよう修正。負債のみで-50,000円となるfixture testを追加した。

最終自動検証: npm test 38/38 pass、npm run lint 0 errors（変更外seed-demo.ts warning 2件）、npx tsc --noEmit pass、npm run build pass、git diff --check pass、npm audit --omit=dev --audit-level=highは0 vulnerabilities。新規dependencyなし。資格情報・実金融データ・外部サービス・dashboard write・commit/pushなし。

Playwright production QA: synthetic Storeのみ。mixed JPY/USDを1200x1000と390x844、履歴0件を1200x900、signed単一基準日を1200x900で確認。全ケースconsole error 0 / warning 0。証跡: /tmp/playwright/task22/.playwright-cli/page-2026-07-13T10-48-26-919Z.png（mixed desktop）、/tmp/playwright/task22/.playwright-cli/page-2026-07-13T10-48-50-143Z.png（mixed mobile+table）、/tmp/playwright/task22/.playwright-cli/page-2026-07-13T10-49-15-130Z.png（empty）、/tmp/playwright/task22/.playwright-cli/element-2026-07-13T10-51-39-247Z.png（single negative/positive）。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
mf-dashboardの資産画面に、既存LOCF契約を再利用した総資産日次推移を通貨別・FX未換算で追加した。期間/最新基準日/基準日数、signed金額、空状態、1点履歴、同値数値表を実装し、38件のテスト、lint/TypeScript/build/audit、synthetic desktop/mobile QAで検証した。
<!-- SECTION:FINAL_SUMMARY:END -->
