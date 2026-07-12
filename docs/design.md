# asset-lakehouse 設計書

自己主権型パーソナルアセットマネジメント基盤 — アーキテクチャとコンポーネント設計

- 作成: 2026-07-12
- ステータス: 承認済み設計 (実装前)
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

### 2.2 Adopt/Build 判断

**既存OSSの丸ごと採用は不成立**。海外勢は日本コネクタが無く、日本勢 (hiroppy/hide10) はMoneyForward依存のままで「第三者預託からの脱却」という動機を満たさない。

**結論: 日本対応Connector層+軽量Store+Agent I/F を自作し、可視化は自前 mf-dashboard の UI を接続する。**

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
│               └─▶ 市況Connector (Yahoo Finance) ──────────────────▶│       │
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

### 4.2 Rawアーカイブ層 (hide10パターン)

Connectorが取得した**原本** (HTML/CSV/JSONレスポンス) を `raw/<institution>/<YYYY-MM-DD>/` にそのまま保存し、パースは必ず保存済みrawに対して行う。

- スクレイパーのパーサが壊れても**データは喪失しない** (rawから再パース)
- 「いつ何を取得したか」の監査証跡
- パーサ開発・テストのフィクスチャがそのまま手に入る
- 保持期間: 既定13ヶ月 (前年同月比較が可能な最短)。それ以前は月初分のみ残して削除

### 4.3 Ingestion層

raw → 正規化レコード → Store の変換パイプライン。

- **正規化**: 機関固有の表記 (Shift_JIS、全角数字、機関独自のカテゴリ名) を共通スキーマへ
- **重複排除**: (口座, 日付, 金額, 内容) の決定的ハッシュを冪等キーに。同一rawの再パースは何度でも安全
- **振替対消し**: hiroppyが「スクレイピングの限界」と証言した部分を、全口座の取引を自分で持っている利点で解決する — 全口座横断で「N日以内・同額・逆符号」のペアを `transfer` 候補としてマークし、収支集計から除外。確定はCLI/MCPからの人間・エージェント承認
- **provenance付与**: 全レコードに `source_connector`, `fetched_at`, `raw_ref` (rawファイルへの相対パス) を持たせる

### 4.4 Store層

SQLite単一ファイルを正本とする (§5.4 スキーマ)。better-sqlite3 + WAL。mf-dashboardのスキーマを継承拡張し、既存UIの読み替えコストを最小化する。

派生エクスポート (すべて読み取り専用の生成物):

- `exports/*.json` / `*.csv` — エージェント・表計算向け
- Beancount形式 — 将来オプション (§2.2)

### 4.5 Interface層

- **CLI `alh`** (§6.1) — 人間とエージェント共用の一次インターフェース
- **MCPサーバー** (§6.2) — Beancount MCP群のガードレールを踏襲
- **ダッシュボード** — mf-dashboard UIをStoreに接続 (Phase 4)。Cloudflare Tunnel+Accessで本人のみ外部閲覧可 (§8)
- **定期ジョブ** — NAS cronで日次sync、launchd/HermesからDiscord通知 (資産急変・sync失敗・要ログイン再認証)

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
  /** 取得して raw を保存する。パースはしない。失敗時 throw (リトライ禁止) */
  fetch(ctx: ConnectorContext): Promise<RawArtifact[]>;
  /** 保存済み raw から正規化レコードを生成する。純関数 (ネットワーク禁止) */
  parse(artifacts: RawArtifact[]): Promise<NormalizedRecord[]>;
}

export type NormalizedRecord =
  | { kind: "balance"; accountId: string; date: string; amount: number; currency: string }
  | { kind: "transaction"; accountId: string; date: string; amount: number;
      content: string; category?: string }
  | { kind: "position"; accountId: string; date: string; symbol: string; name: string;
      quantity: number; acquisitionPrice: number; currentPrice?: number }
  | { kind: "price"; symbol: string; date: string; price: number; currency: string;
      dividendPerShare?: number };
```

`fetch` と `parse` の分離が本設計の要 — rawを介することで再パース・テスト・監査が成立する。

### 5.2 モジュール分割

```
src/
├── connectors/          # 機関プラグイン (1機関1ディレクトリ)
│   ├── types.ts         # §5.1 のコントラクト
│   ├── registry.ts      # 有効コネクタの列挙・設定読込
│   └── <institution>/   # index.ts (Connector実装) + fixtures/ (rawサンプル)
├── ingest/
│   ├── normalize.ts     # 文字コード・表記ゆれ処理
│   ├── dedupe.ts        # 冪等キー生成
│   └── transfers.ts     # 振替対消し (候補検出+確定状態機械)
├── store/
│   ├── db.ts            # スキーマ定義・マイグレーション (mf-dashboard db.ts を継承)
│   ├── repository.ts    # 書込はここだけ。他層はread-only接続
│   └── export.ts        # JSON/CSV派生生成
├── market/              # 市況Connector (direct-api型の一実装だが更新頻度が違うため分離)
├── cli/                 # alh コマンド (commander)
├── mcp/                 # MCPサーバー (@modelcontextprotocol/sdk, stdio)
└── credentials/         # 1Password Service Account ラッパ (op CLI 呼び出し)
```

### 5.3 スキーマDDL (mf-dashboardからの継承拡張)

mf-dashboardの5テーブル (transactions/assets/portfolios/accounts/monthly_summaries) を基礎に、太字を拡張:

```sql
CREATE TABLE institutions (            -- 新設: コネクタと機関のマスタ
  id TEXT PRIMARY KEY,                 -- "sbi-bank"
  name TEXT NOT NULL,
  connector_type TEXT NOT NULL,        -- direct-api | scraper | aggregation-api | manual-import
  enabled INTEGER NOT NULL DEFAULT 1,
  last_synced_at TEXT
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
  amount INTEGER NOT NULL,             -- 最小通貨単位 (円)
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
  amount INTEGER NOT NULL,             -- 支出は負
  category_large TEXT NOT NULL DEFAULT '未分類',
  category_medium TEXT NOT NULL DEFAULT '未分類',
  transfer_state TEXT NOT NULL DEFAULT 'none',  -- none | candidate | confirmed
  transfer_pair_id TEXT,               -- 対になる transactions.id
  memo TEXT DEFAULT '',
  source_connector TEXT NOT NULL, fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL
);

CREATE TABLE positions (               -- portfolios を置換: 日次スナップショット
  account_id TEXT NOT NULL REFERENCES accounts(id),
  date TEXT NOT NULL,
  symbol TEXT NOT NULL,                -- ティッカー/ファンドコード。無ければ名称のslug
  name TEXT NOT NULL,
  quantity REAL NOT NULL,
  acquisition_price INTEGER NOT NULL,  -- 取得単価 (最小通貨単位)
  source_connector TEXT NOT NULL, fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL,
  PRIMARY KEY (account_id, date, symbol)
);

CREATE TABLE prices (                  -- 新設: 市況 (口座取得と分離)
  symbol TEXT NOT NULL,
  date TEXT NOT NULL,
  price INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'JPY',
  dividend_per_share REAL,
  PRIMARY KEY (symbol, date)
);

-- monthly_summaries は mf-dashboard と同形を維持 (集計ジョブが再生成する派生テーブル)
```

評価額・損益は `positions × prices` から都度計算する (スナップショットに焼き込まない)。mf-dashboard UIには互換VIEWを提供して接続する。

### 5.4 データエクスポート仕様

- `alh export --format json|csv [--table ...]` が `exports/` に生成
- 日次sync後に自動再生成。エージェントはSQLite直読み (read-only接続) か exports/ のどちらでもよい
- Beancountエクスポートは将来オプション: transactions→複式記帳、balance_snapshots→`balance` assertion に写像可能な設計であることだけ本版で保証する (冪等キーとaccount階層命名がその布石)

## 6. Agent I/F 仕様

### 6.1 CLI `alh`

```
alh sync [institution...]      # fetch→raw保存→parse→store。--fetch-only / --parse-only
alh balance [--date D]         # 口座別残高一覧
alh networth [--from --to]     # 総資産推移 (資産クラス別)
alh tx [--account] [--month] [--category] [--search]   # 取引検索
alh transfers [--confirm ID|--reject ID]               # 振替候補の確認・確定
alh report [--month YYYY-MM]   # 月次レポート (Markdown出力 → Discord通知にも使う)
alh export [--format json|csv]
alh import <file> --institution X   # manual-import
alh doctor                     # 各コネクタの疎通・最終sync・要再認証の診断
```

すべてのサブコマンドは `--json` で構造化出力 (エージェント向け)。終了コードで成否を返す。

### 6.2 MCPサーバー

Beancount MCP群のガードレールを踏襲した設計:

| ツール | 引数 | 返却 | 備考 |
|---|---|---|---|
| `get_networth` | `date?` | 総資産・クラス別内訳 | |
| `get_balances` | `account_pattern?` | 口座別残高 | |
| `get_transactions` | `account?, since?, category?, limit?` | 取引リスト | 行数上限200+`truncated`メタ |
| `get_positions` | `date?` | 保有銘柄+評価損益 | prices結合済み |
| `get_monthly_summary` | `year_month` | 収支サマリー | |
| `query` | `sql` | 任意SELECT | **read-only接続で実行**。SELECT以外は拒否 |
| `list_transfer_candidates` | — | 振替候補 | 確定はCLIのみ (書込面を増やさない) |
| `trigger_sync` | `institution?` | ジョブID | 唯一の作用ツール。1日1回規律をサーバー側で強制 |

- ガードレール: read-only既定 / SQLiteにはread-only接続 (`trigger_sync` 以外) / 行数上限 / fail-loud (DB破損・sync失敗中は照会拒否ではなく警告メタを付けて返す) / 資金移動系ツールは存在しない
- 配置: NAS上でstdio→ローカルagent用、必要になればStreamable HTTPをTailscale内のみで公開

## 7. 市況データコンポーネント

- Yahoo Finance (Japan) から保有銘柄の時価・年間予想配当を日次取得 (hide10/Ghostfolioパターン)、`prices` へ
- 口座スクレイピングと**別スケジュール・別Connector**にする理由: アクセス頻度規律 (§3.3) は金融機関ログインに課すものであり、公開市況データには不要。銘柄追加時の即時取得も可能になる
- 投信基準価額は各運用会社CSVまたはYahoo Financeのファンドページから。取れない銘柄は口座スクレイピングの評価額をフォールバックに使う

## 8. 配置設計

### 8.1 NAS (正本系)

mf-dashboardのdocker-compose/README.NAS.md の運用パターンを踏襲:

- `alh-core` コンテナ: scheduler+Connector (Playwright入りイメージ)+Ingestion+Store。`data/`・`raw/` はボリュームマウント
- `alh-dashboard` コンテナ: mf-dashboard UI (Storeを互換VIEW経由でread-only参照)
- `cloudflared` コンテナ: §8.2 のトンネル
- バックアップ: SQLiteの日次 `VACUUM INTO` → 暗号化して別ディスク/別拠点へ

### 8.2 外部公開 — Cloudflare Tunnel + Access

**要件: どこからでも閲覧可、ただし本人のみ。**

- NASの `cloudflared` がダッシュボードコンテナ**のみ**をCloudflare Tunnelでoutbound接続 (インバウンドポート開放なし)
- Cloudflare Access (Zero Trust) ポリシー: 本人メール (redacted@example.com) のOTP/IdPログインのみ許可。hiroppy版のCloudflare One運用が実証例
- **トンネルに乗るのはダッシュボード1面のみ**。SQLite正本・MCP・raw/・CLIはLAN/Tailscale内に留める
- 代替案 (棄却): Cloudflare Pagesへ静的エクスポート+Access。ビルド成果物に金融データが載ってCloudflare側ストレージに置かれるため、§3.1 の方針に反する

### 8.3 Mac (フォールバック系)

GUI操作や手動介入が必要な機関のみ、Macのlaunchdでcollectorを実行しNASのStoreへ書き込む。1Password Service Accountトークンは両ホストで同一vaultを参照。

## 9. 移行計画

1. **履歴インポート**: mf-dashboardのSQLite (`data/moneyforward.db`) からtransactions/assets履歴を新スキーマへ変換するインポーターを用意。MF MEのエクスポートCSVも同経路で取込む (manual-import型コネクタ `mf-legacy`)
2. **並行運用**: Phase 2完了〜1ヶ月間、MF MEと本基盤の残高を突合 (`alh doctor --reconcile`)。乖離が3営業日連続ゼロになったら合格
3. **撤退基準**: 並行運用でscraperの安定稼働率が80%を下回る機関は `manual-import` 運用へ切替えて先へ進む (完璧主義でMF解約を遅らせない)
4. **MF解約**: Phase 4完了+並行運用合格後。解約前に全期間CSVエクスポートを取得し `raw/mf-legacy/` へ保全

## 10. 段階導入ロードマップ

| Phase | 内容 | 合否基準 |
|---|---|---|
| **1. コア** | スキーマ+repository、CLI骨格 (`sync/balance/tx/export`)、証券1機関のConnector (fixture付き)、mf-legacyインポーター | `alh sync <機関>` が実機で成功しrawとstoreに反映。fixtureテスト0失敗。旧DBの履歴が `alh networth` に出る |
| **2. 全機関+運用** | 残り機関のConnector、scheduler、振替対消し、市況Connector、Discord通知 | 全機関が7日間無人で日次sync成功 (失敗は通知に出る)。振替が収支から消える |
| **3. Agent I/F** | MCPサーバー、exports自動生成 | Claude Codeから `get_networth`/`query` が通る。read-only強制のテストがある |
| **4. 閲覧+移行完了** | mf-dashboard UI接続、Cloudflare Tunnel+Access、並行運用→MF解約 | スマホ(外部回線)から本人のみダッシュボード閲覧可。他人アカウントで拒否されることを確認。§9の突合合格 |

## 11. 技術スタック

| 領域 | 選定 | 理由 |
|---|---|---|
| 言語/ランタイム | TypeScript / Node.js | mf-dashboard資産と同系、MCP SDK一級対応、単一ランタイム |
| ブラウザ自動化 | Playwright | acctf v0.6+ / hiroppy版と同じ。arm64 Linux (NAS) はChromiumのみサポートである点に注意 |
| DB | better-sqlite3 (WAL) | mf-dashboard踏襲。単一ファイル=バックアップ容易 |
| MCP | @modelcontextprotocol/sdk (stdio) | 標準 |
| CLI | commander | 十分 |
| 認証情報 | 1Password Service Account (`op` CLI) | mf-dashboard/hiroppy版で実証済みパターン |
| 通知 | Discord webhook | PushNotificationモバイル不達のため既定運用に合わせる |

**acctf (Python) を直接依存にしない理由**: 個人メンテのライブラリに全コネクタの生殺与奪を握らせない+2ランタイム運用の複雑さ回避。ログインフロー実装 (セレクタ・画面遷移・CSVダウンロード処理) は参照実装として大いに借りる。**代替案**: Python薄型collector (acctf直利用) をConnector層だけに採用しrawを介してTS側と接合する構成も可能であり、Phase 1で対象証券のスクレイピング難度が高かった場合に再検討する。

## 参照

- 承認済みプラン: `~/.claude/plans/cheerful-whistling-rainbow.md`
- 継承元スキーマ: `~/workspace/mf-dashboard/src/lib/db.ts`
- NAS運用: `~/workspace/mf-dashboard/README.NAS.md`, `docker-compose.yml`
- 1Password認証パターン: `~/workspace/mf-dashboard/.env.example`
