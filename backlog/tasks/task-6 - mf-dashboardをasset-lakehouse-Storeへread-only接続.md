---
id: TASK-6
title: mf-dashboardをasset-lakehouse Storeへread-only接続
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 00:53'
updated_date: '2026-07-13 01:15'
labels:
  - integration
  - phase-4
  - security
dependencies: []
references:
  - /Users/maylac/workspace/asset-lakehouse/docs/design.md
  - /Users/maylac/workspace/mf-dashboard/src/lib/db.ts
ordinal: 6000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §4.5/§5.3/§8.1のPhase 4データ境界。mf-dashboardは現在legacy moneyforward.dbをread-writeで初期化するため、本番ではasset-lakehouse SQLite正本をread-onlyで開き、UI既存クエリに必要な互換VIEWを接続時に提供する。ローカルUIサンプル用legacy modeは残してよいが、Docker/NAS経路はasset-lakehouse modeを既定とする。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 設定されたasset-lakehouse DBをfileMustExistかつread-onlyで開き、欠損時に空DBを作らずfail-loudする
- [x] #2 transactions/assets/portfolios/accounts/monthly_summariesの互換投影がfixture Storeで既存UIデータAPIを満たす
- [x] #3 UI接続からSQLite正本へのINSERT/UPDATE/DDLが拒否されることをテストで示す
- [x] #4 NAS DockerのSQLiteマウントがread-onlyで、実データや認証情報が差分に含まれない
- [x] #5 asset-lakehouseとmf-dashboardの関連テスト・型検査・production buildが0失敗
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add an explicit asset-lakehouse DB mode that opens the existing file read-only and fails if missing. 2. Create connection-local compatibility views mapping the new schema to the legacy UI query shape. 3. Add fixture tests for data projection and write rejection. 4. Switch Docker/NAS configuration to a read-only Store mount while retaining local legacy demo mode. 5. Run both repositories' checks.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented ASSET_LAKEHOUSE_DB_PATH mode in mf-dashboard with readonly and fileMustExist, connection-local TEMP compatibility views, per-account latest balances, carry-forward history, confirmed-transfer exclusion, missing account status, and latest priced positions. Added real SQLite fixture tests for every existing data API, missing-file refusal, and rejected main writes. NAS Compose mounts one existing Store file read-only with host-path creation disabled; .env.nas.example is explicitly included. Validation: mf-dashboard 23 tests passed, lint 0 errors with 2 pre-existing seed-demo warnings, standalone TypeScript check passed, production build passed, Docker Compose config passed. asset-lakehouse 8 tests passed and TypeScript check passed. git diff --check passed in both repositories.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Connected mf-dashboard to an existing asset-lakehouse Store through read-only TEMP compatibility views while preserving local legacy mode; proved UI mappings, fail-loud missing mounts, rejected writes, NAS read-only configuration, and both repositories' validation suites.
<!-- SECTION:FINAL_SUMMARY:END -->
