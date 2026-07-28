---
id: TASK-41
title: mf-dashboardのデモDBを専用パスへ隔離する
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 14:14'
updated_date: '2026-07-13 14:41'
labels:
  - phase-4
  - frontend
  - safety
  - read-only
dependencies: []
references:
  - docs/design.md
  - /Users/maylac/workspace/mf-dashboard
modified_files:
  - ../mf-dashboard/README.md
  - ../mf-dashboard/package.json
  - ../mf-dashboard/src/lib/db.ts
  - ../mf-dashboard/src/lib/db.test.mjs
  - ../mf-dashboard/src/lib/db-mode.test.mjs
  - ../mf-dashboard/src/lib/demo-database.js
  - ../mf-dashboard/src/lib/demo-database-seed.js
  - ../mf-dashboard/src/lib/seed-demo.ts
  - ../mf-dashboard/src/lib/seed-demo.test.mjs
  - ../mf-dashboard/src/lib/legacy-portfolio-price-date.test.mjs
  - ../mf-dashboard/src/lib/monthly-summary-mutation-integration.test.mjs
  - ../mf-dashboard/docs/learnings/2026-07-13-demo-seed-toctou-ownership.md
priority: high
ordinal: 40000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
MF_DASHBOARD_DEMO_MODE のseedとruntimeを合成データ専用DBへ隔離し、既存の data/moneyforward.db や任意の非デモSQLite正本を破壊しない。デモDBの所有権を機械判定できる契約を設け、所有済みデモだけを安全に再seedする。asset-lakehouse read-only Store modeは変更しない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 seed:demo と dev:demo が同じ明示的な data/moneyforward-demo.db を使用し、data/moneyforward.db を作成・更新・削除しない
- [x] #2 demo ownership markerを持たない既存DB、またはその -wal/-shm companion がデモパスに存在する場合、seedは破壊せず明確に拒否する
- [x] #3 所有済みデモDBは反復seed可能で、2回のseed後に同一の論理データと件数になる
- [x] #4 自動testが任意の既存DBと -wal/-shm のbytes・mtime不変、拒否、反復seed、通常asset-lakehouse mode不変を証明する
- [x] #5 README、package scripts、runtime path、seed完了表示が専用デモDB契約で一致する
- [x] #6 mf-dashboard test/lint/tsc/build/audit/diff-checkが成功し、既存 data/moneyforward.db・実データ・依存・asset-lakehouse backend・commit/push/deployを変更しない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 現行seed/runtime/test/docのパス契約と既存差分を固定する。2. 共有demo path/ownership契約を最小化してruntimeとseedへ適用する。3. 一時workspace統合testで非所有DBとcompanions不変、反復seed決定性、通常Store mode不変を証明する。4. docs/scriptsを同期し全検証後にBacklogを完了する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
実装済み・root review待ち。data/moneyforward-demo.db + sidecar/internal UUID ownershipへ隔離し、反復seedは同一SQLite transactionで決定的に再生成する。preflight後のpathname置換TOCTOUはdev+ino+modeをopen前後で検証し、同じactual connection上の内部token確認後、そのhandleだけでmutationする方式へ修正。初回はopen(wx,0600)でidentity-bound reservation。markerless main、orphan WAL/SHM、stale sidecar + replacement、preflight直後replacement、mid-seed failureをbytes/mtime・rollback testで固定した。TASK-40後にstale化したdashboard integration fixture initializerは、backend内部をimportせず isolated Storeの report --month 2026-07 --json writer/migration境界へ更新。解法記録: docs/learnings/2026-07-13-demo-seed-toctou-ownership.md。

Review前検証: targeted 14/14、full npm test 60/60、npm run lint 0 errors（既存seed-demo unused warning 2）、npx tsc --noEmit成功、npm run build成功（warningなし）、npm audit --omit=dev --audit-level=high --offline 0 vulnerabilities、git diff --check成功。repoのdata/moneyforward-demo.db/.ownerは未作成。既存data/moneyforward.dbはino=74225129 size=49152 mtime=1783906773のまま。commit/push/deployなし。

Root独立review accepted。再実行結果: npm test 60/60、lint exit 0（同じ既存warning 2）、tsc成功、production build warningなし、full/prod audit 0、mf-dashboard git diff --check成功。data/moneyforward.dbはino=74225129 size=49152 mtime=1783906773のまま、repo demo DB/ownerなし。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
mf-dashboardのdemo seed/runtimeをdata/moneyforward-demo.dbへ隔離した。sidecar/internal UUIDと実ファイルidentityを同一SQLite handleへ束縛し、markerless・orphan companion・stale sidecar・TOCTOU置換を変更前に拒否する。所有済みdemoは決定的な1 transactionで再seedし、途中失敗は旧論理データを維持する。docs/scripts/testを同期し、root独立reviewを含む全検証で既存moneyforward.dbと保護対象bytes/mtime不変を確認した。
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 test/lint/tsc/build/audit/diff-checkの全結果をImplementation Notesへ記録する
- [x] #2 既存 data/moneyforward.db と保護対象DB/-wal/-shmのbytes・mtime不変を自動testと最終statで確認する
<!-- DOD:END -->
