---
id: TASK-17
title: Store・CLI・MCPの多通貨契約
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 02:47'
updated_date: '2026-07-13 03:04'
labels:
  - phase-3
  - backend
  - mcp
  - migration
  - currency
dependencies:
  - TASK-16
references:
  - docs/design.md
modified_files:
  - README.md
  - docs/design.md
  - docs/learnings/2026-07-13-sqlite-currency-migration-compatibility.md
  - src/connectors/types.ts
  - src/connectors/fixture-securities/index.ts
  - src/ingest/sync.ts
  - src/ingest/mf-legacy.ts
  - src/store/db.ts
  - src/store/repository.ts
  - src/store/export.ts
  - src/mcp/store.ts
  - src/mcp/server.ts
  - test/store.test.ts
  - test/connectors.test.ts
  - test/transfers.test.ts
  - test/export.test.ts
  - test/cli.test.ts
  - test/mcp.test.ts
  - test/mf-legacy.test.ts
ordinal: 17000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.mdでFX換算なし・全aggregateをcurrency別とする契約を先に固定し、Store migration、NormalizedRecord検証、Repository/CLI、read-only MCP、TASK-16 exportsへ一貫して実装する。JPY-onlyの金額意味は維持し、異なる通貨を合算・評価しない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 設計にFX換算なし、全aggregateはcurrency別、amount/acquisition_priceはaccount.currency、priceはprices.currencyの最小単位と明記される
- [x] #2 transaction/position NormalizedRecordがcurrency必須となり、同一artifact内の同一account currency不一致は口座・残高・取引・position書込前にfail-loudする
- [x] #3 monthly_summariesがcurrency NOT NULL DEFAULT JPYとUNIQUE(year_month,currency)を持ち、旧UNIQUE(year_month)表からid/data/created_atを保持してJPYへidempotentかつtransactionalにrebuildされる
- [x] #4 Repository.networthとCLIがcarry-forward後もdate,currency,amountを返し、JPY 1000とUSD 100を1100へ合算しない
- [x] #5 MCP get_transactionsがaccount currencyを返し、get_monthly_summaryが任意currency filterとcurrency別summariesを合算なしで返す
- [x] #6 MCP get_positionsがacquisitionCurrency/priceCurrency/statusを返し、valued時だけcurrentAmount/unrealizedGainを算出し、missing_price/currency_mismatchではnullにする
- [x] #7 monthly_summaries JSON/CSV exportがcurrency列と決定的なyear_month,currency順序を持つ
- [x] #8 fixture testsがJPY互換、多通貨非合算、migration rollback/idempotency、artifact currency conflict、CLI/MCP/exportを証明し、全test/tsc/build/diff/artifact監査が成功する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. docs/design.mdで通貨単位・aggregation・MCP shape・migration契約を先に固定する。2. monthly_summariesのtransactional rebuild migrationとRepository/normalized ingestion通貨invariantを実装する。3. networth/CLI、MCP transactions/monthly/positions、export metadataを契約へ揃える。4. legacy/JPY/multi-currency/conflict/rollbackをfixtureで回帰検証する。5. full validationとdata hygiene監査後にBacklogをDoneへ最終化する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Blindspot pass: monthly_summaryのfiltered output shape、既存account currencyと新artifactの差異、legacy partially-migrated schemaを明示判断してからコード化する。

Blindspot decisions approved before implementation: get_monthly_summary always returns a summaries array; currency filter narrows it to 0/1 rows. Currency consistency is preflighted within each artifact, while an existing account currency may be corrected by a later internally-consistent artifact. monthly schema completion is detected by currency constraints plus composite/legacy unique indexes.

Implemented transaction/position currency snapshots equal to account currency at ingestion. Legacy rows backfill from accounts.currency. The existing transaction hash intentionally excludes currency so legacy JPY re-import keeps the same identity; conflict update corrects the snapshot instead of inserting a duplicate. Transfer detection and candidate output use transaction currency, not mutable account currency.

monthly_summaries rebuild runs under an immediate transaction, copies id/data/nulls/created_at, restores max(old sqlite_sequence, current max id), and rolls back on copy constraint failure. MCP remains readonly: required currency columns fail loud on old schema; README/design require one successful writer CLI open before MCP restart.

Validation: npm test 32/32, npx tsc --noEmit, npm run build, compiled CLI help, and git diff --check pass independently in both Terra and root review. Fixtures cover JPY+USD non-summing, carry-forward, CLI tx currency, artifact conflict before financial writes, transaction identity correction, monthly migration sequence/idempotency/rollback, transfer snapshot currency, MCP transaction/monthly/valued-missing-mismatch positions, export currency columns/order, and readonly old-schema rejection then writer repair. Artifact/secret/trailing-whitespace scans found no raw, exports, data, DB/WAL/SHM/temp, .env, or credentials.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Defined and implemented the no-FX multi-currency contract across Store, normalized ingestion, CLI, MCP, transfer detection, and exports. Added transactional/idempotent monthly summary migration with identity/timestamp/sequence preservation, currency snapshots without changing legacy transaction IDs, currency-separated networth/monthly outputs, and explicit position valuation statuses. Full 32-test, typecheck, build, diff, readonly-upgrade, and data-hygiene validation passes.
<!-- SECTION:FINAL_SUMMARY:END -->
