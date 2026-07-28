---
id: TASK-34
title: Share NAS writer lock with market sync
status: Done
assignee: []
created_date: '2026-07-13 12:44'
updated_date: '2026-07-13 12:54'
labels: []
dependencies: []
modified_files:
  - docker/alh-entrypoint.sh
  - test/entrypoint.test.ts
  - README.md
  - docs/design.md
  - docs/learnings/2026-07-13-container-one-shot-contracts.md
  - ../mf-dashboard/README.NAS.md
priority: high
ordinal: 33000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Make top-level sync and market sync use the same host advisory-lock namespace before any financial Store/raw/export write, with fixed-safe contention and crash release.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Exact argv prefixes sync and market sync acquire the same ALH_LOCK_FILE descriptor lock before CLI execution; other commands including doctor, balance, tx, export, and MCP remain lock-free
- [x] #2 SBI sync holding the lock makes J-Quants market sync fail fixed-safe and non-zero before CLI/Store/raw/export touch, and the reverse direction behaves identically
- [x] #3 SIGTERM or crash releases the FD lock automatically so the opposite writer succeeds with the existing lockfile and no stale-file deletion
- [x] #4 SBI configuration failures remain before flock and CLI with fixed path/secret-free output
- [x] #5 Existing production image, operations Compose mounts/network/profile, and SBI one-shot contract remain compatible
- [x] #6 Entrypoint syntax/static tests and Docker-backed real two-process integration cover both directions and recovery
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Classify only top-level sync and exact market sync argv as writer commands after existing SBI configuration preflight.
2. Acquire the existing ALH_LOCK_FILE FD via the same nonblocking flock path and preserve sync contention output while giving market sync a fixed command identity.
3. Extend entrypoint unit/static checks and add Docker-backed two-process contention in both directions with a fake node boundary that records any CLI/financial-path touch.
4. Prove SIGTERM/SIGKILL FD release, stale lockfile harmlessness, read-only commands lock-free, and Compose contract unchanged.
5. Update README/design and run targeted/full validation.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
The production entrypoint now classifies exact top-level sync and market sync argv prefixes and routes both through the single existing ALH_LOCK_FILE/FD9/flock -n path. SBI configuration/file preflight remains before lock acquisition. All other commands bypass the writer lock. SBI contention output remains unchanged; market contention uses the fixed market sync command identity with no path or secret.

Docker-backed integration builds the real production image and runs actual concurrent containers sharing one host state bind and util-linux flock. A hold stub is mounted only at the node/CLI boundary and writes per-run markers to data/raw/export when invoked. SBI holder -> market loser and market holder -> SBI loser both exit 75 with no loser CLI/financial marker. SIGTERM and SIGKILL release the FD lock; the opposite writer reaches its marker with the unchanged lockfile. Runtime sh -n and read-only lock-free behavior also pass.

Validation: entrypoint targeted 5/5; full asset-lakehouse npm test 90/90; npx tsc --noEmit; npm run build; npm audit --omit=dev --audit-level=high found 0 vulnerabilities; both repo diff/whitespace checks passed. Existing mf-dashboard operations Compose boundary test passed 1/1 without Compose changes. The extract-approach note was updated with the PATH-spawn and PID1-signal harness pivots.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Shared the NAS host advisory-lock namespace between top-level sync and market sync without broadening it to read-only commands. Real two-container contention in both SBI/J-Quants directions, pre-CLI financial-path non-touch, fixed-safe exit 75, SIGTERM/SIGKILL release, harmless stale lockfile, SBI preflight ordering, runtime shell syntax, existing Compose isolation, full regression, build, and audit are verified.
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 Targeted and full tests pass
- [x] #2 TypeScript check, build, audit, and diff-check pass
- [x] #3 README/design contract and Backlog evidence are finalized
<!-- DOD:END -->
