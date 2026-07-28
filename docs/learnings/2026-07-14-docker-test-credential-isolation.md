# Docker統合テストは利用者のcredential helperから隔離する

- 日付: 2026-07-14
- 領域: asset-lakehouse/container test
- 種別: debugging

## 問題
`npm test`が23件成功後に無出力で停止した。残った子プロセスを追うと、`entrypoint.test.ts`の`docker build`が公開`node` imageのmetadata取得中に`docker-credential-desktop get`を待ち続けていた。アプリのDocker認証を検証するテストではないのに、利用者の`~/.docker`設定とkeychain可用性が全体テストの成否を左右していた。

## 試して駄目だった道
- Node testの120秒timeoutを待つ: テスト内が同期`spawnSync`なのでevent loopが戻らず、timeoutがDocker子プロセスを止められなかった。
- credential helperを終了してbuildを進める: buildが255で失敗し、実装assertionとは無関係な1失敗だけが残った。
- 一度だけ外側から空`DOCKER_CONFIG`を与える: 全153件は通るが、通常の`npm test`や独立検証では同じ停止が再発した。

## 効いたアプローチ
Docker統合テストの一時directory内に空の`docker-config` directoryを作り、テストが起動する全`docker`子プロセスへだけ`DOCKER_CONFIG`を明示した。ユーザーのDocker設定は読まず変更せず、公開base imageは匿名で解決する。

## なぜ効いたか
Docker CLIは`DOCKER_CONFIG`未指定時に利用者設定の`credsStore`を読み、public imageのmetadata取得でもcredential helperを起動し得る。テスト専用の空configへ探索先を固定するとhelper起動経路自体が無くなり、container lockの検証内容は変えずに外部認証状態だけを除去できる。

裏づけ: 修正後、環境変数を付けない通常の`npm test`が153/153 pass、0 fail、0 skippedで完了し、`npx tsc --noEmit`もexit 0となった。

## 一般化できる原則
認証を対象にしないDocker統合テストは、利用者のDocker config/keychainを継承せず、テストごとの空configで実行する。同期子プロセスを使うテストでは、親のtimeoutが子の停止を保証すると思わず、子コマンド自身にも有限timeoutと依存隔離を持たせる。
