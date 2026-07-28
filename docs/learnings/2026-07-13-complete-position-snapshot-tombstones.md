# Complete position snapshotは明示markerとinstrument identityで終了を記録する

- 日付: 2026-07-13
- 領域: asset-lakehouse/SBI証券 position ingestion
- 種別: architecture

## 問題

ポートフォリオCSVに現在無い銘柄を単に無視すると、Storeのlatest positionは過去の正数量を返し続け、売却済み資産が現在保有として残る。一方、部分ページ、section欠落、valuation不一致を完全snapshotと誤認してzero行を作ると、実在する保有を誤って消す。さらに同じdisplay symbolを持つ別instrument、同日置換、古いas-ofの後入れを壊さず扱う必要があった。

## 試して駄目だった道

- position行が返っただけでsnapshot完了と推測する案: empty/all-soldを表現できず、partial inputから誤tombstoneを作り得る。
- tombstoneを通常の`upsertPosition`へ渡す案: symbolからinstrument_idを再導出するため、schema上有効な同display symbol・別instrument_idの過去行を終了できない。
- as-of以下だけを見て古いsnapshotも常に受理する案: より新しいcomplete snapshotの後から未知の古い正数量を追加すると、その銘柄には新しいzero行がなくcurrentへ復活する。
- latest positiveだけを探す案: 既にzeroで終了した銘柄へ毎回新しいtombstoneを増やす。latest row全体を順位付けしてから正数量だけを対象にする必要がある。

## 効いたアプローチ

1. SBI parserは全expected section、summary、valuation、pagination、provenanceを検証した後だけ、account/date/sectionsを持つ明示`positionSnapshot`を返す。empty sectionも0 balanceとmarkerを返す。
2. syncはmarker、同日balance、positionのaccount/currency/artifact一致をStore transaction前に検証する。
3. 単一`IMMEDIATE` transaction内でexplicit rowsを書いた後、account/as-of以下をinstrument_idごとに日付降順で順位付けし、latest rowが正数量かつ今回集合にinstrument_idが無いものだけzero化する。
4. 専用tombstone APIはprevious rowとinstruments FKを検証し、symbolからidentityを再導出せずprevious instrument_idを直接正本としてupsertする。
5. accountのlatest balance dateより古いcomplete snapshotは全体を拒否し、将来snapshot後のold positive復活を防ぐ。同日置換は許可する。
6. raw positionsとexportはzero履歴を保持し、current consumerとheld-instrument選択だけがlatest `quantity > 0`を公開する。

## なぜ効いたか

「入力が完全である証明」「履歴上の終了表現」「現在値の公開」を別の境界に分けたため、partial inputは状態を消さず、complete empty snapshotは売却を明示できる。identityをdisplay値ではなく永続instrument_idで扱うことでalias衝突を避け、stale snapshot拒否で時間順を逆転した取込もcurrent stateを壊さない。

裏づけ: SBI/Store/MCP/J-Quants focused 33/33、dashboard 53/53とcurrent zero除外fixture、型検査、build、audit、diff-check。asset-lakehouse全体はTASK-35の91件が通り、並行monthly変更による既存mf-legacy期待値1件だけを別担当へ報告した。

## 一般化できる原則

差分ではなく全件snapshotを取り込む場合、欠落を削除と解釈してよいのはcomplete markerを証明できたときだけである。終了行は表示symbolではなく永続identityで書き、履歴は保持したままcurrent projectionでzeroを除外する。時系列を逆順に受理すると後続snapshotが知らないentityを復活させるため、reconciliationを実装しない限りstale complete snapshotは拒否する。
