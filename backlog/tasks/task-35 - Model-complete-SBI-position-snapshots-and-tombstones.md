---
id: TASK-35
title: Model complete SBI position snapshots and tombstones
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 12:51'
updated_date: '2026-07-13 13:04'
labels: []
dependencies: []
modified_files:
  - README.md
  - docs/design.md
  - docs/learnings/2026-07-13-complete-position-snapshot-tombstones.md
  - src/connectors/types.ts
  - src/connectors/sbi-securities/index.ts
  - src/ingest/sync.ts
  - src/store/repository.ts
  - src/mcp/store.ts
  - test/sbi-securities.test.ts
  - test/store.test.ts
  - test/mcp.test.ts
priority: high
ordinal: 34000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Treat a fully validated SBI portfolio artifact as a complete per-account/as-of position snapshot. Preserve historical zero-quantity tombstones while keeping current holdings and held-instrument consumers positive-only. No live SBI account access.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A complete snapshot marker is emitted only after all expected SBI portfolio sections and valuation/provenance fields validate
- [x] #2 Marker, positions, tombstones, and same-date balance snapshot are written in one IMMEDIATE financial transaction; any parse, validation, provenance, or write failure leaves no financial writes
- [x] #3 For each account/as-of date, previously latest positive instruments absent from the complete snapshot receive quantity=0 tombstones with previous symbol, name, acquisition price, currency, and current artifact provenance
- [x] #4 Account and section completeness are isolated; records from another account or section never satisfy or affect the snapshot
- [x] #5 Same-date re-import is idempotent and an older as-of import cannot corrupt later snapshot state
- [x] #6 Tests cover sold-to-zero then rebuy, an all-sold empty section, same display symbol with distinct instrument identity, and a zero tombstone with raw provenance
- [x] #7 Repository rejects non-finite or negative quantities at ingest without changing existing invalid-schema migration policy
- [x] #8 Raw history and deterministic exports retain zero rows; dashboard/MCP current holdings and J-Quants held filtering use latest quantity greater than zero
- [x] #9 SBI fixture/mock tests only; no real brokerage access
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add an explicit positionSnapshot normalized record emitted per SBI account only after the entire expected-section, valuation, pagination, and provenance bundle validates; include zero balances for empty sections.
2. Validate snapshot/balance/position cohesion before persistence, then in the existing single IMMEDIATE transaction upsert explicit records and zero tombstones for the latest open instruments missing from each account/date snapshot.
3. Reject non-finite/negative Repository quantities and filter MCP current holdings to positive latest rows; retain raw positions/export rows and rely on the already-positive dashboard/J-Quants queries.
4. Add fixture-only lifecycle, rollback, provenance, identity-isolation, old-date, current-filter, and deterministic-history tests; update README/design; run targeted/full validation and finalize through Backlog CLI.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented explicit per-account positionSnapshot records after full SBI portfolio validation. Empty valid sections create balance=0 markers. Persistence validates marker/balance/position cohesion, rejects stale as-of dates, and writes explicit rows plus missing-instrument zero tombstones in the existing IMMEDIATE transaction. Dedicated tombstone persistence preserves previous instrument_id and semantics without symbol re-derivation. Repository rejects negative/non-finite quantities; MCP current positions now require latest quantity>0. Dashboard and J-Quants already used positive-only latest queries.

Validation: focused SBI/Store/MCP/J-Quants 33/33; asset-lakehouse full 92/92; asset typecheck/build pass; asset audit 0 vulnerabilities; asset diff-check pass. mf-dashboard full 53/53; lint 0 errors (2 pre-existing seed-demo warnings); build pass; audit 0 vulnerabilities; diff-check pass. No live SBI access, commit, push, or deploy.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Implemented complete SBI position snapshot semantics with per-account markers, zero balances for empty sections, instrument_id-preserving tombstones, stale snapshot rejection, current positive-only views, and fixture-backed lifecycle coverage. All asset-lakehouse and dashboard validation passed.
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 Targeted and full tests, typecheck, build, audit, and diff checks pass
- [x] #2 README and design document the complete snapshot contract and current-versus-history semantics
- [x] #3 No TASK-34 entrypoint/lock, mf-legacy, or UI implementation files are changed
<!-- DOD:END -->
