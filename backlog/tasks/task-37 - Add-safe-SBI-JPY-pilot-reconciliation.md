---
id: TASK-37
title: Add safe SBI-JPY pilot reconciliation
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 13:13'
updated_date: '2026-07-13 13:35'
labels: []
dependencies: []
priority: high
ordinal: 36000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Capture an immutable WAL-consistent MoneyForward reference without importing it, then compare a strictly pinned SBI-JPY pilot contract against exact-date Store balances. The v1 verdict can pass only the pilot scope and must always report phase4Eligible=false; global scope is unsupported.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 reconcile capture-mf publishes a validated content-addressed standalone SQLite snapshot without Store import, exports, network, credentials, or source mutation
- [x] #2 doctor reconcile accepts only an externally SHA-pinned strict regular-file contract and a contained immutable reference whose digest and sidecar-free identity remain stable
- [x] #3 target health and exact-date reconciliation use one read-only fileMustExist connection and one consistent read transaction; normal doctor errors block comparison pass
- [x] #4 pilot contract validates a closed one-calendar-month JPY window, pinned holidays, safe IDs, nonempty disjoint many-to-many groups, and exhaustive observed/scoped mappings
- [x] #5 every expected business date requires exactly one row per mapped member; partial data, group compensation, carry-forward, window shrinking, unsafe amounts, and unsupported currencies cannot pass
- [x] #6 only complete coverage ending in at least three all-group zero business dates returns pilot_scope_pass, while phase4Eligible is always false and global scope is fixed unsupported
- [x] #7 structured and human output reveal only fixed codes, safe aliases, dates, counts, and digests; failures retain output and return nonzero
- [x] #8 tests cover malicious WAL sidecars, symlinks, hashes and replacement races, partial/exhaustive/date/calendar/streak/overflow/health boundaries, read neutrality, and poison environment
- [x] #9 README and design document pilot-only semantics and live MF/SBI semantic-equivalence blocker
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Define the strict v1 SBI-JPY pilot contract and safe public result types in a dedicated reconciliation module; verify malformed, unknown, unsupported, and unsafe fields fail closed.
2. Implement capture-mf with readonly VACUUM INTO, snapshot integrity/schema/data validation, content-addressed mode-0600 no-clobber publication, and safe metadata-only output; verify source main/WAL hashes remain unchanged.
3. Refactor doctor minimally so an already-open readonly Store can be inspected, then implement one-connection/one-transaction exact-date reconciliation against a byte-pinned reference with containment, sidecar, digest, and post-read identity checks.
4. Wire CLI commands and fixed safe JSON/human errors without opening the writable Repository or reading connector credentials.
5. Add adversarial focused tests for WAL/symlink/hash/TOCTOU, exhaustive mappings, complete dates, no carry-forward/window shrink/group compensation, safe integers, streak/calendar, health blocking, and neutrality.
6. Update README/design for pilot-only semantics and the live semantic-equivalence blocker.
7. Run focused regressions, full tests, typecheck/build/audit, inspect the final diff, and update TASK-37 acceptance/DoD only from fresh evidence.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented a strict, externally pinned SBI-JPY pilot reconciliation. `reconcile capture-mf` creates a readonly VACUUM-INTO, WAL-consistent standalone MoneyForward reference and content-addressed no-clobber publication with final inode/size/mode/hash checks. `doctor --reconcile` validates a strict pilot contract, explicit MF exclusions, exact JPY target exhaustiveness, pinned weekday holidays, exact-date complete member coverage, per-group comparison, and terminal three-zero-day streak while always returning phase4Eligible=false. Reference bytes are deserialized read-only after digest/sidecar/containment checks and pathname identity is revalidated after queries. Normal doctor errors block pass on the same readonly Store connection/transaction. README/design document the pilot-only workflow and the live MF/SBI semantic-equivalence blocker.

Fresh verification (2026-07-13): `npm run build` passed; `npx tsx --test test/reconcile.test.ts test/doctor.test.ts` passed 31 tests; `npm test` passed 122 tests; `npm audit --audit-level=high` reported 0 vulnerabilities; `git diff --check` passed. No commit, push, deploy, live MF/SBI access, credential use, or account action was performed.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Implemented a no-import, WAL-consistent MoneyForward reference capture and externally pinned SBI-JPY pilot reconciliation with exact-date complete-member checks, explicit MF exclusions, three-terminal-zero-day acceptance, safe outputs, and permanent Phase 4 blocking. Verified build, 31 focused tests, 122 full tests, zero high audit findings, and clean diff checks; documented live semantic-equivalence as the remaining external blocker.
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 Focused and full tests, typecheck, build, audit, and diff checks pass
- [x] #2 TASK-31, TASK-35, TASK-36, doctor, and CLI regressions remain green
- [x] #3 No commit, push, deploy, or live MF/SBI access is performed
<!-- DOD:END -->
