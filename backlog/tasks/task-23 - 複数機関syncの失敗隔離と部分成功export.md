---
id: TASK-23
title: 複数機関syncの失敗隔離と部分成功export
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 10:43'
updated_date: '2026-07-13 10:50'
labels:
  - phase-2
  - backend
  - sync
  - safety
dependencies:
  - TASK-12
  - TASK-16
references:
  - docs/design.md
  - TASK-12
modified_files:
  - docs/design.md
  - src/ingest/sync-all.ts
  - src/cli.ts
  - test/sync-all.test.ts
  - test/export.test.ts
  - docs/learnings/2026-07-13-sync-export-orchestration-boundary.md
ordinal: 22000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §3.3/§4.5/Phase 2とTASK-12の明示deferを実装する。複数connectorのうち1件が失敗しても後続を継続し、connector別結果を保持しつつ、成功したStore更新だけを一度exportする。失敗はCLI終了コードで通知するがJSON結果を失わず、credentialやstackを出力しない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 1件のconnectorが失敗しても後続connectorを実行し、入力順のconnector別completed/skipped/failed structured resultを返す
- [x] #2 少なくとも1件のfull/parse-only成功があれば失敗・skip混在時も全connector処理後にexportsを一度だけ再生成し、fetch-onlyだけ・全skip・全failedでは生成しない
- [x] #3 connector失敗またはexport失敗が1件でもあればCLIは非0で終了し、--json stdoutには成功・skip・失敗を含む全connector結果を残す
- [x] #4 scheduled claim、同日skip、自動retry禁止、last_synced_atは成功fullだけという既存契約を維持する
- [x] #5 failed resultとCLI出力は安全なerror messageだけを持ち、stack・credential・secretを出さない
- [x] #6 fake connectorsでfail-first/succeed-second、partial success、all failed、skip混在、export failureを検証する
- [x] #7 TASK-20を含む全npm test、tsc、build、diff、audit、artifact/secret scanが成功する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. sync orchestrationとCLI出力境界をfixtureで先に固定する。2. 個別sync例外をconnector単位のfailed resultへ正規化して後続を継続する最小orchestratorを追加する。3. 全connector処理後にcompleted full/parse-onlyがあればexportsを一度生成し、失敗フラグとexport失敗を終了コードへ反映しつつJSON結果をstdoutへ保持する。4. scheduled/no-retry/last_synced契約と安全なmessage-only errorを回帰検証する。5. targeted/full検証と監査後にBacklogを完了する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented syncAll as a sequential batch boundary around the unchanged single-connector sync contract. Each connector exception becomes an input-ordered failed result with fixed message connector sync failed; raw Error.message and stack are discarded. After all results, exactly one export is attempted only when a full/parse-only connector completed. Connector or export failure makes the batch and CLI non-zero while stdout retains every connector result. Validation: ./node_modules/.bin/tsx --test test/sync-all.test.ts test/connectors.test.ts test/export.test.ts passed 19/19; npm test passed 53/53; ./node_modules/.bin/tsc --noEmit passed; npm run build passed; git diff --check passed; npm audit --omit=dev reported 0 vulnerabilities. Filename artifact scan found no data/raw/exports/.env/.auth/database files outside excluded build/dependency paths; high-signal credential/key scan and source assignment scan found no matches. No dependency added.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added failure-isolated multi-institution sync orchestration. Connectors continue in input order after failures, completed/skipped/failed results are preserved, partial Store success exports once, non-mutating/all-unsuccessful runs do not export, and CLI returns non-zero without losing JSON results. Fixed public failure messages prevent connector or exporter errors from leaking stack or credentials. Existing scheduler claims, no-retry behavior, and full-only last_synced_at semantics remain covered.
<!-- SECTION:FINAL_SUMMARY:END -->
