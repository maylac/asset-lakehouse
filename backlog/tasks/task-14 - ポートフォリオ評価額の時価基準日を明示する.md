---
id: TASK-14
title: ポートフォリオ評価額の時価基準日を明示する
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 02:18'
updated_date: '2026-07-13 02:26'
labels:
  - frontend
  - phase-4
  - correctness
dependencies: []
references:
  - /Users/maylac/workspace/asset-lakehouse/docs/design.md
  - /Users/maylac/workspace/mf-dashboard/src/app/bs/page.tsx
ordinal: 14000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §1.2/§5.3/§7の時価・評価損益・監査可能性要件。現行mf-dashboardは最新pricesを使うがprice.dateを捨て、古い価格でも現在額として表示する。数値計算やinsights、TASK-11の時価未取得分離を変えず、priced銘柄の評価額を正確な時価基準日と対で表示する。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 価格取得済み銘柄ごとに、評価に使用した最新price.dateが時価基準日として表示される
- [x] #2 資産画面は現在額という表現を使わず、評価額と時価基準日を対で表示する
- [x] #3 複数銘柄の時価基準日が異なる場合、サマリーに最古日から最新日までの範囲が表示される
- [x] #4 既存の評価額・損益・保有比率・insightsの数値とTASK-11の時価未取得銘柄分離は変わらない
- [x] #5 asset-lakehouseのmixed price-date fixtureとlegacy demo queryの双方でprice_date契約をテストする
- [x] #6 test、lint、TypeScript、production build、diff-checkが成功し、desktop/mobileで既存の台帳UIを崩さない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add price_date to the TEMP portfolios projection without changing numeric expressions. 2. Expose price_date additively from getPortfolios, aliasing legacy row.date in demo mode. 3. Rename the BS column to 評価額 and add per-row and summary price-date quiet text without new styles, thresholds, or notifications. 4. Add mixed asset and legacy query tests, then run full validation and synthetic desktop/mobile QA.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented price_date as the latest ranked main.prices.date in the read-only compatibility view; legacy demo rows alias portfolios.date AS price_date. Numeric portfolio SQL expressions, insights, getUnpricedPositions, thresholds, notifications, and globals.css were not changed by TASK-14. Added mixed price-date coverage (2026-02-15 and 2026-03-01) and a real legacy demo DB query asserting 2026-01-31. Validation: npm test 29/29 passed; npm run lint passed with 0 errors and 2 pre-existing seed-demo warnings; raw rtk proxy npx tsc --noEmit passed; npm run build passed; git diff --check passed. Synthetic read-only visual QA: desktop 1440x1000 and mobile 390x844 showed 2026-06-30〜2026-07-12 summary range, per-row dates, 評価額 wording, horizontal table access, and unchanged unpriced separation; browser console 0 errors with one pre-existing Recharts initial-size warning. Evidence screenshots: /tmp/playwright/task14/.playwright-cli/page-2026-07-13T02-22-02-238Z.png, /tmp/playwright/task14/.playwright-cli/page-2026-07-13T02-23-05-535Z.png, /tmp/playwright/task14/.playwright-cli/page-2026-07-13T02-23-26-618Z.png. No credentials, real data, external accounts, commit, or push.

Independent root validation: mf-dashboard npm test 29/29; lint 0 errors (2 pre-existing demo warnings); noEmit typecheck; production build; diff-check; no remaining 現在額 copy under BS/data. Mobile and desktop synthetic screenshots inspected.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Portfolio evaluation amounts now carry the exact latest market-price date in both asset-lakehouse and legacy demo modes. The BS page uses 評価額, shows each priced holding's date and a min-to-max date range, while preserving all numeric and unpriced-position behavior. Verified by 29 tests, lint, raw TypeScript, production build, diff-check, and synthetic desktop/mobile QA.
<!-- SECTION:FINAL_SUMMARY:END -->
