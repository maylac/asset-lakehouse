---
id: TASK-4
title: mf-legacyインポーター(移行)
status: To Do
assignee: []
created_date: '2026-07-12 00:36'
labels: []
dependencies: []
ordinal: 4000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §9。mf-dashboardのdata/moneyforward.dbとMF MEエクスポートCSVを新スキーマに変換するmanual-import型コネクタ。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 旧DBのtransactions/assets履歴が新スキーマに冪等に取り込まれる(2回実行しても重複しない)
- [ ] #2 取込後にalh networthが過去履歴を表示する
<!-- AC:END -->
