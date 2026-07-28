---
id: TASK-18
title: Dashboardを通貨別集計・表示へ移行する
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 03:04'
updated_date: '2026-07-13 03:38'
labels:
  - phase-4
  - frontend
  - correctness
  - currency
dependencies:
  - TASK-17
references:
  - /Users/maylac/workspace/asset-lakehouse/docs/design.md
  - /Users/maylac/workspace/mf-dashboard/src/lib/db.ts
modified_files:
  - ../mf-dashboard/src/app/globals.css
  - ../mf-dashboard/src/lib/db.ts
  - ../mf-dashboard/src/lib/data.ts
  - ../mf-dashboard/src/lib/currency.ts
  - ../mf-dashboard/src/lib/monthly-data.ts
  - ../mf-dashboard/src/lib/insight-metrics.ts
  - ../mf-dashboard/src/app/page.tsx
  - ../mf-dashboard/src/app/bs/page.tsx
  - ../mf-dashboard/src/app/bs/AssetCharts.tsx
  - ../mf-dashboard/src/app/accounts/page.tsx
  - ../mf-dashboard/src/app/cf/page.tsx
  - ../mf-dashboard/src/app/insights/page.tsx
  - ../mf-dashboard/src/components/Charts.tsx
  - ../mf-dashboard/src/lib/data.test.mjs
  - ../mf-dashboard/src/lib/asset-lakehouse-data.test.mjs
  - ../mf-dashboard/src/lib/currency.test.mjs
  - ../mf-dashboard/src/lib/legacy-portfolio-price-date.test.mjs
  - ../mf-dashboard/src/lib/monthly-data.test.mjs
  - ../mf-dashboard/src/lib/insight-metrics.test.mjs
  - ../mf-dashboard/src/lib/insight-metrics.coverage.test.mjs
priority: high
ordinal: 18000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
TASK-17で確定したFX換算なし・全aggregateをcurrency別とするStore契約をmf-dashboardのread-only compatibility views、data API、既存台帳UIへ反映する。JPY-onlyの見た目と数値はほぼ維持し、複数通貨では各currencyを独立表示する。異なる通貨を合算・比率計算せず、為替レート・基準通貨・換算総額は追加しない。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 transactions/assets/accounts/monthly_summaries/portfolios/unvalued positionのcompatibility viewとdata APIがcurrency契約を保持し、legacy demoはJPYとして互換維持される
- [x] #2 残高・資産履歴/内訳・取引カテゴリ/月次・portfolioの全aggregateがcurrency別で、JPY 6200とUSD 100を6300円へ合算しない
- [x] #3 Dashboard・資産・連携サービス・収支・Insightsが既存台帳UI内でcurrency別表示となり、JPY-only表示はほぼ不変、口座/取引行はISO currencyを明示する
- [x] #4 AssetCharts・保有比率・負債比率・緊急予備資金・投資リターン・カテゴリ比率は同一currency内だけで計算される
- [x] #5 position.currencyとprice.currencyが一致するvalued銘柄だけ評価額/損益へ含み、currency_mismatchは通貨不一致・FX未換算、missing_priceは時価未取得として区別表示される
- [x] #6 monthly_summariesのcurrency別契約を使って月次値・差分・貯蓄率を通貨別表示し、FX換算/為替レート/基準通貨機能を追加しない
- [x] #7 mixed JPY/USDとlegacy fixtureが非合算・表示契約を検証し、test/lint/raw TypeScript/production build/Docker build/diff-checkが成功する
- [x] #8 synthetic Storeでdesktop/mobile visual QAを行い、console error 0、実データ/credentials/外部アカウント/commit/pushなしで完了する
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. TASK-17のschema/position status/monthly contractを読み、既存dirty境界を固定する。2. compatibility viewsとtyped data APIにcurrencyを通し、aggregateをcurrency別へ変更する。3. 既存台帳コンポーネント内でcurrency別の数値行・チャート・portfolio状態を表示する。4. mixed JPY/USD・legacy fixtureを追加し、全自動検証を通す。5. synthetic desktop/mobile QAとDocker buildを実施し、証跡をBacklogへ記録してDoneにする。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
TASK-17のtransactions/positions/monthly_summaries currency契約とvalued・missing_price・currency_mismatch状態をそのまま利用し、asset-lakehouse本体は未変更。compatibility view、typed data API、全画面aggregateをcurrency単位へ分離し、legacy demoはJPY aliasで維持した。monthlyのassetモードだけexpenseをABS、savings_rateを百分率化し、legacyモードは既存値を変換しないことをfixtureで検証。AssetChartsは正の資産だけを同一通貨内で構成し、負債はカード/比率で別表示。価格通貨不一致は評価額へ含めず、missing priceと別ラベルで表示。FX、為替レート、基準通貨、換算総額は追加していない。Frontend design方針として既存の台帳カード・行・配色を維持し、通貨差は行/セクション構造で表現した。検証: npm test 34/34、npm run lint 0 error（seed-demo.tsの既存warning 2件のみ）、npx tsc --noEmit、npm run build、git diff --check、Docker build成功。Docker image sha256:27ee7898e5ef25d0be5564fc19c1e796126d96d219c85c9bf73ee58cb1934af8。/tmp/playwright/task18/store のsynthetic JPY/USD Storeのみを使い、Dashboard/BS/Accounts/CF/Insightsをdesktop/mobileで確認。最終console error 0・warning 0。主な証跡: /tmp/playwright/task18/.playwright-cli/page-2026-07-13T03-28-11-977Z.png、page-2026-07-13T03-27-17-503Z.png、page-2026-07-13T03-27-44-080Z.png、page-2026-07-13T03-27-59-100Z.png、page-2026-07-13T03-30-28-767Z.png。実データ、実credentials、外部アカウント、commit/pushは未使用。

最終visual再確認で1200pxの2-column card内donut凡例が横幅不足となり、日本語ラベルが1文字単位で改行し金額と重なる問題を確認。TASK-18を再開し、donut専用chart-layoutの縦積み・中央寄せ・金額nowrapをCSSで修正する。月次barは対象外。

再開修正: src/app/globals.cssのdonut用.chart-layoutを全viewportでcolumn/align-stretchへ変更し、.chart-layout内のplotだけ中央寄せ、legend amountをnowrap、keyをkeep-allとした。chart-layoutを使わない月次barは構造・2系列表示を維持。synthetic Storeで1200x900と390x844のBS/CFを再確認し、凡例ラベル・金額の縦割れ/重なり0、console error 0・warning 0。新証跡: /tmp/playwright/task18/bs-desktop-fixed.png、cf-desktop-fixed.png、bs-mobile-fixed.png、cf-mobile-fixed.png。再検証: npm test 34/34、npm run lint 0 error（既存warning 2件）、rtk proxy npx tsc --noEmit、npm run build、git diff --check、Docker build成功。Docker image sha256:28ff56c04537532bb28c04f50276855ed33d7b103fa20665ccfe963f02361a0b。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
mf-dashboardのStore互換ビュー、データ層、Dashboard/BS/Accounts/CF/InsightsをFX換算なしの通貨別集計・表示へ移行した。JPY-only互換を保ちつつ、mixed JPY/USDを非合算で表示し、portfolioのcurrency_mismatchとmissing_priceを明確に区別した。自動検証34件、lint/TypeScript/build/Docker/diff-check、synthetic Storeによるdesktop/mobile visual QAがすべて成功した。

最終visual再確認で見つかった2-column card内donut凡例の縦割れ・金額重なりを、donut専用の縦積み・中央寄せ・金額nowrapで解消した。1200px/390pxのBS/CFで重なり0、月次bar維持、console error/warning 0を再確認し、全自動検証とDocker再buildも成功した。
<!-- SECTION:FINAL_SUMMARY:END -->
