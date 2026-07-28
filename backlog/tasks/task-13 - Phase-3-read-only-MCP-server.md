---
id: TASK-13
title: Phase 3 read-only MCP server
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 02:14'
updated_date: '2026-07-13 02:26'
labels:
  - phase-3
  - backend
  - mcp
  - security
dependencies: []
references:
  - docs/design.md
  - 'https://modelcontextprotocol.io/docs/develop/build-server'
modified_files:
  - package.json
  - package-lock.json
  - docs/design.md
  - src/mcp/store.ts
  - src/mcp/server.ts
  - src/mcp/stdio.ts
  - test/mcp.test.ts
ordinal: 13000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §6.2/Phase 3のread-only MCPを@modelcontextprotocol/sdk 1.29.0 + zod 4.4.3のstdio serverとして実装する。get_networth/get_balances/get_transactions/get_positions/get_monthly_summary/query/list_transfer_candidatesだけを公開し、作用ツールtrigger_syncは別タスクへ除外する。ASSET_LAKEHOUSE_DB_PATH必須、SQLite readonly/query_only、schema fail-loud、query/row上限、readOnlyHintを強制する。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 @modelcontextprotocol/sdk 1.29.0とzod 4.4.3がexact pinされ、server生成とstdio entrypointが分離される
- [x] #2 ASSET_LAKEHOUSE_DB_PATHが必須で、StoreをfileMustExist+readonly+query_onlyで開き、required schema欠損を起動時にfail-loudする
- [x] #3 指定7 toolだけがinput/output schemaとreadOnlyHint付きで公開され、trigger_syncや資金移動toolが存在しない
- [x] #4 get_transactionsとqueryが最大200行、requested limitとtruncated metadataを正しく返す
- [x] #5 queryは単一SELECT/WITHかつprepared statementのreader/readonly確認を通るSQLだけ許可し、PRAGMA/ATTACH/DML/multi-statementを拒否する
- [x] #6 get_positionsが最新positionと最新priceを結合し、他のread toolsもfixture Storeの設計shapeを返す
- [x] #7 SDK Client transport統合テストでtools/listと全tool call、guard rejection、main DB書込拒否を証明する
- [x] #8 npm test、npx tsc --noEmit、git diff --checkが成功し、秘密・実DB・raw artifactを差分に含めない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. SDK/Zodをexact pinし、read-only Store open/schema guardを作る。2. transport非依存McpServerへ7 read toolをschema-firstで登録する。3. stdio entrypointを分離する。4. fixture StoreとSDK Clientのin-memory transportでlist/call/limit/query/write rejectionを統合検証する。5. 全検証・artifact監査後にBacklogを最終化する。trigger_syncは別タスクへ残す。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented with exact @modelcontextprotocol/sdk 1.29.0 and zod 4.4.3 pins. The production stdio entrypoint requires ASSET_LAKEHOUSE_DB_PATH; the factory accepts an explicit path for isolated protocol tests. SQLite opens fileMustExist+readonly, enables query_only, and validates required tables/columns before serving. query is constrained to one SELECT/WITH prepared statement with reader+readonly checks and a 200-row cap. trigger_sync remains deferred to a separate task; transfer confirmation/rejection remain CLI-only.

Validation: SDK Client + InMemoryTransport integration test lists exactly seven tools and calls all seven; guard cases reject PRAGMA, ATTACH, UPDATE, DELETE, data-changing WITH, multiple statements, excessive limits, and unknown input while preserving the fixture DB. npm test: 22/22 pass. npx tsc --noEmit: pass. git diff --check: pass. npm ls confirms SDK 1.29.0 and zod 4.4.3. Artifact scan found no secrets, .env, raw directory, or SQLite DB files outside node_modules.

Root review found that TypeScript emits under dist/src because tsconfig includes both src and test without rootDir, while package bin paths pointed at dist/*. Reopened to align package entrypoints with the actual compiled layout and add a build verification.

Root review follow-up resolved: package bin now points to the actual compiled layout (dist/src/cli.js and dist/src/mcp/stdio.js), and npm run build runs tsc. Build verification created both files; node dist/src/cli.js --help exited 0; env -u ASSET_LAKEHOUSE_DB_PATH node dist/src/mcp/stdio.js failed loudly with exit 1 and the required-path message. git check-ignore confirms both outputs are covered by dist/. Full 22-test suite, noEmit typecheck, diff check, dependency check, and artifact scan passed again.

Independent root validation: npm test 22/22; noEmit typecheck; npm run build; diff-check; exact dependency listing; compiled CLI --help; compiled MCP missing-path fail-loud; repository artifact scan all passed.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added the Phase 3 read-only stdio MCP server with seven schema-defined tools, strict SQLite/query guards, 200-row truncation, exact SDK/Zod pins, and SDK protocol integration tests. Package bin paths now match the verified TypeScript output under dist/src and npm run build is available. Full 22-test suite, compiled CLI/MCP smoke checks, TypeScript, diff, dependency, and artifact checks pass; trigger_sync remains intentionally excluded.
<!-- SECTION:FINAL_SUMMARY:END -->
