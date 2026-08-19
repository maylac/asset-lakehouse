# BuildKit専用のCOPYオプションを旧Docker Builder対応へ置き換える

- 日付: 2026-08-01
- 領域: asset-lakehouse / Dockerイメージ
- 種別: debugging

## 問題
NASのDocker ComposeはBuildxプラグインを持たず、legacy builderへフォールバックする。Dockerfileの`COPY --chmod=0555`はそこで解釈できず、本番イメージをビルドできなかった。NASへ追加プラグインを導入する案には、ホスト環境を変更するリスクと再現性の低下があった。

## 試して駄目だった道
- 通常の`docker compose build`は、Buildx不在の警告後にlegacy builderが`COPY --chmod`を拒否した。
- `DOCKER_BUILDKIT=1 docker build`も、Buildxコンポーネントがないため開始できなかった。
- NASへBuildxを追加する案は、アプリのデプロイだけでホストのDocker機能を変更するため採用しなかった。

## 効いたアプローチ
`COPY docker/alh-entrypoint.sh /usr/local/bin/alh-entrypoint`でファイルを配置し、既存の`RUN`ステップ内で`chmod 0555 /usr/local/bin/alh-entrypoint`を実行した。Dockerfileテストには通常の`COPY`、明示的な`chmod`、`COPY --chmod`不在の3条件を追加した。

## なぜ効いたか
通常の`COPY`と`RUN chmod`はlegacy builderでも利用でき、最終イメージ上の実行権限という要件は変わらない。NAS上のlegacy builderで両イメージが完走し、コアの全テスト152件成功、型検査成功、実イメージからのCLI起動とdoctor実行で確認した。

## 一般化できる原則
Buildxのない配備先をサポートする場合、DockerfileはBuildKit専用構文を避け、等価な標準命令へ分解できることをテストで固定する。配備先へビルド機能を追加する前に、アプリ側の移植性を保つ最小変更で解決できないか確認する。
