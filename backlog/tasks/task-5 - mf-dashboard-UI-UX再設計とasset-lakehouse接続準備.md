---
id: TASK-5
title: mf-dashboard UI/UX再設計とasset-lakehouse接続準備
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 00:42'
updated_date: '2026-07-13 01:00'
labels:
  - frontend
  - phase-4
dependencies: []
references:
  - /Users/maylac/tasks/uiux-modernization/wave-a/audits/mf-dashboard-luna.md
  - /Users/maylac/workspace/asset-lakehouse/docs/design.md
ordinal: 5000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §4.5/§8/§10 Phase 4の閲覧面。既存mf-dashboardの未コミットUI改修とLuna監査を引き継ぎ、家計・資産の鮮度、変化、要確認事項を一度で把握できるUIへ整える。実データや認証情報は扱わず、asset-lakehouse Store接続そのものは後続スライスとする。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 デスクトップと390px幅の双方で主要ページへ移動でき、現在地が視覚・意味の両方で示される
- [x] #2 未取込・正常な0円・エラー・最終取込時刻が区別して表示される
- [x] #3 キーボードフォーカスとreduced-motionが実装され、色だけに依存しない
- [x] #4 mf-dashboardのテスト・lint・production buildが0失敗
- [x] #5 実金融データ、SQLite runtime、認証情報が差分に含まれない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Existing dirty UI diff and Luna audit are reviewed before edits. 2. Refine the product-specific design direction and implement only missing/weak pieces. 3. Verify desktop and 390px screenshots plus accessibility states. 4. Run tests, lint, and production build.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Luna retained the product-specific 家計の締め帳 concept but shifted the palette from generic cream to a cool bank-passbook record-paper direction. Added Tokyo calendar/timestamp handling, 48-hour staleness, explicit empty/zero/partial/error states, mobile navigation, focus/reduced-motion behavior, and responsive chart fixes. Independent validation by root: npm test 20/20 pass; npm run lint 0 errors (2 pre-existing seed-demo warnings); npx tsc --noEmit exit 0; npm run build pass; git diff --check pass. Live screenshots verified at desktop, 390x844, and 769x900 with no horizontal overflow.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Completed the mf-dashboard UI/UX foundation for Phase 4: a responsive, accessible household-closing ledger that distinguishes data freshness and incomplete states. Desktop/mobile visual QA and all automated checks passed; read-only asset-lakehouse Store integration is tracked separately in TASK-6.
<!-- SECTION:FINAL_SUMMARY:END -->
