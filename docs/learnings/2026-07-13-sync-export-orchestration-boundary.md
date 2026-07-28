# 複数connector syncは失敗を隔離して全結果の後にexportする

- 日付: 2026-07-13
- 領域: asset-lakehouse / sync・export
- 種別: architecture

## 問題

Store更新後にJSON/CSV exportsを自動再生成する際、生成処理を各connectorの`syncConnector()`内に置くか、全connectorを束ねるorchestrationに置くかを決める必要があった。さらに、1機関の失敗で後続を止めず、部分成功はexportしながら、CLIは非0で全結果を安全に返す必要があった。

## 試して駄目だった道

- 各`syncConnector()`の成功直後に全exportsを生成する案: connectorごとに14ファイルを繰り返し生成し、先行connector成功後に後続connectorが失敗しても途中状態のexportsを公開してしまう。
- export callbackを`syncConnector()`へ注入する案: 単体処理に複数connector全体の成功状態は見えず、境界の問題を解決しないまま依存だけが増える。
- CLIの`for` loopで例外をそのままthrowする案: fail-firstで後続connectorと部分成功結果を失い、Phase 2の無人運用で障害範囲を広げる。
- raw `Error.message`をfailed resultへ載せる案: URL、token、session値をconnector実装がmessageへ含めた場合に構造化出力から漏洩し得る。

## 効いたアプローチ

個別`syncConnector()`は従来どおり例外を投げる単体契約のまま維持し、その外側の`syncAll()`がconnectorを直列実行して例外を固定文言の`failed` resultへ変換した。全結果が揃った後、`status === "completed" && mode !== "fetch-only"`が1件以上ある場合だけ共有StoreからJSON/CSVを一度生成する。CLIはbatch JSONをstdoutへ出してから、connector失敗またはexport失敗があれば終了コードを1にする。

## なぜ効いたか

exportを公開してよいか判断できる最小の境界は、個別connectorではなく全結果を持つorchestratorだからである。例外をそこで捕捉することで後続実行と入力順を維持でき、raw errorを捨てることでcredential非漏洩を出力schemaで保証できる。全53テストに加え、fail-first/succeed-second、partial success、all failed、fetch-only、all skip、completed+skip、parse-only混在、export失敗、secret-bearing synthetic Errorをfixtureで確認した。

## 一般化できる原則

複数処理の集約成果物は、個別処理内ではなく全体の成功・skip・失敗を観測できるorchestration境界で一度だけ公開する。部分成功を許すbatchは「全結果を返すこと」と「非0終了」を両立させ、外部例外のraw messageを公開schemaへ直接載せないことをfixtureで確認する。
