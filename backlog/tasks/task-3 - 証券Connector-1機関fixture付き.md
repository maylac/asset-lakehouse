---
id: TASK-3
title: SBI証券Connector（fixture付き）
status: In Progress
assignee:
  - '@luna'
created_date: '2026-07-12 00:36'
updated_date: '2026-07-13 14:44'
labels: []
dependencies: []
ordinal: 3000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md §5.1コントラクト準拠。初号機関はSBI証券。v1は認証情報やMFAを自動化せず、SBI公式Webから手動取得した約定履歴CSVとポートフォリオCSVをlocal-file connectorでraw原本保存→純粋parse→Storeへ取り込む。実口座へのアクセスは行わず、実機確認はユーザー提供の匿名化CSVで行う。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 fixtures/のrawサンプルに対するparseテストが0失敗
- [ ] #2 実機でalh sync <機関>が成功しraw/とstoreに反映されたことをalh balanceで確認
- [x] #3 ログイン失敗時に自動リトライしないことがコードとテストで示されている
- [x] #4 SBI約定履歴CSVとポートフォリオCSVをfixtureで識別し、取引・残高・positionへ決定的に正規化する
- [x] #5 cp932・UTF-8（BOM有無）と前置きメタ行・quoted CSVを扱い、未対応formatはStore書込前にfail-loudする
- [x] #6 rawに入力bytesが不変保存され、同一ファイル再importで重複しない
- [x] #7 資格情報・MFA・ブラウザ自動ログインをv1のコード/設定へ持ち込まない
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. SBI公式ヘルプに基づき約定履歴・ポートフォリオCSVの入力契約を設計へ追記する。2. cp932/UTF-8 BOM判定、前置き行を許容するheader検出、CSV引用符処理を実装する。3. account/currencyを明示したNormalizedRecordへ変換し、raw原本保存と再import冪等性をfixtureで証明する。4. 未対応商品・列・通貨矛盾はfail-loudし、ログインスクレイピングや資格情報保存は実装しない。5. 匿名化した実CSVでalh import/sync→balance/positions/transactionsを確認してAC #2を閉じる。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
対象はSBI証券で確定。公式ヘルプ確認: 口座管理→取引履歴→約定履歴はCSVダウンロード可（過去2年、10,000件単位）。ポートフォリオ表もCSV出力可。インターネット取引規程上、追加認証が要求され得るためv1は手動CSV importを安全境界とする。既存fixture connector/no-retry/fetch-only/parse-onlyの基盤は維持。実データの列契約は匿名化CSV受領後に最終確認する。

2026-07-13 Terra実装: SBI local-file connectorを公開補助sampleの10/11列portfolio shapeへ整合。SBI_AS_OF_DATEをcontent-addressed manifestへ固定し、manifest自己hash/CSV hash、cp932/UTF-8 BOM、quoted CSV、trailing empty cell、section/総合計、pagination full range、custody、USD cents、同一symbol lotのexact集約、duplicate execution ordinal、per-artifact provenance、strict account identity、0件履歴を検証する。accounts/balances/transactions/positions/pricesは単一SQLite transactionでall-or-nothing。ログイン/MFA/browser/credentialは未実装。synthetic USD・投信単位はprovisional。

検証: SBI targeted 10/10、npm test 42/42、npx tsc --noEmit、npm run build、git diff --check、生成raw/export/db/env/secret artifact auditすべてpass。独立final auditでも未解決P0/P1なし。AC #2は匿名化した実約定履歴CSV/portfolio CSVを受領し、実機alh sync→raw/Store→alh balance確認するまで未完のためStatus In Progressを維持。
<!-- SECTION:NOTES:END -->
