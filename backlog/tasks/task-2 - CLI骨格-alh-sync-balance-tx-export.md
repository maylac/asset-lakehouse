---
id: TASK-2
title: 'CLI骨格: alh sync/balance/tx/export'
status: To Do
assignee: []
created_date: '2026-07-12 00:36'
labels: []
dependencies: []
ordinal: 2000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §6.1。commander構成。全サブコマンドに--json。syncは--fetch-only/--parse-only分離。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 alh --help が§6.1のコマンド群を表示する
- [ ] #2 alh balance --json が構造化出力を返しテスト出力が貼られている
- [ ] #3 終了コードで成否が返る(失敗ケースのテストあり)
<!-- AC:END -->
