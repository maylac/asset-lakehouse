---
id: TASK-1
title: 'Store層: スキーマ+repository実装'
status: To Do
assignee: []
created_date: '2026-07-12 00:36'
labels: []
dependencies: []
ordinal: 1000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §5.3 のDDLをsrc/store/db.tsに実装。書込はrepository.tsに集約、他層はread-only接続。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 設計書§5.3の全テーブル(institutions/accounts/balance_snapshots/transactions/positions/prices)がマイグレーションで作成される
- [ ] #2 repositoryのfixtureテストが0失敗でその出力が報告に貼られている
- [ ] #3 実データ・DBファイルがコミットに含まれない
<!-- AC:END -->
