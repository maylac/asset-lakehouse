---
id: TASK-36
title: Keep monthly summaries consistent after mutations
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 12:55'
updated_date: '2026-07-13 22:10'
labels: []
dependencies: []
modified_files:
  - README.md
  - docs/design.md
  - src/cli.ts
  - src/ingest/mf-legacy.ts
  - src/ingest/sync.ts
  - src/store/repository.ts
  - test/mf-legacy.test.ts
  - test/monthly-consistency.test.ts
priority: high
ordinal: 35000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Atomically rebuild every affected month after connector, mf-legacy, and transfer mutations, then refresh exports with fixed-safe post-commit failure behavior.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria

- [x] Connector full and parse-only mutations rebuild every affected `YYYY-MM` across currencies in the same `BEGIN IMMEDIATE` commit/rollback boundary; fetch-only remains Store-read/write neutral apart from existing sync-attempt metadata.
- [x] Each successful connector is internally consistent even when another connector fails, and `sync-all` refreshes exports once after the batch.
- [x] mf-legacy SQLite and CSV imports rebuild every affected month in their existing atomic import transaction, including multi-year inputs.
- [x] Transfer confirm/reject rebuild both sides' months atomically, including cross-month pairs; confirmed transfers are excluded and rejected transfers remain included.
- [x] Monthly rebuild preserves `id` and `created_at` for unchanged values, removes currencies that disappeared, and rolls back the surrounding mutation if rebuild fails.
- [x] Successful import and transfer mutations refresh all-table JSON/CSV exports using existing per-file atomic writes; export failure exits nonzero with a fixed safe error while retaining the committed Store mutation.
- [x] Tests cover currency correction, multi-year legacy import, confirm-to-empty, partial connector success, injected rebuild rollback, idempotency, and export/Store parity.
- [x] README and design document the consistency boundary and explicitly keep full-batch generation-directory/pointer atomicity out of scope.
- [x] Existing dashboard/runtime, TASK-35 tombstones, entrypoint lock, and mf-legacy hardening tests remain green.

## Implementation Plan

1. Refactor repository monthly rebuild into a transactionless single-month primitive, a sorted/deduplicated multi-month transaction wrapper, and the existing single-month standalone API.
2. Route connector, mf-legacy, and transfer mutations through one immediate transaction that also rebuilds their affected months.
3. Add post-commit all-table JSON/CSV refresh to import and transfer CLI paths with the established fixed-safe failure contract.
4. Add focused regression tests and update README/design.
5. Run focused tests, full tests, typecheck/build/audit, and inspect the final diff without committing or deploying.

## Implementation Notes

Repository monthly rebuild now has a transactionless single-month core, a sorted/deduplicated multi-month core sharing one timestamp, and transaction-owning multi/single wrappers. Connector persistence, nested transfer candidate detection, sync-success marking, and affected-month rebuild share one immediate boundary; an injected rebuild failure proves the nested candidate SAVEPOINT and financial writes roll back together. mf-legacy DB/CSV imports use the same boundary. Transfer confirm/reject rebuild both dated sides, while candidate-detecting CLI listings refresh exports because they also mutate transaction state.

Import and transfer commands generate all 18 JSON/CSV files after Store commit. A per-file export error returns fixed `export generation failed` with nonzero status while retaining the committed Store state. Generation-directory/pointer batch atomicity remains out of scope.

Validation: focused connector/SBI/sync-all 31/31; focused monthly/report/transfer/import 26/26; final asset-lakehouse full 97/97; `npm run build` pass; `npm audit --audit-level=high` 0 vulnerabilities; asset diff-check pass. mf-dashboard full 53/53; lint 0 errors with 2 pre-existing seed-demo warnings; `npx tsc --noEmit` pass; production build pass; dashboard diff-check pass. Dashboard audit currently reports 3 high and 3 moderate transitive dev-toolchain advisories; TASK-36 changes no dashboard dependencies, so no unrelated lockfile mutation was made. No commit, push, deploy, live SBI access, or trading action.

## Final Summary

All transaction-derived monthly summaries now stay atomically consistent across connector sync, mf-legacy import, and transfer decisions, with deterministic multi-month rebuilding and post-commit export parity. Regression coverage includes currency replacement, multi-year import, cross-month transfer decisions, partial success, rollback injection, idempotency, candidate-listing exports, and fixed-safe export failure behavior.
