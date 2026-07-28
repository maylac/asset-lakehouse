# One-shotコンテナはビルド出力・Compose補間・プロセスロックを実体で検証する

- 日付: 2026-07-13
- 領域: asset-lakehouse / NAS operations
- 種別: debugging

## 問題

ローカルでは動くCLIを、機密データを含めないproduction imageとしてNASから一回実行する必要があった。加えて、同じStoreへのtop-level syncとmarket syncの並行writeを拒否しつつ、`doctor`等は競合中も実行可能でなければならなかった。

## 試して駄目だった道

- `src/`だけをDocker build contextへコピーして通常の`tsc`を実行すると、共通ルートが変わり、packageが期待する`dist/src/cli.js`ではなく`dist/cli.js`が生成された。
- TypeScript以外をruntimeへコピーしないと、登録済みfixture connectorのJSON資産が消え、CLI起動は成功してもfetch-only smokeが失敗した。
- cloudflaredのトークンをComposeの必須補間にすると、operationsサービスだけを選んでもCompose全体の展開時に失敗した。
- lockfileの存在やPIDをロック状態とみなす案は、強制停止後のstale判定と削除競合を生むため採用しなかった。
- host側testで`PATH`をstub directoryだけにした案は、entrypoint内部でなく親の`sh`起動自体を失敗させた。親shellはabsolute pathで起動し、子の`node`解決だけをstubする必要があった。
- Docker内のhold stubをshellのPID 1にしただけではSIGTERM後も`docker wait`が完了しなかった。PID 1は通常processとsignal既定動作が異なるため、TERM/INT trapなしのcrash-recovery harnessは誤判定になる。

## 効いたアプローチ

- Dockerビルドだけ`tsc --rootDir .`を指定し、既存のpackage実行パスを固定した。必要な非TS資産は同じcompiled module相対位置へ明示的にコピーした。
- operationsはトークン未設定でもCompose展開可能にし、edge起動直前のrunbook preflightで空値を拒否した。
- exact argv prefixがtop-level `sync`または`market sync`のときだけ、共有bind上の同じlockfileをFDで開き、`flock -n`を保持したままCLIを`exec`する。lockfileは削除しない。
- 実Docker imageへsignal trap付きhold stubを`node`境界だけでbindし、CLI到達時にStore/raw/exports markerを作るようにした。SBI→marketとmarket→SBIの両方向で後発exit 75かつmarkerなしを検査し、SIGTERM/SIGKILL後に残存lockfileのまま逆writerがmarker作成まで進むことを確認した。

## なぜ効いたか

TypeScriptの推論する共通ルートは入力集合で変わるため、Dockerで入力を絞るなら出力ルートも固定する必要がある。Composeの変数補間はプロファイル選択より先に構成全体へ適用される。一方、advisory lockはファイルの存在ではなくカーネルが管理するopen file descriptionに属するため、プロセス終了で自動解放され、stale lockfileの削除は不要になる。

裏づけ: production imageのruntime shell syntax、SBI/market実2コンテナ競合の固定JSON・exit 75、loserの金融path未接触、SIGTERM/SIGKILL後の逆writer成功、read-only commandのlockfile未作成を確認した。

## 一般化できる原則

- 本番ビルドで入力集合を減らす場合、生成物のパスと非コード資産を実イメージ内で検査する。
- Composeプロファイルの独立性は、無関係なsecretをunsetにしたconfig/runで検査する。
- コンテナ間排他はlockfileの存在ではなくOS advisory lockで判定し、競合・強制停止・再取得を別プロセスで実証する。
- PID 1をshell stubにするsignal testは明示trapを持たせ、親process起動と子command解決のPATHを混同しない。
