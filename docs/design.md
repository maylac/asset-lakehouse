# asset-lakehouse 設計書

自己主権型パーソナルアセットマネジメント基盤 — アーキテクチャとコンポーネント設計

- 作成: 2026-07-12
- ステータス: 実装進行中（主要ローカル機能はfixture/保存済みrawで検証済み、実運用・外部連携は未完）
- 対象読者: 実装を担当するエージェント/人間。本書が正本であり、アーキテクチャ変更はまず本書を更新する

---

## 1. 背景と要件

### 1.1 動機

MoneyForwardの漏洩事件を契機に、「第三者のクラウドに全金融機関の認証情報と資産データを預ける」構造そのものをガバナンスリスクとみなし、脱却する。データの保管場所・アクセス経路・監査可能性をすべて自己管理下に置く。

### 1.2 機能要件 (MoneyForward/MoneyTree 同等)

- **残高集約**: 銀行・証券・カード・その他(ロボアド等)の残高を一元表示
- **取引明細**: 入出金履歴の取得・カテゴリ分類・検索
- **資産推移**: 日次スナップショットによる総資産・クラス別推移
- **ポートフォリオ**: 保有銘柄の数量・取得単価・時価・評価損益
- **月次収支**: 収入・支出・貯蓄率の月次サマリー
- **口座間振替の対消し**: 振替を収支に混入させない

### 1.3 非機能要件

- **自己主権**: データ正本・認証情報が第三者サービスに存在しない
- **エージェント操作性**: CLI・構造化データ・MCPでLLMエージェントが照会/取込/レポート生成できる
- **どこでも閲覧**: ダッシュボードは外出先から本人のみ閲覧可能
- **拡張性**: 金融機関の追加がプラグイン1個の追加で済む
- **監査可能性**: いつ・どこから・何を取得したかが遡れる

### 1.4 スコープ外

- 資金移動・取引執行 (**永続的にスコープ外**。設計上も追加しない)
- 予算管理 (envelope budgeting) — 将来検討
- 多人数対応 — 本人 (+閲覧のみ家族) 以外は想定しない

## 2. ベンチマークと Adopt/Build 判断

### 2.1 調査した先行事例

| 事例 | 概要 | 採り入れる学び |
|---|---|---|
| [hirano00o/acctf](https://github.com/hirano00o/acctf) | 日本の銀行・証券を直接スクレイピングするPython/Playwrightライブラリ (住信SBIネット銀行・みずほ・SBI証券・WealthNavi等)。作者自身がMF脱却プロジェクトで公開 | 機関別クラス階層 (`Base` < `Bank`/`Securities` < 各機関) のConnector設計。ログインフロー実装の参照。口座ロック回避の注意 |
| [hiroppy/mf-dashboard](https://github.com/hiroppy/mf-dashboard) | MF ME自動化の完成形。MCPサーバー内蔵 | 1Password Service AccountからのTOTP取得、一括更新の20分監視+タイムアウトskip、Playwright `Page` を渡すhook拡張点、Cloudflare One による本人限定公開。**MFの「振替」整合性はスクレイピングでは限界**という証言 |
| [hide10/asset-dashboard](https://github.com/hide10/asset-dashboard) | MF資産画面を1日1回取得しSQLiteに蓄積 (Python) | **1日1回のみアクセス**の規律。**raw/ (HTML/CSV原本) を保存してからパース**する2段構え。Yahoo Finance Japanからの配当・時価取得 |
| Beancount MCP群 ([mekanics/mcp-beancount](https://github.com/mekanics/mcp-beancount), [klinikal/beanie-mcp](https://github.com/klinikal/beanie-mcp), QuidClaw) | プレーンテキスト複式簿記のエージェント連携エコシステム | エージェントI/Fの確立形: read-only既定、口座allowlist、行数上限+truncatedメタデータ、fail-loud (壊れた台帳で照会拒否)、書込は dry_run+原子的コミット=監査証跡 |
| Firefly III / Actual Budget / Ghostfolio | 海外セルフホスト御三家 (複式簿記 / 予算 / PF追跡) | いずれも日本の金融機関コネクタが無く丸ごと採用は不成立。Ghostfolioの時価自動更新 (Yahoo Finance) は市況コンポーネントの参考 |
| 自前 [maylac/mf-dashboard](https://github.com/maylac/mf-dashboard) | MF MEソースのNext.jsダッシュボード+NAS Docker運用 | SQLiteスキーマ・UI・docker-compose・1Password認証パターンを直接再利用。ただしデータソースがMFのままなので本基盤で置換する |

> **命名上の履歴allowlist:** `mf-dashboard` は上流参照、旧 `maylac/mf-dashboard` の系譜・スキーマ由来、legacy import元 (`data/moneyforward.db` / `mf-legacy`) に限って残す。現行のローカル技術名は `asset-dashboard`、表示名は「家計の締め帳」とする。完了済みBacklogと過去のlearningsは履歴のため書き換えない。

### 2.2 Adopt/Build 判断

**既存OSSの丸ごと採用は不成立**。海外勢は日本コネクタが無く、日本勢 (hiroppy/hide10) はMoneyForward依存のままで「第三者預託からの脱却」という動機を満たさない。

**結論: 日本対応Connector層+軽量Store+Agent I/F を自作し、可視化は自前 asset-dashboard の UI を接続する。**

- Connectorのログインフロー実装は acctf・hiroppy版を参照実装として流用する (車輪の再発明はログイン導線の攻略のみ、設計は借りる)
- エージェントI/FのガードレールはBeancount MCP群の設計を踏襲する
- Beancount (プレーンテキスト複式簿記) を正本にする案は棄却: MF同等の「スナップショット+時価PF」中心の要件に対し複式簿記の運用コストが過剰。ただしStore層からのBeancountエクスポートを将来オプションとして温存する (§5.4)

## 3. 脅威モデルとガバナンス方針

### 3.1 何から守るか — MoneyForward構造との対比

| 脅威 | MF等アグリゲーター | 本基盤 |
|---|---|---|
| 事業者側の漏洩 (今回の動機) | 全機関の認証情報+全資産データが事業者に集中 | 事業者が存在しない。認証情報は1Password、データはNAS |
| 認証情報の窃取 | 事業者DBが単一障害点 | 1Password Service Account経由でメモリ上のみ。コード・設定・ログに平文で存在しない |
| データの覗き見 (通信経路) | 事業者を信頼 | 正本はNASから出ない。閲覧面のみCloudflare Tunnel経由 (§8) |
| 端末・NASの物理喪失 | — | NASボリューム暗号化+暗号化バックアップ |
| エージェントの暴走・プロンプトインジェクション | — | MCPはread-only既定、資金移動機能はコードベースに存在しない (§7.3) |

### 3.2 残余リスク (明示的に受容するもの)

- **Cloudflareへの信頼**: ダッシュボード閲覧経路のTLS終端とAccess認証をCloudflareに委ねる。ただし通過するのは描画済みダッシュボード1面のみで、正本DB・認証情報・raw原本はトンネルに乗せない
- **スクレイピングの規約グレー**: 各機関の利用規約上、自動アクセスがグレーな機関がある。本人の口座を本人が読む行為に限定し、頻度規律 (§3.3) で機関側負荷を最小化する
- **アグリゲーションAPI利用時の第三者預託の復活**: `aggregation-api` 型コネクタを有効にした機関に限り、その機関の認証情報が第三者に渡る。**既定オフ**とし、有効化はコネクタ単位の明示的opt-in

### 3.3 金融機関アクセス規律

- 機関ごとに **1日1回** を既定とする (hide10パターン)。手動での臨時取得は可
- **ログイン失敗時の自動リトライ禁止** — 口座ロックの最大要因 (acctf作者の警告)
- schedulerはfetch前に `institutions.last_attempted_at` を記録し、同じAsia/Tokyo暦日の再試行をskipする。手動syncはこのgateを迂回できるが試行時刻は記録する。`last_synced_at` は成功したfull syncのみを表す
- 保存済みrawを読む `--parse-only` は金融機関アクセスではないため、日次gateと試行・成功時刻更新の対象外
- 複数機関syncはconnectorごとに失敗を隔離し、1機関の失敗後も後続を直列実行する。失敗機関を同じrun内でretryせず、結果は入力順の `completed` / `skipped` / `failed` として返す
- 取得はrawの保存まで。パース失敗してもrawが残るため再アクセス不要 (§4.2)
- User-Agent偽装や検知回避の実装はしない。止められたら手動取込 (`manual-import`) に退避する

## 4. 全体アーキテクチャ

```
┌────────────────────────────── NAS (Docker) ───────────────────────────────┐
│                                                                            │
│  [scheduler]──┬─▶ Connector層 ──▶ Rawアーカイブ ──▶ Ingestion ──▶ Store    │
│  (cron/1日1回)│   direct-api        raw/YYYY-MM-DD/   正規化      SQLite   │
│               │   scraper(Playwright)                 重複排除     │       │
│               │   aggregation-api(既定オフ)           振替対消し   │       │
│               │   manual-import                       provenance   │       │
│               └─▶ 市況Connector (J-Quants V2) ───────────────────▶│       │
│                                                                    ▼       │
│                       Interface層:  CLI(alh) ── MCP server ── Dashboard    │
│                                        │            │             │       │
└────────────────────────────────────────┼────────────┼─────────────┼───────┘
                                         │            │             │
                            (LAN/Tailscale)  (LAN/Tailscale)  Cloudflare Tunnel
                                 Mac の agent が利用          + Access (本人のみ)
[Mac fallback] GUI/手動介入が要る機関のみ launchd で collector 実行 → NASのStoreへ
```

5層構成。データは左から右へ一方向に流れ、各層の責務は重ならない。

### 4.1 Connector層

機関ごとのプラグイン。共通コントラクト (§5.1) を実装した4種別:

| 種別 | 対象 | 認証 |
|---|---|---|
| `direct-api` | 公式APIを持つ証券 (kabuステーション等)。市況Connectorもこの型 | APIキー (1Password) |
| `scraper` | 銀行・カード・API無し証券。Playwright。acctf/hiroppy版の機関別実装を参照 | ID/PW+TOTP (1Password Service Account) |
| `aggregation-api` | 既定オフ。どうしても直接取れない機関の最終手段 | 第三者トークン (opt-in) |
| `manual-import` | 障害時の逃げ道。人間がDLしたCSV/画面コピーを取込 | 不要 |

#### SBI証券 v1: 手動CSV local-file connector

初号機関は `sbi-securities` とする。v1はログイン・MFA・ブラウザ操作・資格情報保存を実装せず、ユーザーがSBI公式Webから手動取得した2ファイルだけを入力する。

- 約定履歴CSV: `SBI_EXECUTIONS_CSV`。公式の[投資信託 約定履歴ガイド](https://search.sbisec.co.jp/v2/popwin/guide/tool/fund_browser/09_status/trade-history.html)は過去2年、10,000件超をファイル分割してCSV保存できる。外国証券など商品別画面は列・上限が異なるため、v1はfixtureで明示した約定履歴shapeだけを扱う
- ポートフォリオCSV: `SBI_PORTFOLIO_CSV`。公式の[ポートフォリオhelp](https://search.sbisec.co.jp/v2/popwin/help/portfolio_02_01.html)に表のCSV出力が明記されている
- 取込先: 実口座番号ではないローカルbase aliasを `SBI_ACCOUNT_ID`、単一口座通貨を `SBI_ACCOUNT_CURRENCY` (`JPY`/`USD`)、ポートフォリオsnapshot日を `SBI_AS_OF_DATE` (`YYYY-MM-DD`) で明示する。CSVに含めるsectionは `SBI_EXPECTED_SECTIONS` に `|` 区切りのexact labelで列挙し、欠落・追加を拒否する。国内/外国、JPY/USDは同じ取込へ混在させず、別alias・別syncとして取り込む
- fetchは入力bytesのSHA-256を付けた `executions-<sha256>.csv` / `portfolio-<sha256>.csv` へ変更せずcopyし、alias/currency/as-of/expected sectionsと両CSV hashだけを `manifest-<sha256>.json` に固定する（入力元pathは保存しない）。同じbytesは既存artifactを検証して再利用し、同日でも異なるbytesは別artifactとして残す。parse時はCSV content hashとmanifest自身のfilename hashを再検証する。parseは保存済みrawだけを読み、cp932またはUTF-8 (BOM有無)、quoted comma/quote/newline、前置きmeta行からのheader検出を扱う
- 約定履歴は `国内約定日,通貨,銘柄名,取引,預り区分,約定数量,約定単価,受渡金額` またはfixture記載の国内投信shapeをv1契約とし、exact headerだけの0件履歴も有効とする。ポートフォリオは公開補助sampleで観測した `株式（...）` / `投資信託（...）` section、`買付日`を含む10/11列の `銘柄（コード）` / `ファンド名` header、sectionごとの5列合計blockと末尾`総合計`をfixture契約とし、明細合計と照合する。pagination metadataを検出した場合はpage 1が`1..総件数`全rangeを覆う場合だけ受理する（総件数と明細行数の意味は実CSV確認待ち）。曖昧な列、商品、取引区分、通貨混在はsilent skipせずStore書込前にfail-loudする
- 投資信託sectionは現在値・取得単価が1万口あたりであるfixture契約に限定し、normalized quantityをCSV `数量 / 10000` とする。株式・投信とも `normalized quantity × currentPrice` がCSV評価額と一致しなければ拒否する。USD金額・単価は浮動小数ではなくdecimal文字列からcentsへexact変換する
- SBI transactionは既存legacy hashを変更せず、正規化した全入力fieldのcanonical keyと同一key内ordinalを`dedupeKey`として持つ。同一CSVの再取込は同じIDとなり、見た目が同一の複数行もordinalで件数を保持する。各normalized recordは元artifactの正規化済み絶対pathを`sourceArtifact`として返し、syncがschema上provenanceを持つaccount-bound recordのraw_ref/fetchedAtへ完全一致で解決する
- `預り区分`とportfolio sectionの口座区分は共通suffix (`tokutei` / `ippan` / `nisa-growth` / `nisa-tsumitate`) へ正規化し、`<base alias>:<suffix>`をaccount_idとする。意味が曖昧なgeneric `NISA預り` は成長枠へ推測せず拒否する。同一symbolを複数区分で保有してもposition PKを衝突させず、market price joinのためsymbol自体には区分を混ぜない。同一account/symbolの買付日別lotはquantityを合算し、数量加重取得単価がsafe integerの最小通貨単位で正確に割り切れる場合だけ単一positionへ集約する。非整数平均、名称・通貨・current price・評価額の矛盾は拒否する
- 全expected section、section/総合計、valuation、pagination、provenanceの検証完了後だけ、custody accountごとの `positionSnapshot` markerを生成する。0件sectionもheaderと0円summaryを必須とし、同日balance=0とmarkerを生成する。markerと同じaccount/date/artifactのposition・balanceだけをcomplete snapshotとして扱う
- accounts / balances / transactions / positions / prices / complete snapshotの反映は単一`IMMEDIATE` SQLite transactionで行う。snapshot日時点のlatest positionが正数量で、今回の同一account snapshotにinstrument_idが無い場合、前回のsymbol/name/acquisition price/currencyを保ったquantity=0 tombstoneをsnapshot artifactのprovenanceでupsertする。同日再取込は置換冪等、将来snapshotより古いas-ofの後入れは拒否し、途中constraint errorではfinancial rowを部分的に残さない。sync attempt metadataとraw artifactだけは再調査用に残してよい
- quantity=0は売却済みの履歴であり削除しない。raw Storeと決定的JSON/CSV exportはzero行を保持し、dashboard/MCPのcurrent positionとJ-Quantsのheld-instrument選択だけがaccount/instrumentごとのlatest `quantity > 0`を公開する。Repository経由の新規positionは負数・NaN・Infinityを拒否する（既存不正schemaの修復migrationとは分離する）

fixtureは公式helpと公開補助sample ([Chronona/sbipf-reporter](https://github.com/Chronona/sbipf-reporter/blob/main/tests/fixtures/sbi_sample.csv)) から組み立てた匿名の契約サンプルであり、SBIが実際に出力する全商品・全表示形式の列を保証しない。特にUSD shapeと投資信託の数量単位はprovisionalである。実機ACはユーザー提供の匿名化CSVでraw bytes・header・数値単位・section名を照合してから閉じる。

### 4.2 Rawアーカイブ層 (hide10パターン)

Connectorが取得した**原本** (HTML/CSV/JSONレスポンス) を `raw/<institution>/<YYYY-MM-DD>/` にそのまま保存し、パースは必ず保存済みrawに対して行う。

- スクレイパーのパーサが壊れても**データは喪失しない** (rawから再パース)
- 「いつ何を取得したか」の監査証跡
- パーサ開発・テストのフィクスチャがそのまま手に入る
- 保持plan: as-of当月+直前12暦月の13ヶ月はvalidな日付directoryを全件keepする。それ以前はnamespace×年月ごとの最古の既存日付directoryを1件keepする（1日固定ではない）。Store金融4テーブルの重複排除したnon-NULL `raw_ref`が指す日付directoryはbundle全体をkeepし、`mf-reconcile`は全件pinする。削除実行は本版に含めない
- 日付directoryを唯一のplan単位とし、manifest/page/CSVを部分候補にしない。v1 allowlistは現行producerの `fixture-securities` / `sbi-securities` / `jquants-v2` / `mf-legacy` / `mf-reconcile` に固定し、producer追加・layout変更時はplanner・文書・testの明示更新を必須とする

### 4.3 Ingestion層

raw → 正規化レコード → Store の変換パイプライン。

- **正規化**: 機関固有の表記 (Shift_JIS、全角数字、機関独自のカテゴリ名) を共通スキーマへ
- **重複排除**: (口座, 日付, 金額, 内容) の決定的ハッシュを冪等キーに。同一rawの再パースは何度でも安全
- **振替対消し**: hiroppyが「スクレイピングの限界」と証言した部分を、全口座の取引を自分で持っている利点で解決する — 全口座横断で「3暦日以内・同一通貨・同額・逆符号」のペアを決定的に一対一の `transfer` 候補としてマークし、確定後は収支集計から除外。確定・却下はCLIから行い、却下済みペアは再候補化しない
- **通貨整合性**: balance/transaction/positionは口座通貨を必須で返す。同一artifact内で同じaccountの通貨が一致しなければ、金融レコードをStoreへ書く前にfail-loudする
- **provenance付与**: balance/transaction/position/priceに `source_connector`, `fetched_at`, `raw_ref` (rawファイルへの相対パス) を持たせる。移行前priceだけは出所を推測せず `legacy-unattributed` + NULL provenanceとする

### 4.4 Store層

SQLite単一ファイルを正本とする (§5.4 スキーマ)。better-sqlite3 + WAL。mf-dashboardのスキーマを継承拡張し、既存UIの読み替えコストを最小化する。

派生エクスポート (すべて読み取り専用の生成物):

- `exports/*.json` / `*.csv` — エージェント・表計算向け
- Beancount形式 — 将来オプション (§2.2)

### 4.5 Interface層

- **CLI `alh`** (§6.1) — 人間とエージェント共用の一次インターフェース
- **MCPサーバー** (§6.2) — Beancount MCP群のガードレールを踏襲
- **ダッシュボード** — asset-dashboard UIのStore read-only接続は実装済み。Cloudflare Tunnel+Accessのaccount-side設定・外部回線検証は未完 (§8)
- **通知境界** — typed resultから決定的envelopeを生成し、`report` / `sync` / `market sync` / 通常`doctor`の明示的なJSON-only CLI dry-runとmemory dedupeを提供する。Discord webhook・network adapter・定期ジョブ接続は未実装
- **定期ジョブ (未実装)** — 将来、NAS cronで日次syncし、通知adapterへ接続する

`alh sync`は複数connectorの全結果を失敗時も構造化出力し、1件でもconnector失敗またはexport失敗があれば非0で終了する。公開する失敗理由は固定の安全なmessageだけとし、connectorのraw error・stack・credentialをCLI出力へ含めない。

## 5. コンポーネント設計

### 5.1 Connectorインターフェース

```typescript
// src/connectors/types.ts
export interface ConnectorContext {
  credentials: CredentialProvider;   // 1Password Service Account ラッパ
  rawDir: string;                    // raw/<institution>/<date>/ を書く先
  logger: Logger;
  page?: Page;                       // scraper型のみ。Playwright Page
}

export interface RawArtifact {
  path: string;          // rawDir 相対
  kind: "html" | "csv" | "json" | "screenshot";
  fetchedAt: string;     // ISO 8601
}

export interface Connector {
  id: string;                        // "sbi-bank" 等。institutionsテーブルと対応
  type: "direct-api" | "scraper" | "aggregation-api" | "manual-import";
  strictAccountIdentity?: boolean;   // 既存accountの機関・通貨を上書きせず拒否
  /** 取得して raw を保存する。パースはしない。失敗時 throw (リトライ禁止) */
  fetch(ctx: ConnectorContext): Promise<RawArtifact[]>;
  /** 保存済み raw から正規化レコードを生成する。純関数 (ネットワーク禁止) */
  parse(artifacts: RawArtifact[]): Promise<NormalizedRecord[]>;
}

export type NormalizedRecord = (
  | { kind: "balance"; accountId: string; date: string; amount: number; currency: string }
  | { kind: "transaction"; accountId: string; date: string; amount: number;
      content: string; currency: string; category?: string }
  | { kind: "position"; accountId: string; date: string; symbol: string; name: string;
      quantity: number; acquisitionPrice: number; currency: string; currentPrice?: number }
  | { kind: "positionSnapshot"; accountId: string; date: string; currency: string;
      sections: string[] }
  | { kind: "price"; symbol: string; date: string; price: number; currency: string;
      dividendPerShare?: number }
) & { sourceArtifact?: string; dedupeKey?: string };
```

`fetch` と `parse` の分離が本設計の要 — rawを介することで再パース・テスト・監査が成立する。

### 5.2 モジュール分割

```
src/
├── connectors/          # 機関プラグイン (1機関1ディレクトリ)
│   ├── types.ts         # §5.1 のコントラクト
│   ├── registry.ts      # 有効コネクタの列挙・設定読込
│   ├── fixture-securities/  # offline fixture Connector
│   └── sbi-securities/      # SBI手動CSV Connector + fixtures
├── ingest/
│   ├── mf-legacy.ts     # 旧SQLite/CSVのcontent-addressed import
│   ├── sync.ts          # 1 Connectorのfetch/parse/Store反映
│   ├── sync-all.ts      # 複数Connectorの失敗隔離・export調停
│   └── transfers.ts     # 振替対消し (候補検出+確定状態機械)
├── store/
│   ├── db.ts            # スキーマ定義・マイグレーション (mf-dashboard db.ts を継承)
│   ├── repository.ts    # 書込はここだけ。他層はread-only接続
│   ├── instruments.ts   # 銘柄identityと価格scale
│   └── export.ts        # JSON/CSV派生生成
├── market/              # J-Quants V2市況取込とcommand境界
├── mcp/                 # read-only MCPサーバー (@modelcontextprotocol/sdk, stdio)
├── cli.ts               # alh コマンド (commander)
├── report.ts            # 通貨別月次Markdown renderer
├── doctor.ts            # ローカルread-only診断
├── reconcile.ts         # MF参照captureとSBI-JPY pilot突合
├── raw-retention.ts     # 保持planのread-only dry-run（削除/applyなし）
├── notifications.ts     # local-only envelope・dry-run・memory dedupe（外部送信なし）
└── backup.ts            # WAL-consistent age暗号化snapshot
```

### 5.3 スキーマDDL (mf-dashboardからの継承拡張)

mf-dashboardの5テーブル (transactions/assets/portfolios/accounts/monthly_summaries) を基礎に、太字を拡張:

```sql
CREATE TABLE institutions (            -- 新設: コネクタと機関のマスタ
  id TEXT PRIMARY KEY,                 -- "sbi-bank"
  name TEXT NOT NULL,
  connector_type TEXT NOT NULL,        -- direct-api | scraper | aggregation-api | manual-import
  enabled INTEGER NOT NULL DEFAULT 1,
  last_synced_at TEXT,                  -- 成功したfull syncの時刻
  last_attempted_at TEXT                -- 最後の金融機関fetch試行時刻
);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,                 -- "<institution_id>:<口座番号下4桁等>"
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  name TEXT NOT NULL,
  account_type TEXT NOT NULL,          -- bank | securities | card | robo | other
  currency TEXT NOT NULL DEFAULT 'JPY'
);

CREATE TABLE balance_snapshots (       -- assets を置換: 口座単位の日次残高
  account_id TEXT NOT NULL REFERENCES accounts(id),
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,             -- accounts.currency の最小通貨単位
  source_connector TEXT NOT NULL,      -- provenance
  fetched_at TEXT NOT NULL,
  raw_ref TEXT NOT NULL,
  PRIMARY KEY (account_id, date)
);

CREATE TABLE transactions (
  id TEXT PRIMARY KEY,                 -- 冪等キー (§4.3 の決定的ハッシュ)
  account_id TEXT NOT NULL REFERENCES accounts(id),
  date TEXT NOT NULL,
  content TEXT NOT NULL,
  amount INTEGER NOT NULL,             -- accounts.currency の最小通貨単位。支出は負
  currency TEXT NOT NULL DEFAULT 'JPY', -- 取込時のaccounts.currencyを保持
  category_large TEXT NOT NULL DEFAULT '未分類',
  category_medium TEXT NOT NULL DEFAULT '未分類',
  transfer_state TEXT NOT NULL DEFAULT 'none',  -- none | candidate | confirmed | rejected
  transfer_pair_id TEXT,               -- 対になる transactions.id
  memo TEXT DEFAULT '',
  source_connector TEXT NOT NULL, fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL
);

CREATE TABLE positions (               -- portfolios を置換: 日次スナップショット
  account_id TEXT NOT NULL REFERENCES accounts(id),
  date TEXT NOT NULL,
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  symbol TEXT NOT NULL,                -- ティッカー/ファンドコード。無ければ名称のslug
  name TEXT NOT NULL,
  quantity REAL NOT NULL,              -- 0はcomplete snapshotでの非保有tombstone
  acquisition_price INTEGER NOT NULL,  -- 取得単価。accounts.currency の最小通貨単位
  currency TEXT NOT NULL DEFAULT 'JPY', -- 取込時のaccounts.currencyを保持
  source_connector TEXT NOT NULL, fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL,
  PRIMARY KEY (account_id, date, instrument_id)
);

CREATE TABLE instruments (
  id TEXT PRIMARY KEY,
  display_symbol TEXT NOT NULL,
  identification_scheme TEXT NOT NULL, -- jp-sicc | us-ticker | sbi-fund | legacy
  identification_value TEXT NOT NULL,
  asset_type TEXT NOT NULL,            -- equity | fund | unknown
  currency TEXT NOT NULL,
  UNIQUE (identification_scheme, identification_value)
);

CREATE TABLE price_sources (
  id TEXT PRIMARY KEY,                 -- legacy-unattributed | sbi-securities | jquants-v2
  priority INTEGER NOT NULL,
  last_attempted_at TEXT,
  last_synced_at TEXT
);

CREATE TABLE prices (                  -- 新設: 市況 (口座取得と分離)
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  symbol TEXT NOT NULL,
  date TEXT NOT NULL,
  price INTEGER NOT NULL CHECK(price >= 0), -- decimal mantissa
  price_scale INTEGER NOT NULL CHECK(price_scale BETWEEN 0 AND 8),
  currency TEXT NOT NULL DEFAULT 'JPY',
  source_connector TEXT NOT NULL REFERENCES price_sources(id),
  fetched_at TEXT,
  raw_ref TEXT,
  dividend_per_share REAL,
  CHECK(source_connector = 'legacy-unattributed' OR (fetched_at IS NOT NULL AND raw_ref IS NOT NULL)),
  PRIMARY KEY (instrument_id, date, source_connector)
);

CREATE TABLE monthly_summaries (       -- 集計ジョブが再生成する派生テーブル
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year_month TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'JPY',
  total_income INTEGER NOT NULL DEFAULT 0,
  total_expense INTEGER NOT NULL DEFAULT 0,
  savings_rate REAL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE (year_month, currency)
);
```

StoreはFX換算・基準通貨を持たない。残高・純資産・月次収支などのaggregateは必ずcurrency別に返し、異なる通貨を加算しない。価格のmajor単価は `price / 10^price_scale`、評価用の最小通貨単位はJPYなら同値、USDなら100倍とする。評価額・損益は `instrument_id` で `positions × prices` を結合し、日付降順、同日ならsource priority降順、fetched_at降順、source id昇順で1件を選ぶ。`positions.currency = prices.currency` の場合だけ算出し、時価なしは `missing_price`、通貨不一致は `currency_mismatch` として金額をnullにする。asset-dashboard UIにはread-only互換VIEWを提供し、旧schemaはmigrationせずfail-loudする。

`monthly_summaries`はtransactionsから指定月・currency別に再生成する派生データとする。`amount > 0`を収入、`amount < 0`を負数の支出として合計し、収支は`total_income + total_expense`、貯蓄率は収入が正なら`(total_income + total_expense) / total_income`、収入が0以下なら`NULL`とする。`transfer_state = 'confirmed'`だけを収支・カテゴリから除外し、`candidate` / `rejected` / `none`は含める。再生成は対象月をsort・重複排除し、全月・全currencyを単一の`BEGIN IMMEDIATE`内で同期して、消えたcurrencyを削除する。1 operationの全対象月は同じ再生成時刻を使う。同値行のid/created_atは保持し、値が変わった行だけ更新時刻を進め、非対象月は変更しない。支出カテゴリはcurrency・`category_large`別の負数合計とし、currency内では支出額の大きい順（負数の`amount ASC`）、同額はカテゴリ昇順で返す。

connectorのfull/parse-only、mf-legacyのSQLite/CSV import、振替confirm/rejectは、transaction変更と全affected monthの再生成を同じStore transactionでcommit/rollbackする。振替ペアが月をまたぐ場合は両月を対象とし、rejectも保守的に両月を再生成する。connector単位の失敗は他connectorから隔離し、成功connectorのStoreは常に内部整合した状態にする。balance/positionだけでaffected monthが空でも金融mutationとsync successは正常commitする。

既存の `UNIQUE(year_month)` だけを持つmonthly_summariesは、初回migrationで全既存行をJPYとして扱い、id・集計値・created_atを保持したまま `UNIQUE(year_month, currency)` へtransactionalにrebuildする。同じmigrationの再実行はno-opでなければならない。

### 5.4 データエクスポート仕様

- `alh export --format json|csv [--table ...]` が `exports/` に生成
- 設計9テーブル（institutions/accounts/instruments/price_sources/balance_snapshots/transactions/positions/prices/monthly_summaries）の全行を決定的順序で出力し、`ALH_EXPORT_DIR` で出力先を変更可能。各ファイルは同一ディレクトリ内の一時ファイルからatomic renameする
- 複数connectorをすべて処理した後、Store更新に成功したfull/parse-onlyが1件以上あれば、他機関のfailed/skipped混在時もJSON/CSVを一度だけ自動再生成する。fetch-onlyだけ・全skip・全failedでは生成しない。エージェントはSQLite直読み (read-only接続) か exports/ のどちらでもよい
- mf-legacy import、振替confirm/reject、候補を新規検出した`transfers` listingもStore commit後に9テーブルのJSON/CSVを再生成する。変更のないlistingは生成しない。export失敗は固定`export generation failed`と非0終了で通知するが、commit済みStoreはrollbackしない。現行保証は各ファイルのatomic renameまでであり、18ファイル全体のgeneration directory/pointer切替によるbatch atomicityは本スライスの対象外
- Beancountエクスポートは将来オプション: transactions→複式記帳、balance_snapshots→`balance` assertion に写像可能な設計であることだけ本版で保証する (冪等キーとaccount階層命名がその布石)

## 6. Agent I/F 仕様

### 6.1 CLI `alh`

```
alh sync [institution...]      # fetch→raw保存→parse→store。--fetch-only / --parse-only / --scheduled / --notify-dry-run --json
alh market sync --source jquants --date D  # 国内株日次時価。--fetch-only / --parse-only / --scheduled / --notify-dry-run --json
alh balance [--date D]         # 口座別残高一覧
alh networth [--from --to]     # 総資産推移 (date・currency別。FX換算なし)
alh tx [--account] [--month] [--category] [--search]   # 取引検索
alh transfers [--confirm ID|--reject ID]               # 振替候補の確認・確定
alh report [--month YYYY-MM]   # 月次レポート (Markdown出力。--notify-dry-run --jsonで通知envelopeも返す)
alh export --format json|csv [--table TABLE]
alh import <file> --institution mf-legacy   # 旧SQLite/CSV manual-import
alh doctor                     # Store・最終sync・raw参照のローカルread-only診断。--notify-dry-run --json対応
alh reconcile capture-mf --input FILE  # MFを取込まずWAL-consistent参照snapshot化
alh doctor --reconcile --contract FILE --contract-sha256 HEX  # SBI-JPY pilot突合
alh raw retention --as-of YYYY-MM-DD  # raw保持候補のread-only dry-run（applyなし）
alh backup --output FILE.age [--recipient age1...]  # 一貫snapshotをage公開鍵で暗号化
```

すべてのサブコマンドは `--json` で構造化出力 (エージェント向け)。終了コードで成否を返す。

`alh report`は指定月の派生集計を再生成してから表示し、`--month`省略時はAsia/Tokyoの当月を使う。既定出力は通貨別summaryと支出カテゴリを含むMarkdown、`--json`は同じ内容を構造化して返す。空月は取引なし、収入0以下は貯蓄率算出不可として明示する。成功後は`monthly_summaries`のJSON/CSV exportsをStoreと同期し、export失敗時は成功を報告しない。`--notify-dry-run`は`--json`必須で、既存rendererを再利用したlocal-only monthly envelopeと`accepted`を同じJSONへ付加する。

`sync` / `market sync` / 通常`doctor`も`--notify-dry-run --json`を明示した場合だけ通知結果を付加する。失敗sync・失敗market・issueありdoctorは既存typed resultから秘密情報を含まない決定的envelopeを生成し、成功sync・成功market・healthy doctorは`notification: null`としてイベントを捏造しない。flagなしのstdout・stderr・exit code・副作用は変更せず、failure exit codeも維持する。logical keyはreport month、market要求日+source、doctorのAsia/Tokyo日、syncのAsia/Tokyo日+mode+sort済みconnector scope digestへ固定する。これは同一process内のdry-run deliveryだけで、Discord webhook、network、credential、永続dedupe、scheduler、外部送信を持たない。reconciliation doctorは対象外とする。

`alh doctor`はネットワーク・credential・connectorを使わず、既存Storeをread-onlyで開いてSQLite quick check・foreign key、機関ごとのattempt/sync状態、金融4テーブル（balance_snapshots / transactions / positions / prices）の重複排除した`raw_ref`存在性を診断する。legacy priceのNULL `raw_ref`は対象外とする。時刻に恣意的なstale閾値は設けない。raw本文とpathは出力せず、固定messageと件数だけを返す。errorがあれば結果を出力した上で非0、warningだけなら0とし、exportsやStoreを変更しない。

`alh balance` / `networth` / `tx` と明示的な `alh export` は既存Storeを `readonly + fileMustExist` で開き、親directory作成とschema migrationを行わない。missing/typo pathや旧schemaはfail-loudとし、Store本体を変更しない。`export`だけは検証済みStoreを読んだ後に指定export directoryへ決定的出力を公開する。upgrade後の初回migrationは `report`、`sync`、`import` 等の意図したwriter commandで明示的に行う。

`alh raw retention --as-of YYYY-MM-DD`は削除機能を持たないread-only plannerとする。既存Storeを1つの`readonly + fileMustExist`接続でmigrationなしに開き、balance_snapshots / transactions / positions / non-NULL pricesの`raw_ref`をUNIONで重複排除して読む。raw root、namespace、日付directory、fileをlexical pathと`realpath`の両方でroot内に固定し、各ancestorを`lstat`してdirectory/regular-file以外とsymlinkを拒否する。fileはopen前後のdev/ino/mode/size/mtimeを固定しながら内容SHA-256を計算し、date-directoryもscan前後のidentity/mtime不変を要求する。

policyはas-of当月と直前12暦月を全keep、古いnamespace×年月は最古の既存日付directoryを代表keep、4テーブルのどれかが内部fileを参照する日付directoryはbundle全体をkeep、`mf-reconcile`は全件pinとする。keep reasonは重複可能で、public reason集計は `recent` / `monthlyRepresentative` / `referenced` / `pinned` の日数・file数だけを返す。future/invalid日付、未知namespace/layout、symlink、非regular entry、lexical/canonical escape、absolute/escape/missing/unresolved referenceが1件でもあればplan全体を固定failure・非0とし、候補を公開しない。

成功schema v1は固定status/code、`asOf`、day/fileのtotal/kept/candidates、reason集計、plan SHA-256だけを公開する。digestは `{schemaVersion:1, asOf, recentMonths:13, knownNamespaces:[sorted]}` headerと、sort済み内部相対date identity、directory identity metadata、file content fingerprint、全decisionを結ぶ。path、namespace、filename、raw_ref、本文、amount、account、caught error、secretはhuman/JSONとも公開しない。plannerはmkdir/write/unlink/rm/rename、network、credential、connector、export、writer lockを実行せず、`--apply` optionも定義しない。

`alh reconcile capture-mf`は入力MF SQLiteをread-onlyで開き、`VACUUM INTO`によってcommit済みWALを含むstandalone snapshotへ固定する。`quick_check`、assets必須schema、全rowの日付・NFC/trim identity・safe integer・重複を検査し、mode 0600の`raw/mf-reconcile/<Tokyo-date>/<sha256>.db`へhard-link no-clobberで公開する。新規linkはprivate tempとのinode同一性、既存fileは前後のdev/ino/size/mode/hashを固定し、file/directory fsync後に再検証する。Store/import/export/network/credentialには触れず、source main/WALを変更せず、出力はcapture日、digest、件数、日付境界、固定statusだけとする。

`alh doctor --reconcile`は外部`--contract-sha256`でpinしたregular・非symlinkのstrict JSON contract v1だけを受理する。scopeは`pilot`、institutionは`sbi-securities`、group currencyは`JPY`固定で、global判定は未対応とする。windowは少なくとも1 calendar month、`to`はTokyo yesterday以前、holidayはwindow内weekdayのsort済みunique list、reference capture日は`to`より後とする。referenceはraw-root相対のcontent-addressed pathに限定し、lexical/real containment、regular/non-symlink、filename=contract digest=bytes、`-wal/-shm`不在を確認してから、検証したbytesをread-only in-memory SQLiteとして開く。query後もpathnameのdev/ino/size/hashとsidecar不在を再検証する。

contractの各groupはnonemptyなtarget account集合とMF asset identity集合を持ち、集合はgroup間でdisjointとする。同institutionの全JPY target accountはgroup unionと完全一致し、target除外は認めない。window内に観測した全MF identityは、group unionまたはtop-level `excludedReferenceAssets` のどちらか一方と完全一致させる。除外はMF全体snapshotからSBI-JPY pilotを切り出すための明示集合で、NFC/trim後のidentityをpinし、出力には件数だけを返す。

targetは1つの`readonly + fileMustExist`接続と1つのdeferred read transactionで通常doctorとexact-date SQLを実行する。doctorのDB/FK/raw errorはpassを遮断する。carry-forward/networth、日付intersection、最新共通日へのwindow縮小は使わない。各expected business date・各groupで全target memberと全reference memberがそれぞれexactly one row揃った場合だけsumを比較し、partial aggregateとgroup間相殺を禁止する。missing/partial/invalid/mismatchはstreakをresetする。全期間coverageが完全で末尾3営業日が全group zeroなら、過去mismatch件数を保持したまま`pilot_scope_pass`とする。それ以外は結果を出力して非0とし、`phase4Eligible`はpass時も常にfalseとする。出力は外部contract digest、reference digest、安全なscope/group alias、日付、件数、固定codeだけで、path、account/asset名、amount/diff、raw error、credentialを含めない。

`alh backup`は既存Storeをmigrationなしの`fileMustExist`接続で開き、`VACUUM INTO`でWALのcommit済み状態を専用平文snapshotへ固定する。snapshotをread-only `quick_check`した後、公開recipientだけを引数配列で`age`へ渡し、指定先と同じdirectoryの暗号化tempをfile fsyncしてからhard linkで原子的かつno-clobber公開する。成功結果は暗号化fileのpath・bytes・SHA-256・quick checkだけを返し、recipient、age出力、raw errorは返さない。private identity・passphraseはbackup処理へ渡さない。

### 6.2 MCPサーバー

Beancount MCP群のガードレールを踏襲した設計:

| ツール | 引数 | 返却 | 備考 |
|---|---|---|---|
| `get_networth` | `date?` | 総資産・クラス別内訳 | |
| `get_balances` | `account_pattern?` | 口座別残高 | |
| `get_transactions` | `account?, since?, category?, limit?` | 取引リスト+口座currency | 行数上限200+`truncated`メタ |
| `get_positions` | `date?` | 保有銘柄+取得/時価currency+評価status | 通貨一致時のみ評価損益を算出 |
| `get_monthly_summary` | `year_month, currency?` | currency別`summaries`配列 | 未指定でも合算しない |
| `query` | `sql` | 任意SELECT | **read-only接続で実行**。SELECT以外は拒否 |
| `list_transfer_candidates` | — | 振替候補 | 確定はCLIのみ (書込面を増やさない) |

- 全7 read-only toolは既存の返却fieldを維持し、共通の`metadata.storeHealth = { status, syncWarnings }`を必ず付ける。healthy時も空配列を含む同一shapeとする。`last_attempted_at`が存在し、成功なしまたは`last_synced_at`より新しい機関をID順に、固定`institution_sync_incomplete` codeと`never_succeeded | latest_attempt_failed` stateで表す。attempt/success timestampのどちらかが不正なら固定`institution_sync_timestamp_invalid` codeと`invalid_timestamp` stateにする。timestamp値、raw path、caught error、credentialは含めず、warning中も照会結果を返す
- ガードレール: read-only既定 / SQLiteにはread-only接続 / 行数上限 / sync失敗中は照会を拒否せず上記warningメタを付ける / DB破損・旧schemaは起動時fail-loud / 資金移動系ツールは存在しない
- MCPのread-only接続はschema migrationを行わない。upgrade後は先に同じStoreをwriter CLIで一度開き、migration成功後にMCPを再起動する。旧schemaのままならrequired column欠損としてfail-loudする
- Phase 3の初回MCP serverはread-only 7 toolsのみを公開する。作用ツール `trigger_sync` は別タスクとし、同じserverへ暗黙追加しない
- 配置: NAS上でstdio→ローカルagent用、必要になればStreamable HTTPをTailscale内のみで公開

## 7. 市況データコンポーネント

- 国内上場株の日次終値は公式J-Quants API V2の`equities/bars/daily`相当を採用する。リクエストはdate-onlyで全市場をpaginationし、保有codeをproviderへ送らない。rawはpage bytesとmanifestをSHA-256 content addressで保存し、parseは`C`（未調整終値）だけをdecimal exactで取り込む。`AdjC`、配当、米国株、非上場投信は本版の対象外
- JPX証券コードは普通株4桁（数字4桁または英字導入形の数字3桁+末尾英字）に予備code `0`を足した5桁をidentityとする。genericな`CASH`等をJPX codeへ推測しない。J-Quants responseは現時点の正の数量を持つ`jp-sicc` instrumentだけStoreへ書き、`C=null`とresponse未収録を区別して返す。対象外のUS/fund/other件数もcoverage gapとしてJSONへ出す
- 価格source priorityは `legacy-unattributed=0 < sbi-securities=10 < jquants-v2=20`。同日ならJ-Quants、日付が新しければSBI current priceを優先し、J-Quants未取得・対象外では既存SBI priceを保持する
- J-Quants Freeプランは12週間遅延であり、現在値用途はLight以上の契約が必要。契約・支払い・API key注入・live HTTP transportは外部blockedで、この実装には含めない。本番CLIのfull/fetchはtransport未設定の固定安全failureとし、fixture/mock注入のmodule testと保存済みrawの`--parse-only`だけで検証する。base URLやfixture pathの環境変数overrideは設けない
- Yahoo Finance scraperは規約上の機械アクセス禁止と運用不安定性から採用しない。米国株・非上場投信はSBI手動CSV current priceをfallbackとし、自動市況取得は別タスクで公式経路を再評価する

## 8. 配置設計

### 8.1 NAS (正本系)

asset-dashboardのdocker-compose/README.NAS.md の運用パターンを踏襲:

- 現在の `alh-core` production imageはPlaywright/Chromiumを含まない。SBI v1は公式CSVを人間が更新した時だけ、networkなしのoperations profileからone-shot実行し、Store・raw・exportsをwriter mountする
- 同一NASでStore/raw/exportsを変更し得る `sync` / `market sync` / `reconcile capture-mf` / `transfers`（listingの候補検出を含む）/ `report` / `export` / `import` は、host共有state directory上の同じlockfile・同じOS advisory lock namespaceで直列化する。後発はCLIや金融pathへ触れる前にactual command名入りの固定安全出力・exit 75で拒否する。SBI必須設定・入力file検査はlockより先にfail-fastする。lockはprocess FDに結び付き、SIGTERM/crash時も自動解放されるためstale lockfile削除運用を持たない。doctor（reconcile含む）/ backup / raw retention / balance / networth / tx / help / MCPはread-onlyまたは独立snapshot/output境界のためlockしない
- schedulerはunattended connectorを追加した後に同じentrypointから`--scheduled`を付けて有効化する。手動CSVが更新されていないSBI v1を日次sync成功として扱わない
- `alh-dashboard` コンテナ: asset-dashboard UI (Storeを互換VIEW経由でread-only参照)
- `cloudflared` コンテナ: §8.2 のトンネル
- バックアップ: `alh backup`の`VACUUM INTO` snapshotをage recipient公開鍵で暗号化し、正本とは別のbackup mountへ保存する。平文はmode 0700の専用directory・0600 fileに限定し、正常・例外・SIGTERMで削除する。削除は物理消去を意味しないため、productionでは平文tempを専用tmpfsに置き、SIGKILL/container crashでも永続volumeへ残さない。暗号化finalは同一directoryのtempからatomic hard-link publishし、既存finalを上書きしない
- backupの日次schedulerはまだ有効化しない。one-shot運用とrestore rehearsalが合格した後に、別タスクで無効templateを有効化する

### 8.2 外部公開 — Cloudflare Tunnel + Access

**要件: どこからでも閲覧可、ただし本人のみ。**

- NASの `cloudflared` がダッシュボードコンテナ**のみ**をCloudflare Tunnelでoutbound接続 (インバウンドポート開放なし)
- Cloudflare Access (Zero Trust) ポリシー: 本人メール (redacted@example.com) のOTP/IdPログインのみ許可。hiroppy版のCloudflare One運用が実証例
- **トンネルに乗るのはダッシュボード1面のみ**。SQLite正本・MCP・raw/・CLIはLAN/Tailscale内に留める
- 代替案 (棄却): Cloudflare Pagesへ静的エクスポート+Access。ビルド成果物に金融データが載ってCloudflare側ストレージに置かれるため、§3.1 の方針に反する

### 8.3 Mac (フォールバック系)

GUI操作や手動介入が必要な機関のみ、Macのlaunchdでcollectorを実行しNASのStoreへ書き込む。1Password Service Accountトークンは両ホストで同一vaultを参照。

## 9. 移行計画

1. **履歴インポート**: mf-dashboardのSQLite (`data/moneyforward.db`) からtransactions/assets履歴だけを新スキーマへ変換する。legacy側のportfolios/accounts/monthly_summariesは取込対象外とする。MF MEのエクスポートCSVも同経路で取込む (manual-import型コネクタ `mf-legacy`)
   - SQLiteはmain fileだけをcopyせず、read-only接続からWAL上のcommit済みrowを含む一貫したnormalized snapshotを生成する。CSVは入力bytesをそのまま保存する。どちらも`raw/mf-legacy/<Tokyo-date>/<sha256>.<ext>`へno-clobberで保全し、publish元のprivate tempをparse対象として保持する。final rawはparse前とStore transaction内で同一bytes（新規hard-link時は同一inode）を再検証し、Storeにはraw root相対の`raw_ref`を記録する
   - CSVはRFC 4180のquoted comma/newline/escaped quoteとUTF-8 BOM/cp932を受理する。transactionはsource id、なければ全正規化fieldのcanonical key内ordinalで同一入力を冪等化し、正当な重複rowを保持する。同じ新IDが既存ならaccount/sourceを含む全正規化semantic fieldの完全一致時だけ既存行として扱い、不一致はsource lineageを推測せず拒否する
   - asset account identityは元のasset typeとnameの組で固定し、表示用account typeは既知の`預金`を`bank`、`投資`を`securities`、未知値を`other`へ写像する。同一account/dateのasset snapshot重複は上書きせず拒否する
   - institution/account/transaction/balanceの全書込みとtarget側identity検出は1つのIMMEDIATE transactionで行う。旧インポーターが作った`mf-legacy:asset:<type>` account、またはdedupeKey導入前のtransaction IDが残るStoreは、新identityと混在して二重計上しないよう自動取込を拒否し、別途明示的なrepairを要求する
2. **並行運用**: Phase 2完了〜1ヶ月間、上記strict contractでSBI-JPY pilotを突合する。全expected営業日のcoverageが揃い、末尾3営業日連続で全group差分ゼロなら`pilot_scope_pass`とする。ただしこれはscope限定観測であり`phase4Eligible=false`のまま。匿名化した実MF/SBI exportで、MF assetとSBI complete portfolio評価額のcustody scope・評価時刻・現金/未約定/外貨のsemantic equivalenceを別途確認するまでglobal合格へ昇格しない
3. **撤退基準**: 並行運用でscraperの安定稼働率が80%を下回る機関は `manual-import` 運用へ切替えて先へ進む (完璧主義でMF解約を遅らせない)
4. **MF解約**: Phase 4完了+並行運用合格後。解約前に全期間CSVエクスポートを取得し `raw/mf-legacy/` へ保全

## 10. 段階導入ロードマップ

| Phase | 内容 | 合否基準 |
|---|---|---|
| **1. コア** | スキーマ+repository、CLI骨格 (`sync/balance/tx/export`)、証券1機関のConnector (fixture付き)、mf-legacyインポーター | `alh sync <機関>` が実機で成功しrawとstoreに反映。fixtureテスト0失敗。旧DBの履歴が `alh networth` に出る |
| **2. 全機関+運用** | 残り機関のConnector、scheduler、振替対消し、市況Connector、Discord通知 | 全機関が7日間無人で日次sync成功 (失敗は通知に出る)。振替が収支から消える |
| **3. Agent I/F** | MCPサーバー、exports自動生成 | Claude Codeから `get_networth`/`query` が通る。read-only強制のテストがある |
| **4. 閲覧+移行完了** | asset-dashboard UI接続、Cloudflare Tunnel+Access、並行運用→MF解約 | スマホ(外部回線)から本人のみダッシュボード閲覧可。他人アカウントで拒否されることを確認。SBI-JPY pilot passだけでなく、実データsemantic-equivalenceを含む§9のglobal突合合格 |

## 11. 技術スタック

| 領域 | 選定 | 理由 |
|---|---|---|
| 言語/ランタイム | TypeScript / Node.js | mf-dashboard資産と同系、MCP SDK一級対応、単一ランタイム |
| ブラウザ自動化 | Playwright (必要なconnector追加後) | 現在のSBI manual-import imageには含めない。導入時はarm64 Linux (NAS) でChromiumのみサポートである点に注意 |
| DB | better-sqlite3 (WAL) | mf-dashboard踏襲。単一ファイル=バックアップ容易 |
| MCP | @modelcontextprotocol/sdk (stdio) | 標準 |
| CLI | commander | 十分 |
| 認証情報 (将来) | 1Password Service Account (`op` CLI) | unattended connector未実装。導入時に既存パターンを適用する |
| 通知 | local envelope + JSON-only CLI dry-run / memory dedupe | Discord webhook adapter・network送信・scheduler接続は未実装 |

**acctf (Python) を直接依存にしない理由**: 個人メンテのライブラリに全コネクタの生殺与奪を握らせない+2ランタイム運用の複雑さ回避。ログインフロー実装 (セレクタ・画面遷移・CSVダウンロード処理) は参照実装として大いに借りる。**代替案**: Python薄型collector (acctf直利用) をConnector層だけに採用しrawを介してTS側と接合する構成も可能であり、Phase 1で対象証券のスクレイピング難度が高かった場合に再検討する。

## 参照

- 承認済みプラン: `~/.claude/plans/cheerful-whistling-rainbow.md`
- 継承元スキーマ: `~/workspace/asset-dashboard/src/lib/db.ts`
- NAS運用: `~/workspace/asset-dashboard/README.NAS.md`, `docker-compose.yml`
- 1Password認証パターン: `~/workspace/asset-dashboard/.env.example`
