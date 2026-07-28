---
id: TASK-29
title: J-Quants-V2国内株日次時価connectorとinstrument-identity移行
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 11:37'
updated_date: '2026-07-13 12:07'
labels:
  - phase-2
  - backend
  - market-data
  - migration
  - sbi
  - safety
dependencies:
  - TASK-3
  - TASK-17
  - TASK-26
references:
  - docs/design.md
  - 'https://jpx-jquants.com/en'
  - >-
    https://github.com/J-Quants/jquants-api-client-python/blob/main/jquantsapi/apis/v2/equities.py
priority: high
ordinal: 28000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
SBI手動CSVの保有銘柄と既存時価を壊さず、国内株だけを公式J-Quants V2のfixture/mock transportで日次更新できるようにする。instrument identity、scaled decimal price、provider別provenanceをStore正本へ追加し、MCP/dashboardの通貨非合算・valuation status・時価基準日を維持する。Yahoo scraper、米国株、非上場投信、配当、live API、実credential、支払い、NAS network serviceは対象外。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 instrument、price source、positions.instrument_id、scaled price/provenance schemaがtransactional・idempotentにmigrationされ、失敗時は旧schemaとfinancial rowsを保持する
- [x] #2 既存JPY/USD priceの件数・日付・通貨・価格意味を保持し、国内数字/英字code、米国ticker、投信hash、unknown legacyを衝突しないidentityへ移行する
- [x] #3 SBI current priceがpositionと同じinstrument_idを持ち、以後source_connector/fetched_at/raw_refをStoreへ保存する
- [x] #4 J-Quants V2 connectorはdate-only全市場paginationをcontent-addressed rawへ保存し、Cだけをdecimal exactにparseして国内保有instrument一致分だけStoreへ書く
- [x] #5 market syncはscheduled daily gate、固定安全failure、retryなし、parse-only network/credential/gateなしをfixture/mock transportで証明する
- [x] #6 alh market sync --source jquants --date YYYY-MM-DDとjson結果を追加し、live APIや実credentialなしで動作検証できる
- [x] #7 MCP/dashboardはinstrument_idとsource priorityで最新価格を選び、currency mismatch、missing price、時価基準日、通貨非合算、legacy demo互換を維持する
- [x] #8 API key/env/credential/支払い、Yahoo scraper、米国株/非上場投信/配当、通常test network accessを追加せず、alh-core-sbi network noneを維持する
- [x] #9 公式J-Quants V2、Free遅延とLight以上必要、coverage gap、外部blocked条件を設計とrunbookへ記録する
- [x] #10 asset-lakehouseとmf-dashboardの全test/lint/typecheck/build/audit、migration no-op/rollback、fixture CLI、secret scan、Docker境界検査が成功する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. migration fixtureでinstrument identity・scaled price・rollback/no-opを固定する。2. Store/NormalizedRecord/SBI persistenceを移行し既存全回帰を通す。3. mock transportのJ-Quants fetch/raw/parse/holdings filterとmarket sync CLIを実装する。4. MCP/dashboard compatibility viewをinstrument/source priorityへ更新する。5. docs/Backlogを同期し全回帰・Docker・secret/P0/P1監査を完了する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented transactional instrument/price-source/scaled-price migration with legacy JPY/USD preservation, SBI provenance, J-Quants V2 date-only mock transport/raw/parse flow, market CLI, nine-table exports, doctor price raw_ref audit, MCP/dashboard instrument-aware valuation, and fixed source labels. Live J-Quants HTTP/API key/subscription remains intentionally blocked; production full/fetch fails safely and parse-only is offline. Validation: asset npm run build + 75 tests; dashboard 48 tests + lint 0 errors (2 pre-existing seed warnings) + Next build; npm audit 0 vulnerabilities in both; Docker operations config network_mode none/no ports; secret/live-hook scan and git diff --check clean.

Recorded architecture approach: docs/learnings/2026-07-13-instrument-scaled-price-compatibility.md. Final doc consistency updated doctor raw_ref audit from 3 to 4 financial tables, excluding legacy NULL price provenance.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added offline-verified J-Quants V2 domestic-equity pricing and instrument identity migration without enabling live credentials or network access; preserved SBI fallback and legacy price meaning, updated MCP/dashboard/exports/docs, and passed full repository validation.
<!-- SECTION:FINAL_SUMMARY:END -->
