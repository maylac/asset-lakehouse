---
id: TASK-39
title: Add read-only raw retention planner
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 13:40'
updated_date: '2026-07-13 13:52'
labels: []
dependencies: []
priority: high
ordinal: 38000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Plan raw retention without deleting or mutating data. Keep the as-of calendar month plus the prior 12 months in full, one oldest daily bundle per older namespace-month, every Store-referenced bundle, and all mf-reconcile material; fail closed on unsafe layouts or references.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 alh raw retention --as-of YYYY-MM-DD [--json] is dry-run only and exposes no apply/delete option
- [x] #2 The planner keeps 13 calendar months, oldest older monthly representatives, referenced date bundles, and all mf-reconcile material with deterministic SHA-256 output
- [x] #3 Unknown/future/escaping/symlink/nonregular layouts and absolute, escaping, missing, or unresolved raw references fail closed with fixed safe CLI output and nonzero status
- [x] #4 Store raw_ref values are read through one readonly fileMustExist database connection without migration; the planner performs no writes, network, credentials, export, or lock operations
- [x] #5 Tests cover calendar boundaries, namespace bundles, reference and pin behavior, adversarial filesystem/reference cases, WAL readonly operation, poison environment, unchanged input hashes/mtimes, and deterministic digest
- [x] #6 README and design document policy, planning unit, namespace allowlist, public metadata contract, and the absence of apply semantics
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Inventory the current raw-producing namespaces, date-bundle layouts, readonly Store query contract, reconciliation pin layout, and existing safety learnings. 2. Implement a dedicated read-only retention planner with strict as-of validation, namespace/layout containment checks, four-table raw_ref resolution, policy decisions, and deterministic content/metadata digest. 3. Wire only the raw retention CLI with fixed secret-safe success/failure output and no apply semantics. 4. Add focused filesystem/DB/WAL/neutrality/CLI adversarial tests, including all current bundle producers and calendar boundaries. 5. Document policy and explicit namespace-update requirement in README/design. 6. Run focused/full tests, typecheck, build, audit, diff/scope checks, then finalize TASK-39 from fresh evidence.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented the schema-v1 dry-run planner, strict current-producer allowlist/layout validation, readonly four-table raw_ref resolution, 13-calendar-month/oldest-representative/reference-bundle/reconcile-pin decisions, deterministic policy-and-identity-bound digest, fixed-safe CLI output, adversarial/WAL/neutrality tests, and README/design contracts. Fresh pre-review verification: focused doctor/reconcile/retention 46/46; full npm test 143/143; npm run build passed; high dependency audit found 0 vulnerabilities; git diff --check passed. Awaiting coordinator review before finalization.

Final coordinator review required file fingerprints to bind dev/ino/mode/size/mtimeNs plus content SHA-256; implemented canonical JSON fingerprint and added a same-byte different-inode replacement regression. Fresh final verification (2026-07-13): focused retention 16/16; full npm test 144/144; npm run build passed; npm audit --audit-level=high found 0 vulnerabilities; git diff --check passed. No apply/delete/lock expansion, commit, push, deploy, network, credentials, export generation, or live account action was performed.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added a fail-closed, read-only raw retention planner and the raw retention --as-of dry-run CLI. It protects 13 calendar months, oldest older monthly bundles, all Store-referenced bundles, and every reconciliation reference; validates the fixed producer allowlist and filesystem/reference containment; and returns only safe aggregate metadata plus an identity-bound deterministic digest. Verified 16 focused and 144 full tests, build, zero high audit findings, and clean diff checks; documented that apply/delete is absent.
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 Focused/full tests, typecheck, build, audit, and diff checks pass
- [x] #2 No apply/delete/lock expansion, commit, push, deploy, network, credential, or live account action is performed
<!-- DOD:END -->
