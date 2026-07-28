---
id: TASK-16
title: Phase 3の決定的exports生成とsync後自動再生成
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 02:36'
updated_date: '2026-07-13 02:45'
labels:
  - phase-3
  - backend
  - export
dependencies: []
references:
  - docs/design.md
modified_files:
  - .gitignore
  - docs/design.md
  - docs/learnings/2026-07-13-sync-export-orchestration-boundary.md
  - src/cli.ts
  - src/store/export.ts
  - src/store/repository.ts
  - test/connectors.test.ts
  - test/export.test.ts
ordinal: 16000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §5.4/Phase 3に従い、Store正本7テーブルを決定的なJSON/CSV exportsとしてatomic生成する。CLIは全テーブルまたはallowlist内1テーブルを出力し、Store更新を伴うfull/parse-only sync成功後にはALH_EXPORT_DIRへ両formatを自動再生成する。fetch-onlyと全skipでは生成しない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 設計7テーブルの全行が固定allowlistと決定的な列・行順序でJSON/CSVへ生成され、balance_snapshotsは最新だけでなく全履歴を含む
- [x] #2 CSVがcomma、double quote、newline、nullをRFC 4180互換に扱い、JSON/CSVの各ファイルが同一directoryのtemp fileからrenameされる
- [x] #3 alh export --format json|csv [--table]がtable省略時に全7テーブル、指定時に1テーブルを生成し、unsupported format/tableは非0で失敗する
- [x] #4 CLIのstructured JSONが生成pathとtable別row countを返し、ALH_EXPORT_DIR未指定時はcwd/exportsを使う
- [x] #5 Store変更に成功したfull/parse-only sync後は両format全7テーブルを再生成し、fetch-only・scheduled全skip・失敗時には生成しない
- [x] #6 fixture testsがbalance全履歴、CSV特殊文字/null、決定的再生成、atomic失敗保全、sync mode条件、CLI失敗を証明する
- [x] #7 npm test、npx tsc --noEmit、npm run build、git diff --checkが成功し、exports/・temp・実DB・raw・資格情報をgit差分へ含めない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. export moduleに固定table metadata、deterministic SELECT、JSON/CSV serializer、atomic writerを実装する。2. CLI exportを全/単一tableとstructured paths/countsへ接続する。3. sync orchestrationでStore変更成功時だけ両format全tableを再生成する。4. fixture/CLI testsで履歴・escaping・atomicity・mode gating・failureを検証する。5. full validationとdata hygiene監査後にBacklogをDoneへ最終化する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented one fixed allowlist/metadata source for the seven Store tables with explicit columns and deterministic primary-key ordering. Repository exposes only the typed exportRows boundary. JSON is stable and newline-terminated; CSV uses CRLF, doubles embedded quotes, quotes comma/quote/newline fields, and renders null as an empty field. Every target is written to a unique same-directory temp file and renamed, with temp cleanup on failure.

Manual CLI export returns absolute table/format/path/row counts for all seven tables or one validated table. ALH_EXPORT_DIR overrides cwd/exports. Automatic JSON+CSV regeneration is intentionally in CLI orchestration after every selected connector succeeds, and runs once only when at least one result is completed full/parse-only. This prevents per-connector duplicate generation and ensures fetch-only, all-skip, and connector failure do not publish exports.

Validation: export tests 4/4 cover all rows including balance history, deterministic bytes/order, comma/quote/newline/null CSV, atomic rename failure preserving the prior target and cleaning temp, all/single CLI output, invalid format/table and filesystem failure nonzero, full/parse-only generation, fetch-only/skip exclusion, and failed parse-only nonzero with no export directory. Full npm test: 26/26 pass. npx tsc --noEmit, npm run build, compiled export CLI help, and git diff --check pass. Artifact/secret/trailing-whitespace scans found no exports, temp, real DB, raw, .env, or credentials; dist remains ignored.

Recorded the non-obvious orchestration decision in docs/learnings/2026-07-13-sync-export-orchestration-boundary.md so future sync-derived outputs are published only after aggregate success.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Implemented deterministic, atomic JSON/CSV exports for all seven Store tables, upgraded alh export to all/single-table structured output, and regenerated both formats once after successful full/parse-only CLI sync while excluding fetch-only, all-skip, and failure paths. Added focused RFC CSV, history, atomicity, CLI, and sync-gating coverage; all 26 tests, typecheck, build, diff, and data-hygiene checks pass.
<!-- SECTION:FINAL_SUMMARY:END -->
