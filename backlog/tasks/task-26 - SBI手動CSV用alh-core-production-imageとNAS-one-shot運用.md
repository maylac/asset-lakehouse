---
id: TASK-26
title: SBI手動CSV用alh-core production imageとNAS one-shot運用
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 11:00'
updated_date: '2026-07-13 11:14'
labels:
  - phase-2
  - nas
  - docker
  - sbi
  - safety
dependencies:
  - TASK-3
  - TASK-23
  - TASK-24
references:
  - docs/design.md
  - /Users/maylac/workspace/mf-dashboard/README.NAS.md
modified_files:
  - .dockerignore
  - Dockerfile
  - docker/alh-entrypoint.sh
  - test/entrypoint.test.ts
  - docs/design.md
  - docs/learnings/2026-07-13-container-one-shot-contracts.md
  - ../mf-dashboard/docker-compose.yml
  - ../mf-dashboard/.env.nas.example
  - ../mf-dashboard/README.NAS.md
  - ../mf-dashboard/src/lib/compose-operations.test.mjs
ordinal: 25000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §8〜§10のNAS境界を、現在実装済みのSBI v1 manual-importに合わせて正直に具体化する。asset-lakehouseのproduction imageとmf-dashboard Compose operations profileを用意し、networkなし・非root・advisory lock付きのone-shot syncとして安全に実行する。自動ログインや日次scheduled成功はunattended connector追加まで有効化しない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 asset-lakehouseにmulti-stage production Dockerfileと.dockerignoreを追加し、build済みdist/src/cli.jsとproduction dependenciesでalhが動く。Playwright/Chromiumなし、非rootで、secret/data/raw/exportsをimageへCOPYしない
- [x] #2 mf-dashboard Composeにoperations profileのone-shot alh-core-sbiを追加し、Store/raw/exports/stateはRW、SBI importsはRO、network_mode none、ports/expose/cloudflared network/Store mountなしとする。dashboardのStore directory ROは維持する
- [x] #3 SBI envは/imports固定pathと非秘密alias/currency/as-of/expected sectionsだけを使い、必須envはfail-fastする。実CSV、credential、tokenをimageやenv exampleへ入れない
- [x] #4 entrypointはsync時だけOS flockを非blocking取得し、同一host state volumeの二重実行後発を金融処理前に固定structured JSONかつ非0で拒否する。crashで自動解放しstale lock削除不要、doctor等read-only commandはlockしない
- [x] #5 README.NASに手動CSV配置からprofile run、初回writer migration、doctor、dashboard確認までを記載し、SBIファイル未更新を日次成功扱いしない。将来scheduledはunattended connector追加後の無効templateだけを示す
- [x] #6 entrypoint lock unit/integration、image内alh helpと安全smoke、docker compose configでmount/network/port/profileを機械検証し、Docker daemon unavailable時はbuild blockerを明示する
- [x] #7 asset-lakehouse npm test/tsc/build/diff/audit、mf-dashboard test/lint/tsc/build/audit、artifact/secret scanが成功し、依存はflock提供OS package以外追加しない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. image/entrypoint/Composeの公開境界をfixtureとcompose config検査で先に固定する。2. asset-lakehouseにmulti-stage非root imageとsync-only nonblocking flock entrypointを追加する。3. mf-dashboard Composeへnetwork noneのoperations one-shotとRO/RW bind境界、非秘密env contractを追加する。4. README.NASと設計正本を手動SBI v1、writer migration、doctor、将来disabled scheduled templateへ更新する。5. script/integration、compose config、可能ならDocker build/smoke、両repo全回帰と監査後にBacklogを完了する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
実装判断: production runtimeはnode非rootとutil-linuxのみを追加し、build stageでnative依存をコンパイルした。syncだけが共有state bind上のFD advisory lockをnonblocking取得し、lockfileは削除しない。SBI v1は固定imports pathと手動CSVだけでnetworkなし。Compose operationsはTunnel token unsetでも展開でき、edge起動はREADMEのsecret非表示preflightで空値を拒否する。

Docker実証: docker compose profile build成功、final image sha256:9a52a258c65fd7c7e9b9f8e30c6e9c7ca4779e39abcf1928af210ad46263c239。USER=node、alh --help、doctor warning exit 0、production depsのみ、Playwright/Chromium不在、runtime data/raw/exports空、image history secret scan成功。実2コンテナ競合は固定JSONでexit 75、競合中doctorは成功かつDB本体mtime/size不変、保持コンテナkill後に残存lockfileでfixture fetch-only成功。SBI必須env不足は処理・lock前に固定JSON exit 64で値を非表示。

回帰: asset-lakehouse npm test 62/62、tsc --noEmit、build、git diff --check、npm audit --omit=dev 0 vulnerabilities。mf-dashboard npm test 44/44、lint 0 errors（既存seed-demo warning 2件）、tsc --noEmit、Next build、git diff --check、npm audit --omit=dev 0 vulnerabilities。Tunnel token unsetのoperations compose configとmount/network/port/profile契約test、TASK-26変更範囲のartifact/secret scanも成功。実CSV・credential・tokenは使用していない。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
SBI手動CSV用alh-core production imageとNAS operations one-shotを完成した。multi-stage非root image、secret/data除外、network none、RW/RO bind境界、sync-only advisory lock、固定fail-fast、初回migration/doctor/manual sync runbookを実装。実image build/help/doctor、2コンテナ競合とcrash recovery、token unset Compose展開、両repo全回帰・build・audit・secret scanで検証した。SBI v1の日次scheduledは有効化していない。
<!-- SECTION:FINAL_SUMMARY:END -->
