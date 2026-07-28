---
id: TASK-33
title: mf-dashboardのopen holdings契約を固定する
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 12:37'
updated_date: '2026-07-13 12:43'
labels:
  - phase-4
  - frontend
  - qa
  - read-only
dependencies: []
references:
  - docs/design.md
  - /Users/maylac/workspace/mf-dashboard
modified_files:
  - ../mf-dashboard/src/lib/db.ts
  - ../mf-dashboard/src/app/bs/page.tsx
  - ../mf-dashboard/src/app/insights/page.tsx
  - ../mf-dashboard/src/lib/ui-acceptance.test.mjs
  - ../mf-dashboard/src/lib/open-holdings.test.mjs
priority: medium
ordinal: 32000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
mf-dashboardのcurrent portfolioを最新の正数量だけに限定し、zero tombstoneと負数量を現在保有として表示・集計しない。BS/insightsはopen holdings（現在保有中）の画面契約を明示する。売却履歴・実現損益UI、asset-lakehouse backend/schema、pricingは変更しない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 latest quantity > 0 のpositionだけがcurrent valued/unvalued portfolioへ入り、zero/negativeは保有表示・集計・insights対象にならない
- [x] #2 t0 positive→t1 zeroでもraw positions 2行を保持し、別accountの同一instrument正数量はcurrentへ残る
- [x] #3 同日balance=0でasset current/historyが0となり、position tombstoneとbalance snapshotの役割分離を回帰testで固定する
- [x] #4 BS/insightsの文言が現在保有中の評価額・含み損益であり、売却履歴・実現損益を示さないことが明確である
- [x] #5 Storeはread-onlyでhash不変、既存loading/error/a11yと1200/390表示に退行がない
- [x] #6 target/full test、lint、tsc、build、audit、diff-checkが成功し、commit/push/deployなしで完了する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. current portfolio互換viewをlatest quantity > 0へ限定する。
2. zero/negative/別account/同日balance=0を1つのasset-lakehouse mode fixtureで回帰固定する。
3. BS/insightsの表示文言を「現在保有中」に限定して誤読を防ぐ。
4. target/full検証、production 1200/390 visual・console・overflow・hash不変を確認する。
5. Backlog証跡をfinalizeする。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
current portfolio compatibility viewをlatest quantity > 0に限定し、zero tombstoneとnegative snapshotをvalued/unvalued currentから除外した。売却履歴・実現損益UIは追加していない。

open-holdings fixtureで、sold accountのt0 positive→t1 zero、別accountの同一instrument positive、unpriced zero、negativeを同時に確認。current valuedは別accountの正数量だけ、unvaluedは空、sold raw rowsは2行・全raw rowsは6行を保持。insights集計はcurrent正数量だけ。同日balance=0でasset current/historyが0。readonly write拒否とSHA-256不変を確認。

BS/insightsは既存台帳UIを変えず、「現在保有中」の含み損益・銘柄・投資リターン・投資パフォーマンスと明記した。

production合成StoreでBS/insightsを1200x900/390x844確認。screenshots: /tmp/playwright/task33/screens/{bs,insights}-{1200,390}.png。全4画面overflow 0、console E0/W0、視覚確認済み。Store hashは起動前後4fa24d6433863320cfa2d32eda8e96da07d5ae593d5c7351e4d7445a851a47aaで一致。一時Store/server/browserを清掃済み。

検証: target 12/12、full npm test 53/53、npm run lint 0 errors（既存seed-demo warning 2）、npx tsc --noEmit成功、npm run build成功、npm audit --omit=dev --audit-level=high 0 vulnerabilities、mf-dashboard/asset-lakehouse git diff --check成功。asset-lakehouse backend/schema/pricing変更なし。commit/push/deployなし。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
mf-dashboardのopen holdings契約をlatest positive quantityへ固定した。zero/negativeをcurrent表示・集計から除外しつつraw snapshot履歴を保持し、BS/insightsの文言を現在保有中へ明確化した。read-only/hash、desktop/mobile、全自動検証を確認済み。
<!-- SECTION:FINAL_SUMMARY:END -->
