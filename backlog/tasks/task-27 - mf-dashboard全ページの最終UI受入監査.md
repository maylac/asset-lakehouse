---
id: TASK-27
title: mf-dashboard全ページの最終UI受入監査
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 11:05'
updated_date: '2026-07-13 11:19'
labels:
  - phase-4
  - frontend
  - qa
  - read-only
dependencies:
  - TASK-5
  - TASK-6
  - TASK-21
  - TASK-22
  - TASK-25
references:
  - docs/design.md
  - /Users/maylac/workspace/mf-dashboard
modified_files:
  - ../mf-dashboard/src/app/page.tsx
  - ../mf-dashboard/src/app/globals.css
  - ../mf-dashboard/src/app/simulator/SimulatorChart.tsx
  - ../mf-dashboard/src/lib/ui-acceptance.test.mjs
priority: high
ordinal: 26000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
mf-dashboardのMoneyForward代替要件を、asset-lakehouse synthetic mixed JPY/USD Storeとproduction buildで全ページ横断監査する。P0/P1欠陥だけを最小修正し、欠陥0ならコードを変更せず監査証跡のみ残す。新機能・リデザイン・dependency追加は禁止。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 production build上の/, /cf, /bs, /accounts, /insights, /simulatorをdesktop 1200pxとmobile 390pxで確認し、全navigation、page title、主要summary、mobile bottom nav、横overflow、リンク404にP0/P1欠陥がない
- [x] #2 mixed JPY/USD、負値、長い日本語名、大きい金額、未取得値を含むsynthetic Storeで、通貨非合算、signed表示、transaction filterとtransfer state、asset history/table、institution sync health、empty stateが要件どおりである
- [x] #3 全対象ページでbrowser console error/warning 0を確認し、Store file hashとread-only write拒否によりdashboardがStoreを変更しないことを証明する
- [x] #4 発見したP0/P1だけを最小修正して回帰testを追加し、P0/P1が0件ならapplication codeを変更しない。P2以下と既存warningは記録のみとする
- [x] #5 npm test、lint、tsc、production build、git diff --check、production auditが成功し、新規dependency、実データ、credential、外部サービス、commit/pushなしで完了する
- [x] #6 desktop/mobile screenshots、console/overflow/navigation/read-onlyの監査証跡と、変更ファイル一覧およびP0/P1欠陥一覧を0件の場合も明記する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 既存要件・全ページ・data境界とdirty worktreeを固定する。2. 長い名称・大額・負値・JPY/USD・全transfer状態・未取得値・institution状態を含むsynthetic Storeを作りproduction buildを起動する。3. desktop 1200px/mobile 390pxで全nav・title・summary・filter・history/table・sync health・empty・overflow・console・404を横断監査しStore hashを比較する。4. P0/P1のみ最小修正と回帰testを行い、0件ならcode変更なし。5. 全自動検証・production audit後に証跡と欠陥一覧を記録する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
監査fixture: /tmp/playwright/task27/mixed/asset-lakehouse.db にJPY/USD、正負残高、長い日本語機関・口座・銘柄名、大額、残高未取得、時価未取得、価格通貨不一致、none/candidate/confirmed/rejected全transfer state、成功/未試行/最新失敗/未成功/無効のinstitutionを収録。empty Storeも別途使用。実データ・credential・外部サービスなし。

欠陥一覧: P0 0件。P1 3件を修正。(1) desktop 1200pxのdashboard月次表はcontainer 388pxに対しtable 560pxで支出・貯蓄率が初期表示外だった。dashboard専用classでmin-width 0、12px、左右4pxへ限定し最終388/388。(2) simulator結果初回描画でRecharts width(-1)/height(-1) warning 1件。既存Chartsと同じinitialDimensionを付与し最終console 0/0。(3) mobile accountsで長い口座名の内側flex wrapperが476pxとなりglobal 390/551 overflow。内側wrapperだけmin-width 0としellipsisを維持、最終390/390。各契約の静的回帰testをui-acceptance.test.mjsへ追加。新機能・リデザイン・dependency追加なし。

機能受入: /, /cf, /bs, /accounts, /insights, /simulatorをproduction buildでdesktop 1200pxとmobile 390pxからnav実遷移。page title/主要summary、JPY/USD非合算、signed負値、複合transaction filterと4 transfer state/pair表示、asset historyと同値table、時価未取得/通貨不一致、institution sync health 5状態、全data page empty state、simulator未実行/実行、mobile bottom navを確認。全6 route HTTP 200、リンク404なし。global overflowはdesktop全ページ1200/1200、mobile全ページ390/390。mobile tableは設計済みlocal table-scrollのみdashboard 324/361、cf 324/560でpage overflowなし。

Read-only/console: mixed Store hash c8eaabba6949f5961ec5584b2f38abb52065c7129ad65d89556ec1619738c894、empty Store hash 35b24406c5c37731accbb5e75d304120dc3082e2a9a15ad0b82c0a6c17779966が全閲覧前後で一致。既存read-only write拒否testもgreen。clean production sessionsは全対象console error 0 / warning 0。

自動検証: npm test 45/45、npm run lint 0 errors（変更外src/lib/seed-demo.ts unused warning 2件のみ）、npx tsc --noEmit成功、npm run build成功、npm audit --omit=dev --audit-level=highは0 vulnerabilities、git diff --check成功、変更対象secret pattern scan該当なし。test実行時のMODULE_TYPELESS_PACKAGE_JSON warningは既存P2として変更せず記録。commit/pushなし。

Visual証跡: /tmp/playwright/task27/screens/final-desktop-dashboard.png、desktop-cf-all.png、desktop-cf-filtered.png、desktop-bs-tables.png、desktop-insights.png、desktop-accounts.png、final-desktop-simulator-result.png、final-mobile-dashboard.png、final-mobile-cf.png、final-mobile-bs.png、final-mobile-insights.png、proof-mobile-accounts.png、final-mobile-simulator-result.png。empty: empty-dashboard.png、empty-cf.png、empty-bs.png、empty-insights.png、empty-accounts.png。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
mf-dashboard全6ページをsynthetic mixed JPY/USD Storeのproduction buildでdesktop/mobile横断監査した。P0は0件。P1 3件（月次表のdesktop金額切れ、simulator初回console warning、accounts長口座名のmobile global overflow）を4ファイルの限定変更と3回帰testで修正した。全route 200、global overflow 0、console 0/0、Store hash不変、45 tests、lint/tsc/build/audit/diff合格。新機能・リデザイン・dependency・実データ・credential・外部送信・commit/pushなし。
<!-- SECTION:FINAL_SUMMARY:END -->
