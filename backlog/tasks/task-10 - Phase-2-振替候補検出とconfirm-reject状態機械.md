---
id: TASK-10
title: Phase 2 振替候補検出とconfirm/reject状態機械
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 01:57'
updated_date: '2026-07-13 02:03'
labels:
  - phase-2
  - backend
  - transfers
dependencies: []
references:
  - docs/design.md
modified_files:
  - docs/design.md
  - src/ingest/transfers.ts
  - src/store/repository.ts
  - src/cli.ts
  - src/ingest/sync.ts
  - test/transfers.test.ts
ordinal: 10000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §4.3/§6.1/Phase 2の口座間振替対消しを実装する。全口座横断で3暦日以内・同一通貨・同額逆符号の取引を決定的に一対一pairへし、confirm/rejectを両側へ原子的に反映する。rejectは再検出を防ぐ永続状態とし、通常sync後とalh transfers実行時に候補を検出する。実金融データや外部サービスは使用しない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 異なる口座間の同一通貨・同額逆符号取引だけを3暦日以内で決定的に一対一候補化し、同一口座・期間外・同符号・異通貨を除外する
- [x] #2 候補の両取引がreciprocalなtransfer_pair_idを持ち、検出の再実行が冪等である
- [x] #3 alh transfers --jsonが候補を列挙し、--confirm/--rejectが両側を原子的に更新し、reject済みpairを再候補化しない
- [x] #4 不明ID・候補外ID・confirmとrejectの同時指定はJSON errorと非0終了コードになる
- [x] #5 通常sync後に候補検出が走り、fixtureで外部アクセスなしに確認できる
- [x] #6 npm test、npx tsc --noEmit、git diff --checkが成功し、実データ・認証情報・raw artifactを差分に含めない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 正本に3日windowとrejected状態を明記する。2. Repositoryの原子的pair APIとingest/transfers.tsの決定的検出を実装する。3. syncとCLIへ接続する。4. detector/state machine/CLI/syncのfixtureテストを追加する。5. 全検証後にACと証拠を更新する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented a deterministic 3-calendar-day transfer matcher for different accounts with equal-and-opposite amounts and matching currencies. Pair writes and confirm/reject decisions are reciprocal and transactional; rejected pairs remain excluded from later detection. alh transfers now scans/lists candidates and applies decisions, while normal sync runs detection after persistence. Validation: npm test 13/13 passed; npx tsc --noEmit exit 0; git diff --check exit 0. No dependency additions, credentials, real financial data, or repository raw artifacts were used.

Root review added an ambiguous four-transaction fixture proving the same deterministic one-to-one pair set regardless of insertion order. Targeted transfer tests 4/4, tsc, and diff-check passed.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Completed the first credential-free Phase 2 backend slice: transfer candidate detection, durable reciprocal state machine, sync integration, and JSON CLI confirm/reject with fixture-backed failure coverage.
<!-- SECTION:FINAL_SUMMARY:END -->
