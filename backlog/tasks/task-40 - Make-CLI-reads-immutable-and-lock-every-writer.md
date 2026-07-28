---
id: TASK-40
title: Make CLI reads immutable and lock every writer
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 14:10'
updated_date: '2026-07-13 14:22'
labels: []
dependencies:
  - TASK-34
priority: high
ordinal: 39000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Close the production mutation boundary: query and explicit export commands must open an existing Store read-only without creating or migrating it, while the container entrypoint serializes every current Store/raw/export writer through the shared nonblocking lock.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 balance, networth, tx, and explicit export open the Store readonly with fileMustExist; missing or typo paths are not created, legacy schemas are not migrated, and export writes only its output files
- [x] #2 The shared entrypoint writer lock covers sync, market sync, reconcile capture-mf, transfers including listing, report, export, and import while preserving SBI validation before lock
- [x] #3 doctor, backup, raw retention, balance, networth, tx, help, and the doctor reconciliation path remain lock-free under their proven snapshot/output boundaries
- [x] #4 Busy output uses a fixed secret-safe payload naming the exact classified command and exits nonzero before CLI or financial filesystem mutation
- [x] #5 Tests cover missing paths, old-schema non-migration, representative two-process races for all new writer classes, and lock-free reads while another writer holds the lock
- [x] #6 README and design accurately describe readonly query/export behavior and the complete writer-lock classification
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Inventory CLI repository opens and current entrypoint/test harness classifications against the accepted mutation boundaries. 2. Add the narrowest readonly fileMustExist Store helper and route balance, networth, tx, and explicit export through it without changing writer commands. 3. Expand the existing exact-argv entrypoint classifier to every listed writer while preserving SBI preflight and fixed exact-command contention output. 4. Extend CLI tests for missing/legacy Store neutrality and entrypoint static plus representative real-process contention/read-bypass cases. 5. Synchronize README/design lock and readonly claims. 6. Run focused/full tests, typecheck, build, audit, diff/scope checks, then finalize TASK-40 from fresh evidence.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented readonly fileMustExist CLI query/export opens and expanded the production entrypoint lock to every current Store/raw/export writer, with global help bypass and SBI preflight preserved. Added missing/typo and legacy-schema neutrality tests plus current Store hash/size/mtime checks. Docker-backed contention now proves every newly classified writer exits 75 with its exact fixed command before CLI/financial touch, while the complete lock-free command set reaches the CLI during contention. Updated asset README/design and the NAS runbook. Fresh pre-review verification: focused CLI/export 7/7; entrypoint 5/5; dashboard operations boundary 1/1; full asset suite 145/145; typecheck, shell syntax, build, audit with 0 vulnerabilities, and both repos diff checks passed.

Root review accepted the implementation and independently reran the focused CLI, export, and entrypoint set 12/12, including real Docker contention. Final evidence remains full asset suite 145/145; focused dashboard operations boundary 1/1; TypeScript check, shell syntax, build, dependency audit with 0 vulnerabilities, and asset/dashboard diff checks passed.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Made balance, networth, tx, and explicit export require an existing read-only Store without migration, while preserving export-only output publication. Expanded the production advisory lock to every current Store, raw, or export writer with exact safe contention identities, preserved SBI preflight, and kept snapshot/query/help boundaries lock-free. Verified missing and legacy Store neutrality, real cross-command Docker contention, full regressions, build, audit, and synchronized operations documentation.
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 Focused/full tests, typecheck, build, dependency audit, and diff checks pass
- [x] #2 No unrelated refactor, dependency change, commit, push, deploy, or external financial data access is performed
<!-- DOD:END -->
