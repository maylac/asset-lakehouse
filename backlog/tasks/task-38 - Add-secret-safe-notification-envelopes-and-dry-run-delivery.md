---
id: TASK-38
title: Add secret-safe notification envelopes and dry-run delivery
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 13:38'
updated_date: '2026-07-13 13:47'
labels: []
dependencies: []
modified_files:
  - src/notifications.ts
  - test/notifications.test.ts
priority: high
ordinal: 37000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Create a notification-only boundary for deterministic, secret-safe event envelopes generated exclusively from typed monthly report, sync, market sync, and doctor results. v1 is local-only: memory dedupe and dry-run delivery, with no network, webhook, environment, secret, CLI parsing, Store, raw, or export mutation.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Every envelope has schemaVersion 1, one of the four fixed kinds, a fixed severity, a required safe logicalKey, deterministic SHA-256 eventId, and kind-specific content
- [x] #2 Factories accept typed result values only; canonicalization and eventId are independent of result input order, stable across retries, and different for different logicalKey values
- [x] #3 Monthly report content reuses renderMonthlyReport and preserves currencies without aggregation; only monthly_report content may contain report amounts
- [x] #4 Sync, market sync, and doctor content expose only safe connector/source IDs, fixed codes, and counts, never raw errors, stacks, paths, timestamps, amounts, credentials, or secrets
- [x] #5 Over-budget Discord content fails with a fixed error and is never truncated
- [x] #6 Memory dedupe and dry-run sinks return accepted or duplicate; delivery wraps sink failures as the fixed public error notification delivery failed
- [x] #7 Tests prove poison Discord environment variables are never read, duplicate handling works, raw/store/export remain unchanged, and secret-safe boundaries hold
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Inspect typed monthly report, sync, market sync, and doctor result contracts and existing rendering. 2. Add one dedicated notification module with strict factories, canonical hashing, content budget enforcement, memory dedupe, dry-run sink, and fixed delivery errors. 3. Add adversarial tests for order independence, retry identity, logical-key separation, secret safety, poison environment neutrality, budget failure, duplicate delivery, and filesystem neutrality. 4. Run focused/full tests, typecheck, build, audit, and diff checks; finalize TASK-38 from fresh evidence.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Checkpoint: added isolated src/notifications.ts and test/notifications.test.ts. Focused notification tests pass 6/6 and npx tsc --noEmit passes. Factories canonicalize typed inputs, render monthly reports through the existing renderer, reject unsafe IDs/codes and over-budget content, and expose only memory-dedupe/dry-run delivery with fixed failure wrapping.

Self-review hardening: canonical order now uses explicit semantic field tuples rather than object serialization; key insertion order is tested. Monthly input fails closed on duplicate currencies, inconsistent balance arithmetic, nonnegative categories, and unsafe numeric values. Market status and direct sink return values are runtime-validated. Focused tests remain 6/6. npm audit reports 0 vulnerabilities; tracked git diff --check passes. Full typecheck/build are awaiting the concurrently owned TASK-39 raw-retention checkpoint because its two TS2366 errors currently block the shared repo.

Final fresh verification on the converged shared tree: focused notification tests 6/6; npm test 128/128; npx tsc --noEmit passed; npm run build passed; npm audit --audit-level=high found 0 vulnerabilities; tracked and TASK-38 untracked diff whitespace checks passed; static scan found no environment, Discord webhook, HTTP, or fetch references. TASK-38 owns only src/notifications.ts, test/notifications.test.ts, and its Backlog record; it did not modify CLI, README, docs/design, Store, raw, exports, dependencies, or external state.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added deterministic v1 notification envelopes for monthly reports, sync failures, market failures, and doctor issues. Typed factories canonicalize semantic fields, fail closed on unsafe inputs and Discord overflow, and redact non-monthly content to safe IDs, fixed codes, and counts. Added local dry-run plus in-memory dedupe delivery with fixed public failures. Verified 6 focused and 128 full tests, typecheck, build, zero audit findings, and clean whitespace checks without network, external sends, commit, or push.
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 Focused and full tests, typecheck, build, audit, and diff checks pass
- [x] #2 No CLI, README, docs/design, HTTP/webhook/network, external send, commit, or push changes are made
<!-- DOD:END -->
