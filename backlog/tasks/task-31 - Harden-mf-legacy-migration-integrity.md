---
id: TASK-31
title: Harden mf-legacy migration integrity
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 12:21'
updated_date: '2026-07-13 12:49'
labels: []
dependencies: []
modified_files:
  - src/ingest/mf-legacy.ts
  - src/store/repository.ts
  - src/cli.ts
  - test/mf-legacy.test.ts
  - README.md
  - docs/design.md
  - docs/learnings/2026-07-13-wal-consistent-legacy-import.md
priority: high
ordinal: 30000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Content-address legacy DB/CSV raw bytes, parse RFC4180 UTF-8 BOM/cp932, preserve distinct assets and duplicate transactions, and make target writes atomic and doctor-healthy without expanding beyond design §9.1.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 RFC4180 quoted CSV supports commas, embedded newlines, escaped quotes, UTF-8 BOM, and cp932
- [x] #2 Two assets with the same type but different names remain distinct and legitimate duplicate transactions are preserved with stable source-id/canonical-ordinal dedupe keys
- [x] #3 All target writes run in one IMMEDIATE transaction and an injected failure leaves no partial financial or institution state
- [x] #4 Source DB/CSV hashes remain unchanged; raw tampering is rejected without overwrite; two-pass import is idempotent
- [x] #5 Only §9.1 transactions and assets are read from legacy sources, and doctor is healthy after import
- [x] #6 CLI failures return fixed safe output without source paths or internal details
- [x] #7 CSV input bytes and a WAL-consistent normalized legacy DB snapshot are content-addressed under raw/mf-legacy/<Tokyo-date>; imports parse saved raw and rows store a relative raw_ref
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Keep each published input's private mode-0600 temp alive and parse only that stable snapshot; revalidate final raw regular/content identity before parsing and inside the target IMMEDIATE transaction, with a post-publication replacement fixture. 2. Add a minimal repository transaction lookup and, for every parsed transaction inside the same IMMEDIATE transaction, reject pre-TASK31 dedupeKey-less IDs for the same mf-legacy account/source before writes. 3. For an existing source-ID/canonical new ID, compare account/source plus every normalized semantic field; skip exact matches and fail fixed on conflicts, without snapshot-hash namespacing. 4. Preserve atomic writes, safe CLI and raw artifacts; run targeted/full asset validation, then update only §9.1/learning/task evidence and finalize.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented a WAL-consistent read-only VACUUM INTO snapshot for legacy SQLite and exact-byte CSV archival, both content-addressed with no-clobber/fsync/regular-file and raw-root containment checks. Parsing is always from saved raw.

Transactions use source IDs or normalized canonical ordinals so legitimate duplicates survive. Asset identity hashes original type+name, maps known types to dashboard-compatible account classes, rejects duplicate account/date snapshots, and fails loudly on old collapsed TASK-4 accounts. All target institution/account/transaction/balance writes are one IMMEDIATE transaction and mark the importer doctor-healthy only on success. CLI failures are fixed and secret/path-free.

Validation: mf-legacy targeted 8/8; full npm test 82/82; npx tsc --noEmit; npm run build; npm audit --omit=dev --audit-level=high found 0 vulnerabilities; git diff --check plus changed-file trailing-whitespace scan passed.

Adversarial review reopened TASK-31: P1 raw publication-to-parse TOCTOU, P1 pre-TASK31 transaction ID duplication, and P2 source-id lineage collision require fixed fail-loud guards and new replacement/upgrade fixtures before completion.

Adversarial follow-up fixed all three findings. Parsing now uses the still-private publication temp, while the final raw path is checked for exact bytes/regular-file status before parsing and at both ends of the IMMEDIATE target transaction; a newly published hard link must also match dev/inode. A post-link symlink substitution fixture now fails with fixed integrity output and zero target state. Each parsed transaction checks the pre-TASK31 no-dedupe ID (including old CSV csv/default DB fallback account IDs) and refuses automatic repair. Existing new IDs are no-ops only when account identity, source, and every normalized semantic field match; cross-lineage and same-batch source-ID conflicts fail and roll back. Validation: mf-legacy targeted 12/12; full npm test 88/88; npx tsc --noEmit; npm run build; npm audit --omit=dev --audit-level=high found 0 vulnerabilities; git diff --check and scoped trailing-whitespace scan passed. No dependency, credential, real-data, MCP, or UI change.
<!-- SECTION:NOTES:END -->

## Comments

<!-- COMMENTS:BEGIN -->
author: Terra
created: 2026-07-13 12:25
---
Architecture checkpoint: legacy SQLite can hold committed rows only in WAL, so DB ingestion will use read-only VACUUM INTO to publish a consistent normalized snapshot, then hash and parse that saved snapshot. CSV remains byte-exact. Source main DB and WAL hashes are verified unchanged. Existing TASK-4 asset IDs are fail-loud detected before corrected writes to prevent silent double-counting.
---
<!-- COMMENTS:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Closed the adversarial gaps in TASK-31 without automatic data repair: raw parsing is pinned to a private verified snapshot and re-bound to the published raw reference at the Store transaction boundary; pre-hardening transaction IDs fail safely; reused source IDs are accepted only for exact semantic matches. Replacement, CSV-only legacy, cross-lineage, same-batch conflict, rollback, WAL, encoding, doctor, and safe CLI fixtures pass with the full suite and build/security checks.
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 Targeted and full tests pass
- [x] #2 TypeScript check, build, audit, and diff-check pass
- [x] #3 Design/runbook document only clarified contract and task evidence is finalized
<!-- DOD:END -->
