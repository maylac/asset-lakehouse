---
id: TASK-11
title: 時価未取得の保有銘柄を資産画面で明示する
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 01:59'
updated_date: '2026-07-13 02:10'
labels:
  - frontend
  - phase-4
  - correctness
dependencies: []
references:
  - /Users/maylac/workspace/asset-lakehouse/docs/design.md
  - /Users/maylac/workspace/mf-dashboard/src/app/bs/page.tsx
ordinal: 11000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §1.2/§5.3/§7のポートフォリオ要件。現行mf-dashboardはpositionsとpricesのINNER JOINで時価未取得銘柄を完全に隠し、保有件数も過少表示する。既存priced APIとinsightsを維持したまま、read-only Storeから時価未取得positionを取得し、家計の締め帳の資産画面で数量・取得額・基準日を正直に表示する。外部データ・資格情報・Store書込みは扱わない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Storeに最新positionがあり対応する価格がない銘柄も、資産画面に時価未取得として表示される
- [x] #2 時価未取得銘柄には数量・取得額・position基準日が表示され、時価・評価損益・保有比率には偽の0円を表示しない
- [x] #3 価格取得済み銘柄の既存getPortfolios API、評価額・損益集計、insightsの挙動を変更しない
- [x] #4 データ取得はread-onlyで、外部アクセスやStore書込みを行わない
- [x] #5 価格取得済みと未取得が混在するfixtureおよび時価未取得queryの回帰テストが成功する
- [x] #6 test、lint、TypeScript、production build、diff-checkが成功し、desktop/mobileで既存の台帳UIを崩さない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add a separate asset-lakehouse-only read query for latest positions without a matching price, leaving the portfolios view and Portfolio type unchanged. 2. Cover mixed priced/unpriced fixture behavior and prove read-only Store writes remain rejected. 3. Add one restrained ledger section to the BS page showing name, quantity, acquisition amount, and position date with explicit unavailable labels. 4. Run the full dashboard checks and synthetic desktop/mobile visual QA.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Luna implemented a separate asset-lakehouse-only getUnpricedPositions SELECT over latest positions without any matching prices. The existing portfolios compatibility view, Portfolio type, getPortfolios API, and insights code were left unchanged. The BS page now identifies priced coverage and renders unpriced holdings in the existing ledger-row pattern with name, quantity, position date, acquisition amount, and an explicit 時価未取得 badge; the copy states they are excluded from valuation, gain/loss, and allocation totals. Mixed fixture proof: priced Fixture Fund remains current_amount=240 and unrealized_gain=40, while Unpriced Fund is returned separately with quantity=3, acquisition_amount=150, date=2026-02-26. Existing read-only write-rejection test remains green. Final validation: npm test 28/28 pass; npm run lint 0 errors with 2 pre-existing seed-demo warnings; npx tsc --noEmit exit 0; npm run build pass; git diff --check pass. Production visual QA used only a synthetic Store with one priced and one unpriced holding. Desktop: /tmp/playwright/task11/.playwright-cli/page-2026-07-13T02-07-34-600Z.png. Mobile 390x844: /tmp/playwright/task11/.playwright-cli/page-2026-07-13T02-07-47-001Z.png. Browser reported 0 errors and one pre-existing Recharts initial-size warning. No external access, real data, credentials, Store mutation by the dashboard, commit, or push.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Kept priced portfolio and insights behavior intact while exposing price-missing holdings through a read-only query and an honest responsive BS ledger section that never fabricates zero valuation or gain.
<!-- SECTION:FINAL_SUMMARY:END -->
