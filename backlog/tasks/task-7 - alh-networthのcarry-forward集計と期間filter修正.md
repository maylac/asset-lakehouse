---
id: TASK-7
title: alh networthのcarry-forward集計と期間filter修正
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 01:28'
updated_date: '2026-07-13 01:32'
labels:
  - phase-1
  - correctness
  - cli
dependencies: []
references:
  - /Users/maylac/workspace/asset-lakehouse/docs/design.md
  - >-
    /Users/maylac/workspace/mf-dashboard/docs/learnings/2026-07-13-staggered-balance-history.md
modified_files:
  - src/store/repository.ts
  - src/cli.ts
  - test/store.test.ts
  - test/cli.test.ts
ordinal: 7000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §6.1とPhase 1合否基準の総資産履歴を正確にする。現行Repositoryは観測日ごとの行だけをSUMするため、更新日がずれた口座が0円扱いになり偽の急落を生む。またCLIは--from/--toを定義するが無視している。各観測日時点の口座別最新既知残高を合算し、inclusiveな期間filterを実装する。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 各観測日について全口座のその日以前の最新残高を合算する
- [x] #2 staggered fixtureで1100から1120となり、1100から120の偽急落を生まない
- [x] #3 --fromと--toをinclusiveで適用し、from以前の残高をcarry-forward元として利用する
- [x] #4 不正な日付とfromがtoより後の場合はJSON errorと非0終了コードになる
- [x] #5 repositoryとCLIの回帰テスト、npm test、npx tsc --noEmit、git diff --checkが成功し、実データを含まない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add validated NetworthRange input and carry-forward SQL in Repository. 2. Wire CLI --from/--to through without changing other command surfaces. 3. Add staggered snapshot, inclusive boundary, invalid date, and reversed range tests. 4. Run full asset-lakehouse validation and record evidence.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented last-observation-carried-forward networth over observed dates, with inclusive range filtering that still considers pre-from balances. Strict YYYY-MM-DD calendar validation rejects malformed/nonexistent dates and reversed ranges through the existing JSON/nonzero CLI error path. Validation: npm test 10/10 passed; npx tsc --noEmit exit 0; git diff --check exit 0. No real data, credentials, raw artifacts, dependencies, or external access used.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Corrected alh networth to carry each account's latest known balance forward, wired inclusive --from/--to filters with strict validation, and added repository plus CLI regressions proving staggered balances no longer create false drops.
<!-- SECTION:FINAL_SUMMARY:END -->
