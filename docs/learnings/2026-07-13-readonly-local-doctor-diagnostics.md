# ローカル診断はread-only接続と固定messageで証拠だけを公開する

- 日付: 2026-07-13
- 領域: asset-lakehouse/doctor
- 種別: design-tradeoff

## 問題

Store破損、最後のsync失敗、raw参照切れをCLIで診断する必要があった。一方、診断自体がmigrationやexportを発生させること、raw path・SQLite error・credentialを出力すること、根拠のないstale閾値で正常な機関を異常扱いすることは避けなければならなかった。

## 試して駄目だった道

- 通常のwriter Repositoryを開く案: 起動時migrationとWAL設定が走り、「診断前後でStore不変」を保証できない。
- `path.resolve(root, raw_ref)`だけで検査する案: lexicalな`..` escapeは防げても、root内symlinkから外部へ出る参照を見逃す。
- raw pathやcaught `Error.message`をそのまま返す案: URL、token、個人ディレクトリ名がJSONやログへ漏れる。
- 「最終syncからN時間」を異常条件にする案: 正本に閾値がなく、機関ごとの更新頻度も異なるため恣意的になる。

## 効いたアプローチ

既存DBを`readonly + fileMustExist`で開き、SQLite `quick_check`と`foreign_key_check`、機関timestamp、金融3テーブルの重複排除した`raw_ref`だけを読んだ。機関はattemptとsyncの前後関係だけで分類し、disabled機関の過去失敗はwarning、malformed timestampは比較せず固定errorへ分類して原文を隠した。

raw参照はabsoluteとlexical escapeを先に拒否し、存在する候補は`realpath`後にもroot containmentを検査してsymlink escapeを拒否した。本文は読まずfile metadataだけを見る。公開結果は固定code/messageと件数に限定し、全結果を出力してからerror時だけ非0にした。実データが必要な`--reconcile`は別境界として明示拒否した。

## なぜ効いたか

診断対象と診断処理のwrite境界を分離したため、壊れたStoreを観測する操作が状態を変えない。pathのlexical/canonical両方を検査することでtraversalとsymlinkを同時に塞ぎ、raw例外を捨てることで異常時ほど漏れやすい秘密を公開schemaから排除できる。

裏づけ: doctor targeted 6/6、全59テスト、型検査、build、diff-check、dependency auditが成功。DB hash不変、raw本文read不可、absolute/escape/symlink-outside/missing、FK違反、corrupt DB、secret-bearing path、human/JSON exit codeをfixtureで確認した。

## 一般化できる原則

診断コマンドは対象をwriter経路で開かず、結果を返した後に終了コードを決める。ファイル参照の境界検査は正規化pathだけでなく、存在する対象のcanonical pathでも行う。外部入力由来のerror/pathは公開せず、固定codeと集計件数へ変換する。
