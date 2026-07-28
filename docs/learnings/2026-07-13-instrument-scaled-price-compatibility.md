# 銘柄identityとscaled priceを導入しつつ既存の最小通貨単位APIを維持する

- 日付: 2026-07-13
- 領域: asset-lakehouse Store / MCP / mf-dashboard
- 種別: architecture

## 問題

旧Storeは`positions.symbol = prices.symbol`で結合し、JPY価格は円、USD価格はcentsとして同じINTEGER列へ保存していた。J-Quantsの`1977.5`円を正確に保存し、provider別の同日価格を共存させるにはschema変更が必要だが、MCP/dashboardの既存amount契約、SBI fallback、旧DBの行数・価格意味、read-only consumerを壊せない。さらに同じ表示symbolでも通貨・instrumentが異なり得る。

## 試して駄目だった道

- `symbol`結合を残してsource列だけ足す案: 同display symbolの別instrumentを誤結合し、JPY positionへUSD priceを当て得るため棄却した。
- `currentPrice`を常にmajor unitへ変える案: USD `1234 cents`が`12.34`へ変わり、既存API契約を破壊するため棄却した。
- JPY価格を整数へ丸める案: `1977.5`と数量由来の小数損益を失うため棄却した。
- 本番CLIへfixture path/base URL環境変数を足す案: test hookがSSRF・秘密注入面として残るため、transport注入はmodule testだけに限定した。

## 効いたアプローチ

1. `instruments`を正本join keyにし、`positions.instrument_id`と`prices.instrument_id`をtransactionalにbackfillした。表示用`symbol`は互換列として残した。
2. 価格を`price` mantissa + `price_scale`で保存し、旧JPYはscale 0、旧USD centsはscale 2へ移した。providerごとのPKを`(instrument_id,date,source_connector)`にした。
3. 選択順を`date DESC, source priority DESC, fetched_at DESC, source id`で固定した。新しいSBI価格は古いJ-Quantsより優先し、同日はJ-Quantsを優先する。
4. consumer境界で`mantissa / 10^scale`をmajor単価へ戻し、既存互換値はさらにcurrency minor factor（JPY=1、USD=100）を掛けた。評価額・損益は不要なINTEGER丸めをしない。
5. writerだけがmigrationし、MCP/dashboardはrequired columnを検査して旧schemaをfail-loudする。dashboardはTEMP VIEWだけを作り、main DB hash不変をtestした。

## なぜ効いたか

identity、decimal表現、表示互換単位を別の関心として分離したため、永続層では小数と複数sourceを失わず、外部APIでは既存の最小通貨単位を維持できた。source選択を完全順序にしたことで同一fixtureから常に同じ評価結果になる。migration rollback/no-op、JPY `1977.5`、USD `1234` cents、同symbol別instrument、alias跨口座集約、旧schema hash不変をasset/dashboardの自動testで独立に固定した。

## 一般化できる原則

- 永続表現を高精度化するときは、保存単位と公開API単位を同時に変更せず、境界変換をfixtureで固定する。
- 表示名はjoin keyにしない。canonical identityで結合し、表示aliasは互換メタデータとして扱う。
- read-only consumerは暗黙migrationせず、required schema検査と元ファイル不変testを持つ。
