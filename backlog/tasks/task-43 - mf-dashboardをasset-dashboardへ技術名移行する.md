---
id: TASK-43
title: mf-dashboardをasset-dashboardへ技術名移行する
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 20:37'
updated_date: '2026-07-13 20:45'
labels:
  - phase-4
  - frontend
  - naming
  - safety
dependencies: []
references:
  - docs/design.md
  - /Users/maylac/workspace/asset-dashboard
priority: high
ordinal: 42000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
表示名「家計の締め帳」とDocker service/image alh-dashboard、GitHub remote/repository、legacy/history参照を維持したまま、ローカルdashboardの現行技術名・パス・demo契約をasset-dashboardへ移行する。dirty worktree全体を安全にrenameし、asset-lakehouseの現行運用参照も同期する。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 preflightで移行先不在と旧pathをcwd/runtime利用するprocessなしを確認後、dirty worktree全体が/Users/maylac/workspace/asset-dashboardへ保全され、旧directoryが残らない
- [x] #2 package/package-lock、AGENTS、Serena、demo env・DB・owner/table/temp prefix、tests/docs/scriptsの現行技術名がasset-dashboardで一致する
- [x] #3 asset-lakehouse設計正本と非歴史的な現行docs/path参照がasset-dashboardへ更新され、upstream/ancestry/legacy mf-legacy・moneyforward.db・完了Backlog・past learningはallowlistとして保持される
- [x] #4 Docker service/image alh-dashboardと表示名「家計の締め帳」、GitHub remote/repositoryは変更されない
- [x] #5 active product identifier scanがdocumented legacy/history allowlist以外のmf-dashboard・MF_DASHBOARD・mf_dashboard・moneyforward-demoを0件とする
- [x] #6 dashboard test/lint/tsc/build/audits/compose operationsとasset-lakehouse test/tsc/build/cross-repo integrationが成功し、legacy data/moneyforward.dbのstat/hashが不変でcommit/push/deployなし
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 設計正本と両dirty worktree、process/path/DB基準をpreflightする。2. destination不在を再確認してdashboard directory全体をrenameする。3. active identifierだけをasset-dashboardへ外科的に置換し、legacy/history allowlistを明文化する。4. 両repoのidentifier scanと全検証、path/DB不変確認を行いreview-readyで停止する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
- Preflight: destination不在、旧pathをcwdに持つprocessなし、Next runtimeなしを確認。directory inode `48892292` のdirty worktree全体を `/Users/maylac/workspace/asset-dashboard` へrenameし、旧path absentを確認した。
- Dashboard: package/package-lock、AGENTS、Serena、README、demo env/DB/owner table/sidecar/temp prefix、実装とtestsを `asset-dashboard` 契約へ統一した。表示名「家計の締め帳」、Compose service/image `alh-dashboard`、GitHub remote `https://github.com/maylac/mf-dashboard.git` は維持した。
- Design: `docs/design.md` の現行UI・運用・local path参照を `asset-dashboard` へ更新し、上流リンク、旧repository系譜、継承スキーマ、legacy import (`data/moneyforward.db` / `mf-legacy`)、完了Backlog、past learningsを履歴allowlistとして明文化した。
- Identifier scan: dashboardは `.git` とpast learningsを除いて旧4識別子0件。asset-lakehouseはBacklog/past learningsを除くと `docs/design.md` の明記済み履歴allowlistだけが残る。
- Dashboard validation: `npm test` 60/60、`npm run lint` error 0 (既存unused warning 2)、`npx tsc --noEmit`、`npm run build`、full/production `npm audit --audit-level=high --offline`、compose operations + monthly mutation focused testsが成功した。
- Store validation: `npm test` 153/153、`npm run build`、`npx tsc --noEmit`、full/production `npm audit --audit-level=high --offline` が成功した。
- Legacy DB invariant: inode `74225129`、size `49152`、mtime `1783906773`、SHA-256 `b3aef51edb27b8634757081af8483765dfac9408d3f1941465c3557c6cc1ffe0` でpreflight値と一致。demo DB/owner artifactは生成していない。commit/push/deployなし。
<!-- SECTION:NOTES:END -->

## Comments

<!-- COMMENTS:BEGIN -->
author: @root
created: 2026-07-13 20:45
---
Root independent review accepted. Re-ran dashboard 60/60 tests, lint with 0 errors and 2 pre-existing warnings, tsc, production build, full and production offline audits, and diff-check. Re-ran asset-lakehouse 153/153 tests, tsc, build, audit, and diff-check. Confirmed old path absent, new path usable, canonical package and Serena names, unchanged alh-dashboard service/image, visible product name, GitHub remote, and exact legacy DB inode, size, mtime, and SHA-256 invariants.
---
<!-- COMMENTS:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Renamed the complete dirty dashboard worktree to /Users/maylac/workspace/asset-dashboard and migrated all active technical identifiers, demo contracts, tests, and operational references to asset-dashboard. Preserved the visible product name 家計の締め帳, Docker service/image alh-dashboard, GitHub remote/repository, legacy data/moneyforward.db, upstream ancestry, completed Backlog, and past learnings. Active identifier scans are clean outside the documented history allowlist. Dashboard and Store test, lint/type/build, audit, compose/cross-repo, diff, path, and legacy DB invariant checks passed independently. No commit, push, or deployment was performed.
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 変更ファイルとlegacy/history allowlist、全検証結果をImplementation Notesへ記録する
- [x] #2 旧path absent・新path usable・legacy DB stat/hash不変をroot review前に再確認する
<!-- DOD:END -->
