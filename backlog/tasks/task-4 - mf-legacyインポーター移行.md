---
id: TASK-4
title: mf-legacyインポーター(移行)
status: Done
assignee:
  - '@hsat-t-009'
created_date: '2026-07-12 00:36'
updated_date: '2026-07-14 03:50'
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
- [x] #1 旧DBのtransactions/assets履歴が新スキーマに冪等に取り込まれる(2回実行しても重複しない)
- [x] #2 取込後にalh networthが過去履歴を表示する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Implement read-only mf-dashboard DB and MF CSV importer. 2. Map legacy transactions/assets to new schema with deterministic IDs. 3. Add two-pass idempotency and networth tests.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented read-only mf-dashboard DB and CSV migration with deterministic transaction IDs and balance upserts. Two-pass fixture import and networth history validation passed. Evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md

2026-07-12 revalidation: two-pass DB/CSV idempotency fixture test passed; npm test passed (3/3, 0 fail); npx tsc --noEmit exited 0. Fresh evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md

2026-07-14 revalidation: scoped store/CLI/mf-legacy tests passed 26/26, including two-pass SQLite/CSV idempotency; full suite passed 153/153 with an isolated empty Docker config because the local Docker Desktop credential helper hangs on public image metadata; npx tsc --noEmit exited 0. Evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md

2026-07-14 final gate: made the Docker integration test hermetic by giving only its Docker child processes a temporary empty DOCKER_CONFIG; the required unmodified command npm test now passes 153/153 with 0 failures and 0 skips. npx tsc --noEmit exits 0. Evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
mf-legacy Phase 1 contract remains satisfied: WAL-consistent DB and CSV imports are idempotent and networth paths remain covered; fresh scoped/full tests and typecheck passed.
<!-- SECTION:FINAL_SUMMARY:END -->
