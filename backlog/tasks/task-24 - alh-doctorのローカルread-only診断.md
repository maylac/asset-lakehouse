---
id: TASK-24
title: alh doctorのローカルread-only診断
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 10:51'
updated_date: '2026-07-13 10:59'
labels:
  - phase-2
  - backend
  - doctor
  - safety
dependencies:
  - TASK-1
  - TASK-12
references:
  - docs/design.md
modified_files:
  - docs/design.md
  - src/doctor.ts
  - src/cli.ts
  - test/doctor.test.ts
  - docs/learnings/2026-07-13-readonly-local-doctor-diagnostics.md
ordinal: 23000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §3.3/§4.2/§6.1に基づき、現在not_implementedのalh doctorをネットワーク・credential・connector accessなしでStoreとraw参照整合性を診断できるCLIへ置換する。MF実データを要する--reconcileはdocs/design.md §9どおり別タスクに留め、このスライスでは明示的に拒否する。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 SQLite quick_checkとforeign_key_checkを診断し、DB破損またはFK違反をerrorとして返す
- [x] #2 institutionsを決定順で返し、enabledとattempt/sync時刻からnever_attempted、never_synced、latest_attempt_failed、syncedを表現し、attemptがsyncより新しい状態はdegraded/error、成功同値はhealthyとする。恣意的stale閾値は追加しない
- [x] #3 balance_snapshots/transactions/positionsのraw_refを重複排除して監査し、absolute、dot-dot escape、raw root外、missing fileをerrorにする。raw本文・path・credentialを公開せず件数と固定安全messageだけを返す
- [x] #4 --jsonは決定的structured result、human outputは理解可能で、errorが1件でもあれば出力を保持して非0、warningだけなら0、空DB/機関なしはwarningとする
- [x] #5 doctorはfinancial tablesを書き換えずexportsを生成せずconnector fetch/parseを呼ばない。前後DB hashまたはchange counterでread-onlyを検証する
- [x] #6 healthy、空、latest failure、missing/escape raw、FK/DB failure可能範囲、secret-bearing path/error非漏洩、CLI exit codeをfixtureで検証し、--reconcileは未対応として安全に非0で拒否する
- [x] #7 全npm test、tsc、build、diff、audit、artifact/secret scanが成功し、docs/design.mdのdoctor契約を最小更新する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. doctorの公開schema・severity・institution state・raw_ref安全検査をfixtureで固定する。2. 既存Storeをread-onlyで開くlocal診断moduleを実装し、quick_check/FK/institution/raw_refを決定順で集約する。3. CLIへJSON/human rendererと出力後non-zeroを接続し、--reconcileは明示拒否する。4. DB hash、exports不生成、connector未呼出、secret-bearing path非漏洩をnegative fixtureで証明する。5. 正本更新、全回帰・監査後にBacklogを完了する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented local-only doctor with readonly fileMustExist SQLite access. It runs quick_check and foreign_key_check; emits deterministic institution states without a stale threshold; treats active never-synced/latest-failed/malformed timestamps as errors while disabled historical failures are warnings; and suppresses malformed timestamp text. raw_ref values are UNION-deduplicated across balances/transactions/positions, checked for absolute paths, lexical escape, canonical symlink escape, existence and file type without reading contents, and summarized only by fixed message/count. JSON/human output is retained before non-zero error exit; warning-only empty Store exits zero. --reconcile is an explicit safe unsupported boundary. Validation: ./node_modules/.bin/tsx --test test/doctor.test.ts passed 6/6; npm test passed 59/59; ./node_modules/.bin/tsc --noEmit passed; npm run build passed; git diff --check passed; npm audit --omit=dev reported 0 vulnerabilities. DB hash remained unchanged, exports/raw directories were not created, unreadable raw body was not opened, and secret-bearing path/corrupt DB fixtures did not leak. Filename artifact scan, high-signal key/token scan, and source/docs secret-assignment scan found no matches. No dependency added.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Replaced not_implemented alh doctor with a deterministic local read-only health diagnostic for SQLite consistency, foreign keys, institution sync state, and raw provenance references. Errors preserve JSON/human findings then return non-zero; warnings return zero; fixed messages and aggregate counts prevent path, credential, stack, or raw-body disclosure. Doctor performs no connector access, Store writes, or exports, and --reconcile remains explicitly deferred to the MF parallel-run task.
<!-- SECTION:FINAL_SUMMARY:END -->
