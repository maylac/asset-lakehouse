# 暗号化backupはno-clobber公開とsignal deliveryを別々に証明する

- 日付: 2026-07-13
- 領域: asset-lakehouse / encrypted backup
- 種別: debugging

## 問題

WALを含むSQLite snapshotをage暗号化し、既存backupを上書きせず原子的に公開する必要があった。同時に、平文snapshotを正常・失敗・SIGTERMでcleanupし、SIGKILL時の永続残留はcontainer tmpfs境界で防ぐ必要があった。

## 試して駄目だった道

- `存在検査 → rename(temp, final)`はTOCTOUがあり、POSIX renameは検査後に作られたfinalを上書きする。
- 暗号化fileのhash/fsync後に`setImmediate`を1回待つだけでは、同期I/O中に届いたSIGTERM callbackがimmediateより後になり、finalを公開してexit 0になる実プロセス競合が再現した。
- lockfileや一時file名の規律だけでは、SIGKILL後の平文残留を保証できない。

## 効いたアプローチ

sourceはmigrationを通さないread-write `fileMustExist`接続で`VACUUM INTO`し、0700専用directory内の0600 snapshotをread-only `quick_check`した。ageは公開recipientだけをargvで受け、stdioを破棄し、最小PATH環境で暗号化tempを生成する。

暗号化tempをfile fsyncした後、同一directoryで`link(temp, final)`する。hard linkはfinalが既にあればEEXISTになるため、競合下でも上書きしない。SIGTERMはage childを止め、公開前に短いtimer turnを設けてsignal callbackを処理してから`interrupted`を再検査する。平文はfinally cleanupし、productionでは専用tmpfsへ置く。

## なぜ効いたか

hard linkの名前追加は同一filesystem内で原子的で、既存名を置換しない。timer turnはpoll/check順だけに依存する`setImmediate`より、同期処理中にpendingとなったsignal eventを公開判定前に処理できる。tmpfsはprocess cleanupが実行不能なSIGKILL/container crashでも平文を永続volumeへ書かない境界になる。

裏づけ: final競合を暗号化完了後に作る実プロセステストで元file不変、age中と公開直前のSIGTERMで固定失敗・final/temp/plaintext不在を確認した。WAL commit行のみを含むsnapshot、source hash/mtime/size不変、実age暗号化・復号・doctor quick checkも確認した。

## 一般化できる原則

- 既存fileを絶対に置換しない要件では、事前存在検査とrenameをno-clobber保証に使わない。
- signal cleanupはhandlerの存在だけでなく、同期I/O後のdelivery pointと公開直前の状態検査を実プロセスで試す。
- SIGKILL時の秘密一時file非残留はfinallyでは保証せず、非永続filesystem境界で保証する。
