# SQLiteへ通貨軸を追加してもIDとAUTOINCREMENTを壊さない

- 日付: 2026-07-13
- 領域: asset-lakehouse / Store migration・transaction identity
- 種別: design-tradeoff

## 問題

`monthly_summaries`を`UNIQUE(year_month)`から`UNIQUE(year_month,currency)`へ変更し、既存行をJPYとして保持する必要があった。同時にtransactionへcurrency snapshotを追加するが、過去のJPY importを再実行しても別IDの重複を作れないという互換制約があった。

## 試して駄目だった道

- monthly tableを単純に作り直して既存行だけcopyする案: 削除済みの高いIDがあると`sqlite_sequence`が`MAX(id)`まで巻き戻り、AUTOINCREMENTの再利用禁止契約を失う。
- transactionの決定的hashへcurrencyを追加する案: 同じ既存JPY行が旧hashと新hashの2行になり、冪等importを壊す。
- MCP起動時にmigrationする案: read-only・fileMustExist・query_onlyというMCP境界と矛盾する。

## 効いたアプローチ

monthly rebuildは`BEGIN IMMEDIATE`相当のtransaction内で旧`sqlite_sequence`を取得し、id・集計値・nullable値・created_atを明示copyした。DROP/RENAME後に`max(oldSequence, MAX(id))`をsequenceへ戻し、schema/indexが完成形なら再実行をno-opにした。constraint違反時はtransaction rollbackで旧表を残す。

transaction IDは従来の`account/date/amount/content` hashを維持し、currencyを行のsnapshot列として追加した。同じIDの再取込ではcurrencyだけを更新する。MCPはrequired currency列がなければfail-loudし、writer CLIでmigrationしてから再起動する運用に分離した。

## なぜ効いたか

schemaの互換性、行identity、sequenceは別の状態であり、すべて明示保存しなければSQLiteのtable copyだけでは旧契約を再現できない。fixtureで旧sequence 10・現存最大ID 7から次ID 11、2回目no-op、copy中UNIQUE失敗のrollback、同一transaction IDのcurrency訂正、readonly MCPの旧schema拒否→writer修復を確認した。全32テストも通過した。

## 一般化できる原則

SQLiteのrebuild migrationでは行だけでなくindex契約と`sqlite_sequence`も移行対象として検査する。新しい属性が既存の決定的IDへ影響する場合は、hash変更前に旧データ再取込時のidentity互換テストを置く。read-only consumerにmigration責務を持たせない。
