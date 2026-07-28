# asset-lakehouse

Self-sovereign financial Store, CLI, exports, and read-only MCP server.

## Store migration before MCP

The MCP server opens an existing Store with SQLite `readonly`, `fileMustExist`, and `query_only`. It never changes schema. After upgrading an older Store, open it once through the writable CLI before restarting MCP:

```sh
ALH_DB=/path/to/asset-lakehouse.db npm run cli -- report --json
ASSET_LAKEHOUSE_DB_PATH=/path/to/asset-lakehouse.db npm run mcp
```

The writable `report` open performs idempotent migrations, including the currency-aware `monthly_summaries`, instrument identity, price source/provenance, transactions, and positions schema, and refreshes its report exports. `balance`, `networth`, `tx`, and explicit `export` require an existing compatible Store and open it with `readonly + fileMustExist`; they never create a typo path or run migrations. If MCP reports `Store schema is missing`, stop MCP, run an intended writer CLI command once, confirm it succeeds, and then restart MCP. Do not point MCP at a copied database file without its current WAL state.

Every successful MCP tool response keeps its existing data fields and adds stable `metadata.storeHealth`. Healthy Stores return `{ "status": "healthy", "syncWarnings": [] }`. When an institution has an attempted sync newer than its last success, has attempted but never succeeded, or has an invalid attempt/success timestamp, the read still succeeds with a fixed warning containing only the institution ID and state. Raw paths, caught errors, credentials, and timestamp values are not included. Incompatible-schema and corrupt Stores remain startup failures; MCP never migrates or repairs them.

## SBI Securities local CSV import

The v1 SBI connector reads two files downloaded manually from SBI Securities. It does not log in, handle MFA, or store credentials. Use a local alias instead of an actual account number, fix the portfolio snapshot date explicitly, and list every expected portfolio section exactly:

```sh
SBI_EXECUTIONS_CSV=/path/to/executions.csv \
SBI_PORTFOLIO_CSV=/path/to/portfolio.csv \
SBI_ACCOUNT_ID=sbi-securities:main-jpy \
SBI_ACCOUNT_CURRENCY=JPY \
SBI_AS_OF_DATE=2026-07-12 \
SBI_EXPECTED_SECTIONS='株式（現物/特定預り）|投資信託（金額/特定預り）' \
npm run cli -- sync sbi-securities --json
```

The current CSV contract is fixture-based and provisional. Verify it with anonymized real exports before relying on it for production balances.

A portfolio import becomes a complete per-custody-account snapshot only after every configured section, summary, valuation, pagination field, and raw provenance reference validates. A valid empty section writes a zero balance. Instruments present in the latest open state but absent from that complete snapshot receive same-date zero-quantity history rows; current dashboard, MCP, and J-Quants holding views exclude those rows while deterministic Store exports retain them. Re-importing the same date is idempotent, and an import older than the account's latest stored portfolio balance is rejected rather than allowed to revive a sold holding.

## MoneyForward legacy import

Point `ALH_DB` at the writable target Store and `ALH_RAW_DIR` at its durable raw root. The SQLite path may have a live WAL; the importer creates and parses a read-only, WAL-consistent normalized snapshot instead of copying only the main file. CSV bytes are preserved exactly and accept RFC 4180 quoting, UTF-8 BOM, and cp932.

```sh
ALH_DB=/path/to/asset-lakehouse.db \
ALH_RAW_DIR=/path/to/raw \
npm run cli -- import /path/to/moneyforward.db --institution mf-legacy --json

ALH_DB=/path/to/asset-lakehouse.db \
ALH_RAW_DIR=/path/to/raw \
npm run cli -- import /path/to/moneyforward.csv --institution mf-legacy --json
```

Raw files are published without overwrite under `mf-legacy/<Tokyo-date>/<sha256>.<ext>`, and Store rows use that raw-root-relative reference. Only legacy transactions and assets are imported. A Store containing old collapsed `mf-legacy:asset:<type>` accounts or pre-hardening mf-legacy transaction IDs is rejected rather than mixed with corrected identities; repair that legacy layout explicitly before retrying.

Every successful SQLite or CSV import rebuilds all affected transaction months and currencies in the same Store transaction, then refreshes all nine JSON and CSV exports. Connector full/parse-only sync and transfer confirm/reject use the same Store-consistency rule; a cross-month transfer rebuilds both months. A `transfers` listing that newly marks candidates also refreshes exports. Export publication happens after the Store commit. If an export fails, the CLI exits nonzero with the fixed `export generation failed` field while retaining the committed Store mutation, so rerun `alh export` after fixing the output path.

## SBI-JPY pilot reconciliation

Reconciliation is a read-only pilot check, not another import. First capture the live MoneyForward SQLite through its read-only connection so committed WAL rows become one standalone, content-addressed reference:

```sh
ALH_RAW_DIR=/path/to/raw \
npm run cli -- reconcile capture-mf --input /path/to/moneyforward.db --json
```

The command publishes mode-0600 `mf-reconcile/<Tokyo-date>/<sha256>.db` without overwrite and reports only its capture date, digest, row count, date bounds, and integrity result. It does not open the Store, generate exports, use connector credentials, or access the network.

Create a regular JSON contract file and pin that file independently on the command line. Contract v1 is deliberately limited to the `sbi-securities` JPY pilot:

```json
{
  "schemaVersion": 1,
  "scopeKind": "pilot",
  "scopeId": "sbi-jpy-pilot",
  "targetInstitutionId": "sbi-securities",
  "window": {
    "from": "2026-06-08",
    "to": "2026-07-10",
    "holidays": ["2026-06-15"]
  },
  "reference": {
    "rawRef": "mf-reconcile/2026-07-13/<reference-sha256>.db",
    "sha256": "<reference-sha256>"
  },
  "excludedReferenceAssets": [
    { "assetType": "年金", "name": "pilot対象外の資産alias" }
  ],
  "groups": [
    {
      "id": "sbi-cash",
      "currency": "JPY",
      "targetAccountIds": ["sbi-securities:main-jpy"],
      "referenceAssets": [
        { "assetType": "預金", "name": "SBI証券alias" }
      ]
    }
  ]
}
```

```sh
ALH_DB=/path/to/asset-lakehouse.db \
ALH_RAW_DIR=/path/to/raw \
npm run cli -- doctor --reconcile \
  --contract /path/to/sbi-jpy-pilot.json \
  --contract-sha256 <contract-sha256> --json
```

The strict contract rejects unknown fields. Its sorted weekday holiday list and closed window are fixed; `to` must be no later than Tokyo yesterday, the reference capture date must be later than `to`, and the window must span at least one calendar month. Every JPY target account in `sbi-securities` must appear exactly once in a group. Every MoneyForward identity observed in the window must appear exactly once either in a group or in `excludedReferenceAssets`; target-account exclusions are not allowed. Exclusion output is count-only.

Comparison uses exact dates without carry-forward or window shrinking. Every member of every group needs exactly one row on every expected business date, and groups never compensate for one another. Missing, invalid, partial, or mismatched dates reset the zero streak. Complete coverage plus three terminal all-group zero business dates returns `pilot_scope_pass`; older mismatches remain visible as counts. `phase4Eligible` is always `false`, including on a pilot pass.

No live MoneyForward/SBI semantic-equivalence exercise has been performed in this repository. Until anonymized real exports prove that the selected MoneyForward asset rows and the complete SBI portfolio evaluation represent the same custody scope and valuation timing, this result cannot authorize Phase 4, MoneyForward cancellation, deployment, or any account action.

## Raw retention dry-run

Retention is a read-only planner. It never deletes, renames, creates, or changes a raw file, and there is deliberately no `--apply` option:

```sh
ALH_DB=/path/to/asset-lakehouse.db \
ALH_RAW_DIR=/path/to/raw \
npm run cli -- raw retention --as-of 2026-07-13 --json
```

The policy keeps every valid date-directory bundle in the as-of calendar month and the previous 12 calendar months. For each older namespace/month it also keeps the oldest existing valid date directory, not an assumed first-of-month directory. A `raw_ref` from `balance_snapshots`, `transactions`, `positions`, or non-NULL `prices.raw_ref` keeps its entire date-directory bundle, and every `mf-reconcile` bundle is pinned. Public keep-reason counts can overlap when more than one rule protects the same bundle.

The v1 namespace and filename-layout allowlist is exactly `fixture-securities`, `sbi-securities`, `jquants-v2`, `mf-legacy`, and `mf-reconcile`. Adding or changing a raw producer requires an explicit planner allowlist, documentation, and test update. An unknown namespace/layout, future or invalid date, symlink, nonregular entry, containment escape, or absolute/escaping/missing/unresolved Store reference blocks the whole plan with a fixed nonzero failure; no unsafe item becomes a candidate.

The Store is opened once with `readonly + fileMustExist`, without migration. The planner performs no network, credential, connector, export, writer-lock, or filesystem-write operation. Success exposes only schema/status/code, `asOf`, aggregate day/file counts, overlapping reason counts, and a plan SHA-256. The digest binds schema v1, `asOf`, the 13-month policy, sorted allowlist, sorted internal bundle identity, date-directory identity metadata, file content fingerprints, and decisions. Paths, namespaces, filenames, raw references, bodies, amounts, accounts, caught errors, and secrets are never returned.

## J-Quants domestic-equity prices

`alh market sync --source jquants --date YYYY-MM-DD` is implemented with a fixture/mock transport boundary. The production CLI intentionally has no API key, base URL override, credential provider, or live HTTP transport; full/fetch mode therefore returns the fixed `market sync failed` payload. A saved, content-addressed fixture run can be parsed offline:

```sh
ALH_DB=/path/to/asset-lakehouse.db \
ALH_RAW_DIR=/path/to/raw \
npm run cli -- market sync --source jquants --date 2026-07-10 --parse-only --json
```

The request contract is date-only full-market pagination. Only the unadjusted close `C` for currently held domestic JP-SICC instruments is stored. `C=null`, held codes absent from the response, and unsupported US/fund/other holdings are reported separately; existing SBI current prices remain the fallback. Scheduled mode claims one Asia/Tokyo-day attempt before fetch and never retries automatically.

J-Quants Free data is delayed by 12 weeks; current-value use requires Light or higher. Subscription, payment, API-key injection, and live transport activation remain external blocked work. Yahoo Finance scraping is not used.

In the production container, every current Store/raw/export writer acquires the same nonblocking advisory lock from `ALH_LOCK_FILE`: top-level `sync`, `market sync`, `reconcile capture-mf`, `transfers` (including listing, which can detect candidates), `report`, explicit `export`, and `import`. Contention exits 75 with a fixed safe payload naming the classified command before the CLI can mutate financial paths. The lock is owned by the process file descriptor and releases on termination or crash; leave the lockfile in place. `doctor` (including reconciliation), `backup`, `raw retention`, `balance`, `networth`, `tx`, help, and MCP remain lock-free under their read-only or independently published snapshot/output boundaries.
