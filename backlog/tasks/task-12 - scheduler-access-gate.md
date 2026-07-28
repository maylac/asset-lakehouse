---
id: TASK-12
title: scheduler access gate
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 02:08'
updated_date: '2026-07-13 02:11'
labels:
  - phase-2
  - backend
  - scheduler
  - safety
dependencies: []
references:
  - docs/design.md
modified_files:
  - docs/design.md
  - src/store/db.ts
  - src/store/repository.ts
  - src/ingest/sync.ts
  - src/cli.ts
  - test/store.test.ts
  - test/connectors.test.ts
ordinal: 12000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §3.3/§4.5/Phase 2の最小scheduler境界。nullable last_attempted_atを追加し、scheduled full/fetch-onlyを機関ごとAsia/Tokyo暦日1回に制限する。fetch前の原子的claimにより失敗後の自動再試行を防ぎ、手動syncは常時許可する。last_synced_atは成功したfull syncだけを記録し、parse-onlyは外部アクセスしないためgate/attempt/success更新の対象外とする。cron、複数機関失敗隔離、Discord通知は別スライス。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 fresh DBと既存DB migrationの双方でnullable institutions.last_attempted_atが存在し、last_synced_atと役割が分離される
- [x] #2 scheduled full/fetch-onlyはfetch前に機関ごとのattemptを原子的にclaimし、同じAsia/Tokyo暦日の再実行をfetchせず構造化skipする
- [x] #3 scheduled fetch失敗後の同日再実行はfetchを呼ばず、内部自動retryも行わない
- [x] #4 手動syncは同日でも許可されてattemptを更新し、その後の同日scheduled実行はskipされる
- [x] #5 parse-onlyはgate対象外でlast_attempted_atとlast_synced_atを変更しない
- [x] #6 last_synced_atは成功したfull syncだけ更新され、fetch-onlyまたは失敗では更新されない
- [x] #7 注入時計fixtureでJST日境界を証明し、CLI --scheduledのJSON/終了コードを検証する
- [x] #8 npm test、npx tsc --noEmit、git diff --checkが成功し、実データ・資格情報・raw artifactを差分に含めない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 正本とschema/migrationへlast_attempted_atを追加する。2. Repositoryにtransactional attempt claimとfull-sync success記録を追加する。3. syncへscheduled gateと注入時計を接続する。4. CLIへ--scheduledを追加する。5. migration/gate/failure/manual/parse-only/JST境界/CLI fixtureを検証し、cron・失敗隔離・Discordは別スライスとして残す。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Added nullable institutions.last_attempted_at to the canonical DDL plus an ALTER migration for existing Stores. Repository now claims each fetch attempt transactionally before access, using SQLite +9-hour date comparison for Asia/Tokyo day boundaries; last_synced_at remains separate and is written only after a successful full sync. CLI exposes --scheduled, manual sync bypasses the gate while recording an attempt, fetch-only is gated without recording success, and parse-only changes neither timestamp. Explicitly deferred cron registration, multi-institution failure isolation, and Discord notification. Validation: npm test 19/19 passed; npx tsc --noEmit exit 0; git diff --check exit 0; raw/ absent. No dependency, credential, or real-data changes.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Implemented the credential-free scheduler access gate with backward-compatible Store migration, per-institution JST daily attempt claims, failure-safe no-retry behavior, manual override, parse-only exemption, and structured CLI skips.
<!-- SECTION:FINAL_SUMMARY:END -->
