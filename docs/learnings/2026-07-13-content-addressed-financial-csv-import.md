# 金融CSV取込は「読める」より先に完全性と非推測を契約化する

- 日付: 2026-07-13
- 領域: asset-lakehouse/SBI証券connector
- 種別: design-tradeoff

## 問題
公式helpだけではCSVのexact header、snapshot日、投信単位、pagination、NISA区分、同一銘柄lotの意味が確定しない。一方、Storeへ部分的・誤分類・丸め済みの資産を入れると、正常に見える誤残高や誤損益になり、後から検出しにくい。公開補助sampleとsynthetic fixtureを使いつつ、実CSV未確認の範囲を推測せず安全に実装する必要があった。

## 試して駄目だった道
- 推測した「メモ」「基準日」列をfixture契約にした案: 公開sampleの10/11列、section合計、末尾総合計と一致せず、実形式を検証できなかった。
- 同一symbol lotの加重取得単価を最小通貨単位へ丸める案: Storeには総取得額列がないため、roundで損益を作り替えてしまう。
- `総件数 == 明細行数`を要求する案: 公開sample自体が25件対16明細で、総件数の意味を根拠なく決めることになった。
- CSV hashだけを検証する案: manifestのaccount/as-of/section契約を同じhash filenameのまま改変でき、content-addressed監査証跡にならなかった。

## 効いたアプローチ
raw bytesをhash名で不変保存し、manifestにもaccount alias、currency、明示as-of、sorted expected sections、両CSV hashだけを固定した。parse時にmanifest自身のfilename hashとCSV hashを再検証し、record provenanceをexact artifact pathで解決した。

公開sampleで観測できる10/11列、trailing empty cell、section/総合計、pagination metadataだけをstrict parserへ入れた。paginationは意味が確定している`page=1`かつ`range=1..total`だけを検証し、totalと明細数は結び付けなかった。generic `NISA預り`など意味が曖昧な値はfail-loudにした。

同一account/symbol lotはquantityを合算し、name/currency/current priceと評価額の一致を要求した。加重取得単価がsafe integerの最小通貨単位で正確に割り切れる場合だけ集約し、非整数ならschema拡張まで拒否する。全検証後のaccounts/balances/transactions/positions/pricesは単一SQLite transactionで書き込んだ。

## なぜ効いたか
入力原本、解釈設定、正規化結果をhashとmanifestで結び、意味が未確定な箇所を拒否側へ倒したため、改変・partial page・区分推測・丸め・途中constraint failureが「正常な資産」として残らない。synthetic/public契約の限界も実CSV ACと分離できる。

裏づけ: SBI targeted 10/10、全体42/42、型検査、build、diff-checkに加え、manifest/CSV改変、partial page、非整数lot平均、generic NISA、途中Store failureのnegative testが通過した。

## 一般化できる原則
外部CSVの仕様が不完全な場合、観測済みshapeと解釈設定をcontent-addressed bundleとして固定し、未観測の意味は推測せず拒否する。

派生値を既存schemaへ格納するため丸めが必要なら、silent roundingではなくexact表現できる入力だけを受理し、残りはschema拡張へ送る。

pagination metadataがある取込は、全range取得を証明できなければ残高を確定しない。
