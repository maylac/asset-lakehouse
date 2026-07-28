---
id: TASK-20
title: 月次集計再生成とalh report
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 03:55'
updated_date: '2026-07-13 10:42'
labels: []
dependencies:
  - TASK-17
references:
  - docs/design.md
modified_files:
  - src/store/repository.ts
  - src/report.ts
  - src/cli.ts
  - test/report.test.ts
  - docs/design.md
ordinal: 19000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §5.3/§6.1/Phase 2に基づき、transactionsから通貨別monthly_summariesを決定的に再生成し、本人が月次収支をMarkdownまたはJSONで確認できるalh reportを実装する。FX換算せず、confirmed transferだけを収支から除外し、Discord送信はこのタスクに含めない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 指定月のtransactionsからcurrency別に収入・支出・収支・貯蓄率を算出し、異なる通貨を合算しない
- [x] #2 confirmed transferだけを除外し、candidate/rejected/noneは通常取引として扱う
- [x] #3 monthly_summariesの指定月を単一transactionで再生成し、他月を保持し、再実行が冪等で、消えたcurrencyの古い行を残さない
- [x] #4 alh report --month YYYY-MMはMarkdownを既定出力し、--jsonでは通貨別summaryとカテゴリ内訳を構造化出力する
- [x] #5 --month省略時はAsia/Tokyoの当月を使い、不正月を非0でfail-loudし、0収入・空月の意味を明示する
- [x] #6 report更新後のexportsがStoreと一致し、失敗時に成功を報告しない
- [x] #7 mixed JPY/USD・confirmed transfer・zero income・empty month・再生成・Markdown/JSON/invalid inputをfixtureで検証し、全test/tsc/build/diff/auditが成功する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. transactions→月次集計の境界をRepositoryへ追加し、mixed currency・confirmed除外・zero income/null・category orderingをfixture化する。2. 指定月について同値既存行のid/created_atを保持し、値変更時だけ注入clockで更新、新規追加・消失currency削除を単一transactionで行う。3. report moduleでYYYY-MM/JST既定月、構造化payload、Markdown描画を実装しCLIの既定Markdown/--jsonへ接続する。4. report成功後にmonthly_summaries JSON/CSVを再生成し、export失敗は非0でsuccessを返さないことを検証する。5. targeted/full test、tsc、build、diff・artifact/secret監査を通し、task-finalization手順でTASK-20を完了する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Validation 2026-07-13: targeted report tests 6/6; full npm test 48/48; npx tsc --noEmit passed; npm run build passed; git diff --check passed; npm audit --omit=dev reported 0 vulnerabilities. Added direct fixture evidence that expense categories sort by larger spend first and category ascending on ties. Filename scan found no data/raw/exports/.env/.auth/database artifacts outside ignored build/dependency paths; high-signal private-key/token scan found no matches. TASK-20 added no dependency and preserves read-only defaults; it only adds the explicit local writer command alh report.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Implemented deterministic currency-separated monthly_summaries rebuild and alh report. Confirmed transfers alone are excluded; stale currencies are removed while other months and unchanged row identity/timestamps remain stable; the whole month refresh is transactional. Markdown is the default, --json is structured, Tokyo current month is the default, empty/zero-income states are explicit, and monthly JSON/CSV exports refresh only on report success. Verified with 6 targeted and 48 full tests plus typecheck, build, diff, dependency, artifact, and secret checks.
<!-- SECTION:FINAL_SUMMARY:END -->
