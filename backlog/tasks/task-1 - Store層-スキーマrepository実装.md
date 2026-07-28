---
id: TASK-1
title: 'Store層: スキーマ+repository実装'
status: Done
assignee:
  - '@hsat-t-009'
created_date: '2026-07-12 00:36'
updated_date: '2026-07-14 03:50'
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
- [x] #1 設計書§5.3の全テーブル(institutions/accounts/balance_snapshots/transactions/positions/prices)がマイグレーションで作成される
- [x] #2 repositoryのfixtureテストが0失敗でその出力が報告に貼られている
- [x] #3 実データ・DBファイルがコミットに含まれない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Implement SQLite schema and repository-only writes. 2. Add fixture tests for all tables and idempotent upserts. 3. Verify npm test and tsc.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented schema/repository with fixture coverage. Validation passed: npm test (3 pass, 0 fail); npx tsc --noEmit (exit 0). Evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md

2026-07-12 revalidation after a reported prior failure: npm test passed (3/3, 0 fail) and npx tsc --noEmit exited 0. Fresh evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md

2026-07-14 revalidation: scoped store/CLI/mf-legacy tests passed 26/26; full suite passed 153/153 with an isolated empty Docker config because the local Docker Desktop credential helper hangs on public image metadata; npx tsc --noEmit exited 0. Schema runtime check returned all six Phase 1 tables. Evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md

2026-07-14 final gate: made the Docker integration test hermetic by giving only its Docker child processes a temporary empty DOCKER_CONFIG; the required unmodified command npm test now passes 153/153 with 0 failures and 0 skips. npx tsc --noEmit exits 0. Evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Store Phase 1 contract remains satisfied: all six §5.3 tables and repository write APIs are covered; fresh scoped/full tests and typecheck passed.
<!-- SECTION:FINAL_SUMMARY:END -->
