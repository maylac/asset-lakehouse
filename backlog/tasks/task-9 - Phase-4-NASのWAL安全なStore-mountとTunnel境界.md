---
id: TASK-9
title: Phase 4 NASのWAL安全なStore mountとTunnel境界
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 01:42'
updated_date: '2026-07-13 01:58'
labels:
  - phase-4
  - nas
  - security
  - cloudflare
dependencies: []
references:
  - /Users/maylac/workspace/asset-lakehouse/docs/design.md
  - >-
    https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/
  - 'https://developers.cloudflare.com/cloudflare-one/access-controls/policies/'
ordinal: 9000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §8のNAS公開境界をローカル構成へ反映する。現行ComposeはSQLite本体1ファイルだけをmountしてWAL/SHMを見落とし、dashboard portをhost公開している。Storeディレクトリ全体をread-onlyでmountし、dashboardはhost portを持たず、cloudflaredだけが専用networkから到達する構成にする。Cloudflareアカウント資源の作成・変更はこのタスクでは行わない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 docker compose configでalh-dashboardとcloudflaredが定義され、dashboardにhost公開portがない
- [x] #2 Storeディレクトリがdashboardへread-only mountされ、asset-lakehouse.dbと未checkpointのWAL/SHMを同時に参照できる
- [x] #3 cloudflaredはdashboard専用networkだけで接続し、Store mountを持たず、Tunnel tokenは環境変数からのみ受け取る
- [x] #4 WALにのみ存在するcommitをread-only dashboard接続が読める統合fixtureまたはcontainer smokeが成功する
- [x] #5 Runbookにremotely-managed Tunnelのorigin URL、本人メールだけのAccess Allow、default deny、authorized/unauthorized確認手順があり、Bypassを使わない
- [x] #6 compose config、mf-dashboard test/lint/tsc/build、git diff --checkが成功し、実token・実データを含まない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Replace the single-file bind with a read-only Store-directory bind and keep the DB path fixed inside the container. 2. Rename the dashboard service, remove host ports, and add a token-based cloudflared service on a dedicated network without Store access. 3. Add a WAL visibility integration fixture/smoke. 4. Update the NAS runbook with current remotely-managed Tunnel and exact-email Access/default-deny validation, but do not mutate Cloudflare. 5. Validate Compose and the full dashboard suite.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented in mf-dashboard: dashboard-only Store directory bind mounted read-only; no host port; cloudflared on one dedicated network with TUNNEL_TOKEN env and no Store volume. Added WAL visibility/read-only write rejection fixture and remotely-managed Tunnel/Access exact-email runbook. Cloudflare account resources were not changed.

Validation 2026-07-13: npm test 27/27; npm run lint 0 errors (2 pre-existing seed-demo warnings); npx tsc --noEmit; npm run build; docker compose config with redacted token; docker compose build alh-dashboard; git diff --check. All passed. Scoped secret scan found only documented redacted placeholder and no real token/data.

Additional container smoke: alh-dashboard:local served HTTP 200 from a synthetic Store with /app/store inspected as rw=false; container and fixture were removed after the check.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Hardened Phase 4 NAS boundary: WAL-safe read-only Store-directory mount, tunnel-only dashboard networking, environment-token cloudflared service, exact-email Access/default-deny runbook, and a WAL visibility regression test. Full dashboard, Compose, image build, and diff validation passed; account-side Cloudflare setup remains intentionally manual.
<!-- SECTION:FINAL_SUMMARY:END -->
