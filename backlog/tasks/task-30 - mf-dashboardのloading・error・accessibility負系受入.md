---
id: TASK-30
title: mf-dashboardのloading・error・accessibility負系受入
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 12:20'
updated_date: '2026-07-13 12:31'
labels:
  - phase-4
  - frontend
  - qa
  - accessibility
  - read-only
dependencies: []
references:
  - docs/design.md
  - /Users/maylac/workspace/mf-dashboard
modified_files:
  - ../mf-dashboard/src/app/loading.tsx
  - ../mf-dashboard/src/components/RouteLoading.tsx
  - ../mf-dashboard/src/components/StoreReadError.tsx
  - ../mf-dashboard/src/app/error.tsx
  - ../mf-dashboard/src/lib/db.ts
  - ../mf-dashboard/src/app/page.tsx
  - ../mf-dashboard/src/app/accounts/page.tsx
  - ../mf-dashboard/src/app/bs/page.tsx
  - ../mf-dashboard/src/app/cf/page.tsx
  - ../mf-dashboard/src/app/insights/page.tsx
  - ../mf-dashboard/src/app/globals.css
  - ../mf-dashboard/src/lib/ui-acceptance.test.mjs
  - ../mf-dashboard/docs/learnings/2026-07-13-next-store-safe-error-state.md
priority: medium
ordinal: 29000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §1.3/§8/Phase 4の本人向けread-only閲覧を補完し、画面遷移中・Store不整合時・キーボード利用時にも安全で理解可能な状態を保証する。金融データの疑似値、asset-lakehouse runtime変更、pricing変更は行わない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 共通route loading stateが金融値を捏造せず、aria-live/aria-busy semanticsと既存の家計の締め帳UIで表示される
- [x] #2 Next.jsが対応するroute-level loading boundaryから全data routeが共通loading stateを利用する
- [x] #3 production negative fixtureでmissing/incompatible Storeが既存の固定安全error UIと再試行を表示し、path・secret・raw errorを漏らさない
- [x] #4 skip-link、keyboard focus、current navigation、取引filter label、table captionのbaselineを既存toolingの自動testで固定する
- [x] #5 1200px/390pxのloading/error screenshotでglobal overflow 0、console error/warning 0、Store/source hash不変を確認する
- [x] #6 mf-dashboard test/lint/tsc/build/audit/diff-checkが成功し、新規heavy dependency・実データ・credential・commit/push/deployなしで完了する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. 既存layout/error/empty/focus/navigation/form/table契約を固定する。2. 共通loading componentと最小CSS、route loading boundaryを追加する。3. static regression testsでloading/error/keyboard semanticsを固定する。4. production buildをmissing/incompatible Store fixtureで起動し、desktop/mobileのloading/error、overflow、console、hash不変をPlaywright確認する。5. 全検証後にBacklogをfinalizeする。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
共通のRouteLoadingとApp Router loading boundaryを追加し、金融値placeholderを置かずrole=status / aria-live=polite / aria-busy=trueを固定した。

missing/incompatible Storeは、当初route error boundaryで固定安全UIへ送ったがReact/Nextがcaught Server Component errorをbrowser consoleへ1件記録した。期待される運用状態をisStoreReadable()で通常UI stateへ変換し、StoreReadErrorを共有した。予期しない例外向けerror.tsxは残した。

production client navigationのRSC応答のみをPlaywright側で2.5秒遅延し、アプリコード・Store・debug endpointに遅延を加えず、/simulator→/bs と /simulator→/accounts でloading boundaryの到達を確認した。1200/390ともoverflow 0、console E0/W0。

missing/incompatibleのHTTP応答は200と固定安全UIを確認し、DB path・credential・SQLite/schema原文等の一致0、server log出力0、browser console E0/W0。Store SHA-256は valid=8b8b4b0ca240eafe47ff7ab444e99e6705535d9c616f31a10f581a35480cb40b、incompatible=701a6de245fa3eff72207d205fe5f08572db1393a3641043a0f453bafbc50edf のまま、missing pathは未作成。

live keyboardで最初のTabがskip link、Enter後のfocusがmain#main-content、aria-current、6 filter labels、table captionsを確認。screenshots: /tmp/playwright/task30/screens/{loading,error-{missing,incompatible}}-{1200,390}.png。

最終検証: npm test 51/51、npm run lint 0 errors（既存seed-demo warning 2）、npx tsc --noEmit成功、npm run build成功、npm audit --omit=dev --audit-level=high 0 vulnerabilities、git diff --check成功。asset-lakehouse runtime/pricing変更なし。commit/push/deployなし。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
mf-dashboardのloading・Store負系error・keyboard accessibility受入を実装し、production desktop/mobileで確認した。期待されるStore不在/非互換は例外漏洩のない通常UI stateとし、予期しない障害のerror boundaryとは分離した。全自動検証、HTTP/log/DOM/console、overflow、Store不変を確認済み。
<!-- SECTION:FINAL_SUMMARY:END -->
