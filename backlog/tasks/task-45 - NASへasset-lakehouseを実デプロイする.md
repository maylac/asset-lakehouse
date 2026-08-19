---
id: TASK-45
title: NASへasset-lakehouseを実デプロイする
status: Done
assignee:
  - '@codex'
created_date: '2026-08-01 08:21'
updated_date: '2026-08-01 08:55'
labels:
  - deploy
  - nas
  - phase-4
dependencies:
  - TASK-9
  - TASK-26
  - TASK-28
references:
  - README.NAS.md
  - docs/design.md
modified_files:
  - Dockerfile
  - package.json
  - package-lock.json
  - test/entrypoint.test.ts
  - docs/learnings/2026-08-01-legacy-docker-builder-copy-permissions.md
  - backlog/tasks/task-45 - NASへasset-lakehouseを実デプロイする.md
ordinal: 44000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
未配置のasset-lakehouseとasset-dashboardをUGNAS-YAMへ配置し、空Storeでも安全に初期化・診断してread-onlyダッシュボードを常駐させる。Cloudflare Tunnel/Access、SBI実データ取込、暗号化backupは利用可能な既存資格情報・外部媒体・入力がある場合のみ有効化し、無い場合は明確な停止条件として残す。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 NAS上で両repoがsibling配置され、Compose operations configが安全境界を満たす
- [x] #2 既存実データを上書きせずStoreが初期化され、doctor quickCheckがokを返す
- [x] #3 alh-dashboardがNAS上で常駐し、Storeをread-only mountして内部HTTP応答を返す
- [x] #4 Tunnel/Accessは既存アカウントを検査し、exact-email Allowを証明できる場合だけ有効化する
- [x] #5 実CSV不在時にSBI syncやschedulerを成功扱いせず、別backup媒体不在時に偽のbackupを作らない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. NAS・資格情報・実データをpreflight。2. sibling repoとruntime directoryを配置しComposeを検証。3. Synologyのlegacy builder互換のためDockerfileのCOPY --chmodをCOPY + RUN chmodへ最小変更し、再ビルド。4. writer reportでStoreを初期化しdoctor。5. dashboardを起動して内部HTTP health。6. Cloudflare/実取込/backupは前提が揃う範囲で接続し、最終状態を記録。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
初回Compose buildはNASにbuildx pluginが無く、asset-lakehouse DockerfileのCOPY --chmodで停止。daemon内蔵BuildKitもbuildx必須で利用不可。追加plugin導入ではなくlegacy builder互換の最小Dockerfile修正へ切替。

NAS sibling配置とCompose境界を検証。空Storeを初期化しdoctorはdatabase quickCheck=ok、警告は実金融機関未登録のみ。alh-dashboardは内部HTTP 200、host portなし、/app/store read-only。Cloudflare Tunnel asset-lakehouse-nasはHealthy/replica 1だが、アカウントにdomainが0件のためroute/Accessは作成せず外部非公開。SBI入力0件、schedulerなし、別媒体なしのためbackup未実行。Build時に検出したproduction advisoriesはSDK 1.30.0/Hono 2.0.10/fast-uri 3.1.4、Next 16.2.12/PostCSS 8.5.18/Sharp 0.35.0へ最小更新し、両runtime imageのnpm audit --omit=dev=0件を確認。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
asset-lakehouseとasset-dashboardをNASへ配置し、修正版production image、初期Store、read-only dashboard、routeなしのHealthy Cloudflare Tunnelまで稼働。内部HTTP 200、doctor quickCheck ok、runtime production audit 0件。実CSV・別backup媒体・Cloudflare domain不在のためsync/scheduler/backup/public Accessは安全に未有効化。
<!-- SECTION:FINAL_SUMMARY:END -->
