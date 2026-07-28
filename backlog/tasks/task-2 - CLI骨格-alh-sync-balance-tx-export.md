---
id: TASK-2
title: 'CLI骨格: alh sync/balance/tx/export'
status: Done
assignee:
  - '@hsat-t-009'
created_date: '2026-07-12 00:36'
updated_date: '2026-07-14 03:50'
labels: []
dependencies: []
ordinal: 2000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §6.1。commander構成。全サブコマンドに--json。syncは--fetch-only/--parse-only分離。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 alh --help が§6.1のコマンド群を表示する
- [x] #2 alh balance --json が構造化出力を返しテスト出力が貼られている
- [x] #3 終了コードで成否が返る(失敗ケースのテストあり)
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Implement commander alh skeleton for design §6.1. 2. Ensure every command has structured JSON mode and failure exit behavior. 3. Add CLI fixture tests.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented design §6.1 CLI skeleton and JSON mode on every command. Fixture CLI validation passed: help surface, balance JSON, and failure exit code. Evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md

2026-07-12 revalidation: npm test passed (3/3, 0 fail); alh sync/balance/tx/export --json emitted structured JSON; npx tsc --noEmit exited 0. Fresh evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md

2026-07-14 revalidation: scoped store/CLI/mf-legacy tests passed 26/26; full suite passed 153/153 with an isolated empty Docker config because the local Docker Desktop credential helper hangs on public image metadata; npx tsc --noEmit exited 0. balance --json returned structured JSON and help listed sync/balance/tx/export. Evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md

2026-07-14 final gate: made the Docker integration test hermetic by giving only its Docker child processes a temporary empty DOCKER_CONFIG; the required unmodified command npm test now passes 153/153 with 0 failures and 0 skips. npx tsc --noEmit exits 0. Evidence: /Users/maylac/workspace/hermes-hub/.hermes-sat/evidence/T-009/codex-final-report.md
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
CLI Phase 1 contract remains satisfied: sync/balance/tx/export and structured JSON behavior passed fresh scoped/full tests and typecheck.
<!-- SECTION:FINAL_SUMMARY:END -->
