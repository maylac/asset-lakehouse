---
id: TASK-3
title: 証券Connector 1機関(fixture付き)
status: To Do
assignee: []
created_date: '2026-07-12 00:36'
labels: []
dependencies: []
ordinal: 3000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §5.1コントラクト準拠。fetch(raw保存)とparse(純関数)を分離。acctf/hiroppy版のログインフローを参照。対象機関はユーザーと合意して着手。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 fixtures/のrawサンプルに対するparseテストが0失敗
- [ ] #2 実機でalh sync <機関>が成功しraw/とstoreに反映されたことをalh balanceで確認
- [ ] #3 ログイン失敗時に自動リトライしないことがコードとテストで示されている
<!-- AC:END -->
