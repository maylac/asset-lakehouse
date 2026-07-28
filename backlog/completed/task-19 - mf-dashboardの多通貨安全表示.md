---
id: TASK-19
title: mf-dashboardの多通貨安全表示
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 03:07'
updated_date: '2026-07-13 03:07'
labels:
  - phase-4
  - ui
  - currency
dependencies:
  - TASK-17
ordinal: 18000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
asset-lakehouse Storeの通貨別契約をmf-dashboardへ伝播し、JPYとUSD等を加算・同一通貨として評価しない。既存「家計の締め帳」の情報設計とJPY-only表示を維持し、FX換算や基準通貨機能は追加しない。実装対象リポジトリは../mf-dashboard。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 transactions/assets/accounts/monthly_summaries/portfolios/unvaluedの互換VIEWとdata contractがcurrencyを失わない
- [ ] #2 総額・履歴・カテゴリ・月次・portfolio・比率・insightがcurrency別で、異なる通貨を合算しない
- [ ] #3 JPY-only画面の主要表示を維持しつつ、口座・取引・チャート・月次にISO currencyが明示される
- [ ] #4 時価なしを未取得、通貨不一致を通貨不一致・FX未換算として区別し、不一致の評価額・損益は算出しない
- [ ] #5 mixed JPY/USD testsとlint/tsc/build/Dockerが成功し、desktop/mobile visual QAに重大崩れがない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. compatibility viewsとdata typesへcurrency/statusを伝播する。2. dashboard/BS/accounts/CF/insights/monthlyをcurrency別aggregateへ変更する。3. missing_priceとcurrency_mismatchを別表示にする。4. mixed JPY/USD unit/integration tests、lint/tsc/build/Dockerを実行する。5. desktop/mobile visual QAでJPY-onlyとmixed currencyを確認する。
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
TASK-18が先に同一スコープで作成済みだったため重複タスクとして作業せず終了。
<!-- SECTION:FINAL_SUMMARY:END -->
