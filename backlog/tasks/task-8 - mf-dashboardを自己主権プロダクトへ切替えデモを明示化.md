---
id: TASK-8
title: mf-dashboardを自己主権プロダクトへ切替えデモを明示化
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 01:29'
updated_date: '2026-07-13 01:38'
labels:
  - frontend
  - phase-4
  - correctness
dependencies: []
references:
  - /Users/maylac/workspace/asset-lakehouse/docs/design.md
  - /Users/maylac/workspace/mf-dashboard/src/lib/db.ts
ordinal: 8000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.mdのMoneyForward代替という最終状態へUIと起動契約を合わせる。現在はmetadata、ブランド、外部リンク、空状態がMoneyForward依存のままで、Store設定欠損時に旧mutable DBを暗黙作成する。既存の家計の締め帳デザインは維持し、通常起動はread-only asset-lakehouse Store必須、旧SQLiteデモは明示opt-inに限定する。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 UI、metadata、外部リンク、空状態からMoneyForwardおよびMF依存表現を除き、家計の締め帳へ統一する
- [x] #2 通常起動でASSET_LAKEHOUSE_DB_PATH未設定なら旧DBを作らず、復旧方法を示してfail-loudする
- [x] #3 MF_DASHBOARD_DEMO_MODE=1の明示時だけlegacy demo DBを作成・利用できる
- [x] #4 空状態とエラー文言がread-only Store閲覧と実際の復旧方法を正確に案内する
- [x] #5 default fail-loud、明示demo、Store read-only拒否のテストと既存test/lint/tsc/buildが成功する
- [x] #6 デスクトップと390pxでvisual QAし、既存の情報階層と操作性を退行させない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Keep the current ledger visual system; change only product identity and user-facing copy. 2. Make asset-lakehouse Store configuration the default contract and gate legacy creation behind MF_DASHBOARD_DEMO_MODE=1. 3. Update recovery/empty states and local demo instructions. 4. Add process-isolated configuration tests and rerun full UI/build/visual checks.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Luna implemented the self-sovereign cutover in mf-dashboard only. Product metadata/sidebar/empty states now use 家計の締め帳 and read-only asset-lakehouse Store language; MoneyForward branding and outbound links were removed in favor of internal /accounts actions. getDb now requires ASSET_LAKEHOUSE_DB_PATH unless MF_DASHBOARD_DEMO_MODE=1 is explicit. Added process-isolated tests proving the default path fails without creating data/moneyforward.db and explicit demo mode creates the legacy schema; existing Store missing-file and write-rejection tests remain green. README and package scripts document npm run seed:demo + npm run dev:demo. Validation: npm test 26/26 pass; npm run lint 0 errors (2 pre-existing seed-demo warnings); npx tsc --noEmit pass; npm run build pass; git diff --check pass; source grep found no user-facing MoneyForward/MF Dashboard/external-link strings. Production visual QA used synthetic demo data only. Desktop 1440x900: /tmp/playwright/task-8-prod/.playwright-cli/page-2026-07-13T01-37-08-548Z.png. Mobile 390x844: /tmp/playwright/task-8-prod/.playwright-cli/page-2026-07-13T01-37-17-186Z.png. No real financial data or credentials used; no commit or push.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Switched mf-dashboard to the 家計の締め帳 identity, made read-only asset-lakehouse Store configuration the default contract, gated legacy SQLite behind explicit demo mode, and verified tests/build plus production desktop/mobile screenshots.
<!-- SECTION:FINAL_SUMMARY:END -->
