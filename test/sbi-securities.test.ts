import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import iconv from "iconv-lite";
import { createSbiSecuritiesConnector } from "../src/connectors/sbi-securities/index.js";
import { syncConnector } from "../src/ingest/sync.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const fixtures = path.join(root, "src", "connectors", "sbi-securities", "fixtures");
const executionFixture = fs.readFileSync(path.join(fixtures, "executions-utf8.csv"), "utf8");
const portfolioFixture = fs.readFileSync(path.join(fixtures, "portfolio-utf8.csv"), "utf8");
const expectedSections = ["株式（現物/特定預り）", "株式（現物/NISA預り（成長投資枠））", "投資信託（金額/特定預り）"];
const stockSection = "株式（現物/特定預り）";
const emptyExecutions = "国内約定日,通貨,銘柄名,取引,預り区分,約定数量,約定単価,受渡金額\n";

type StockFixtureRow = { name: string; symbol: string; quantity: number; acquisitionPrice: number; currentPrice: number };

function stockPortfolio(rows: StockFixtureRow[]): string {
  const values = rows.map((row) => {
    const evaluation = row.quantity * row.currentPrice;
    assert.equal(Number.isSafeInteger(evaluation), true);
    return `${row.name}（${row.symbol}）,2025/01/01,${row.quantity},${row.acquisitionPrice},${row.currentPrice},0,0,0,0,${evaluation}`;
  });
  const total = rows.reduce((sum, row) => sum + row.quantity * row.currentPrice, 0);
  return [
    stockSection,
    "銘柄（コード）,買付日,数量,取得単価,現在値,前日比,前日比（％）,損益,損益（％）,評価額",
    ...values,
    "株式(現物/特定預り)合計",
    "評価額,含み損益,含み損益（％）,前日比,前日比（％）",
    `${total},0,0,0,0`,
    "総合計",
    "評価額,含み損益,含み損益（％）,前日比,前日比（％）",
    `${total},0,0,0,0`,
    "",
  ].join("\n");
}

function sources(directory: string, executionBytes: Buffer, portfolioBytes: Buffer) {
  const executionsFile = path.join(directory, "input-executions.csv");
  const portfolioFile = path.join(directory, "input-portfolio.csv");
  fs.writeFileSync(executionsFile, executionBytes);
  fs.writeFileSync(portfolioFile, portfolioBytes);
  return { executionsFile, portfolioFile };
}

function connector(files: ReturnType<typeof sources>, overrides: { accountId?: string; currency?: string; asOfDate?: string; expectedSections?: string[] } = {}) {
  return createSbiSecuritiesConnector({
    ...files,
    accountId: overrides.accountId ?? "sbi-securities:main-jpy",
    currency: overrides.currency ?? "JPY",
    asOfDate: overrides.asOfDate ?? "2026-07-12",
    expectedSections: overrides.expectedSections ?? expectedSections,
  });
}

const context = (rawDir: string) => ({
  rawDir,
  credentials: { async get() { throw new Error("credentials must not be used"); } },
  logger: console,
});

test("SBI local files preserve UTF-8 BOM/cp932 bytes and parse quoted multi-section fixtures", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sbi-parse-"));
  const executionBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(executionFixture)]);
  const portfolioBytes = iconv.encode(portfolioFixture, "cp932");
  const files = sources(directory, executionBytes, portfolioBytes);
  const rawDir = path.join(directory, "raw");
  try {
    const sbi = connector(files);
    const artifacts = await sbi.fetch(context(rawDir));
    assert.equal(artifacts.length, 3);
    const archivedExecution = artifacts.find((artifact) => path.basename(artifact.path).startsWith("executions-"))!;
    const archivedPortfolio = artifacts.find((artifact) => path.basename(artifact.path).startsWith("portfolio-"))!;
    assert.deepEqual(fs.readFileSync(archivedExecution.path), executionBytes);
    assert.deepEqual(fs.readFileSync(archivedPortfolio.path), portfolioBytes);
    assert.equal(fs.readdirSync(rawDir).length, 3);
    const manifestArtifact = artifacts.find((artifact) => path.basename(artifact.path).startsWith("manifest-"))!;
    const manifest = JSON.parse(fs.readFileSync(manifestArtifact.path, "utf8"));
    assert.equal(manifest.asOfDate, "2026-07-12");
    assert.equal("executionsFile" in manifest, false);
    assert.equal("portfolioFile" in manifest, false);

    const records = await sbi.parse([...artifacts].reverse());
    const transactions = records.filter((record) => record.kind === "transaction");
    const balances = records.filter((record) => record.kind === "balance");
    const positions = records.filter((record) => record.kind === "position");
    const snapshots = records.filter((record) => record.kind === "positionSnapshot");
    const prices = records.filter((record) => record.kind === "price");
    assert.equal(transactions.length, 3);
    assert.equal(new Set(transactions.map((record) => record.dedupeKey)).size, 3);
    const duplicateLooking = transactions.filter((record) => record.amount === -250_000);
    assert.equal(duplicateLooking.length, 2);
    assert.equal(duplicateLooking[0].content, duplicateLooking[1].content);
    assert.deepEqual(transactions.map((record) => record.amount).sort((left, right) => left - right), [-250_000, -250_000, 30_000]);
    assert.equal(transactions.every((record) => record.sourceArtifact === path.resolve(archivedExecution.path)), true);
    assert.deepEqual(balances.map((record) => ({ accountId: record.accountId, amount: record.amount })).sort((left, right) => left.accountId.localeCompare(right.accountId)), [
      { accountId: "sbi-securities:main-jpy:nisa-growth", amount: 30_000 },
      { accountId: "sbi-securities:main-jpy:tokutei", amount: 342_500 },
    ]);
    assert.equal(positions.length, 3);
    assert.deepEqual(snapshots.map((record) => ({ accountId: record.accountId, sections: record.sections })), [
      { accountId: "sbi-securities:main-jpy:nisa-growth", sections: ["株式（現物/NISA預り（成長投資枠））"] },
      { accountId: "sbi-securities:main-jpy:tokutei", sections: ["投資信託（金額/特定預り）", "株式（現物/特定預り）"] },
    ]);
    assert.equal(snapshots.every((record) => record.sourceArtifact === path.resolve(archivedPortfolio.path)), true);
    assert.equal(positions.filter((record) => record.symbol === "7203.T").length, 2);
    const taxableStock = positions.find((record) => record.accountId.endsWith(":tokutei") && record.symbol === "7203.T")!;
    assert.equal(taxableStock.quantity, 110);
    assert.equal(taxableStock.acquisitionPrice, 3_000);
    const fund = positions.find((record) => record.symbol.startsWith("fund:"))!;
    assert.equal(fund.quantity, 1);
    assert.equal(fund.currentPrice, 12_500);
    assert.equal(fund.quantity * fund.currentPrice!, 12_500);
    assert.equal(positions.every((record) => record.sourceArtifact === path.resolve(archivedPortfolio.path)), true);
    assert.equal(prices.length, 2);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("SBI sync is idempotent, retains hash-named same-day inputs, and preserves per-artifact provenance", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sbi-sync-"));
  const files = sources(directory, Buffer.from(executionFixture), Buffer.from(portfolioFixture));
  const rawRoot = path.join(directory, "raw");
  const db = openDatabase(); const repository = new Repository(db);
  const sbi = connector(files);
  const now = () => new Date("2026-07-13T00:00:00Z");
  try {
    const first = await syncConnector(sbi, { repository, rawRoot, now });
    assert.equal(first.records, 12);
    const rawDir = path.join(rawRoot, "sbi-securities", "2026-07-13");
    const firstExecution = fs.readdirSync(rawDir).find((file) => file.startsWith("executions-"))!;
    const firstExecutionBytes = fs.readFileSync(path.join(rawDir, firstExecution));

    fs.writeFileSync(files.executionsFile, `${executionFixture}2026/07/12,日本円,Fixture Motor,売付,特定預り,1,"3,100","3,100"\n`);
    await syncConnector(sbi, { repository, rawRoot, now });
    assert.equal(fs.readdirSync(rawDir).length, 5);
    assert.deepEqual(fs.readFileSync(path.join(rawDir, firstExecution)), firstExecutionBytes);
    await syncConnector(sbi, { repository, rawRoot, parseOnly: true, now });

    assert.equal((db.prepare("SELECT COUNT(*) count FROM transactions").get() as { count: number }).count, 4);
    assert.equal((db.prepare("SELECT COUNT(*) count FROM positions").get() as { count: number }).count, 3);
    assert.equal((db.prepare("SELECT COUNT(*) count FROM balance_snapshots").get() as { count: number }).count, 2);
    const provenance = db.prepare("SELECT DISTINCT raw_ref rawRef FROM transactions ORDER BY raw_ref").all() as Array<{ rawRef: string }>;
    assert.equal(provenance.length, 2);
    assert.equal(provenance.every((row) => path.basename(row.rawRef).startsWith("executions-")), true);
    assert.equal((db.prepare("SELECT COUNT(DISTINCT raw_ref) count FROM positions").get() as { count: number }).count, 1);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("complete SBI snapshots tombstone absent instrument ids, preserve history, reject stale imports, and allow rebuy", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sbi-snapshot-"));
  const files = sources(directory, Buffer.from(emptyExecutions), Buffer.from(stockPortfolio([])));
  const rawRoot = path.join(directory, "raw");
  const db = openDatabase();
  const repository = new Repository(db);
  const accountId = "sbi-securities:snapshot-jpy:tokutei";
  const provenance = { sourceConnector: "sbi-securities", fetchedAt: "2026-07-09T00:00:00Z", rawRef: "prior.csv" };
  const syncSnapshot = async (date: string, rows: StockFixtureRow[]) => {
    fs.writeFileSync(files.portfolioFile, stockPortfolio(rows));
    return syncConnector(connector(files, {
      accountId: "sbi-securities:snapshot-jpy", asOfDate: date, expectedSections: [stockSection],
    }), { repository, rawRoot, now: () => new Date("2026-07-13T00:00:00Z") });
  };
  const same = { name: "Canonical Same", symbol: "SAME", quantity: 2, acquisitionPrice: 100, currentPrice: 120 };
  const gone = { name: "Gone", symbol: "GONE", quantity: 1, acquisitionPrice: 50, currentPrice: 60 };
  try {
    await syncSnapshot("2026-07-10", [same, gone]);
    const canonicalId = (db.prepare("SELECT instrument_id instrumentId FROM positions WHERE account_id=? AND symbol='SAME'").get(accountId) as { instrumentId: string }).instrumentId;
    repository.upsertAccount("sbi-securities:other-jpy:tokutei", "sbi-securities", "other", "securities", "JPY");
    repository.upsertPosition({ accountId: "sbi-securities:other-jpy:tokutei", date: "2026-07-09", symbol: "GONE", name: "Other account", quantity: 4, acquisitionPrice: 10, currency: "JPY", ...provenance });
    db.prepare(`INSERT INTO instruments
      (id,display_symbol,identification_scheme,identification_value,asset_type,currency)
      VALUES ('custom:same-secondary','SAME','custom','same-secondary','fund','JPY')`).run();
    db.prepare(`INSERT INTO positions
      (account_id,date,instrument_id,symbol,name,quantity,acquisition_price,currency,source_connector,fetched_at,raw_ref)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        accountId, "2026-07-09", "custom:same-secondary", "SAME", "Secondary Same", 3, 70, "JPY",
        provenance.sourceConnector, provenance.fetchedAt, provenance.rawRef,
      );

    const replacement = await syncSnapshot("2026-07-10", [same]);
    assert.equal(replacement.records, 4, "balance, position, price, and complete marker");
    const sameDateRows = db.prepare(`SELECT instrument_id instrumentId,quantity,name,acquisition_price acquisitionPrice,
      source_connector sourceConnector FROM positions WHERE account_id=? AND date='2026-07-10'`).all(accountId) as Array<Record<string, unknown>>;
    assert.deepEqual(sameDateRows.find((row) => row.instrumentId === "custom:same-secondary"), {
      instrumentId: "custom:same-secondary", quantity: 0, name: "Secondary Same", acquisitionPrice: 70, sourceConnector: "sbi-securities",
    });
    assert.deepEqual(sameDateRows.find((row) => row.instrumentId === canonicalId), {
      instrumentId: canonicalId, quantity: 2, name: "Canonical Same", acquisitionPrice: 100, sourceConnector: "sbi-securities",
    });
    assert.deepEqual(sameDateRows.find((row) => row.name === "Gone"), {
      instrumentId: (db.prepare("SELECT instrument_id instrumentId FROM positions WHERE account_id=? AND symbol='GONE' LIMIT 1").get(accountId) as { instrumentId: string }).instrumentId,
      quantity: 0, name: "Gone", acquisitionPrice: 50, sourceConnector: "sbi-securities",
    });
    const customZero = db.prepare(`SELECT fetched_at fetchedAt,raw_ref rawRef FROM positions
      WHERE account_id=? AND date='2026-07-10' AND instrument_id='custom:same-secondary'`).get(accountId) as { fetchedAt: string; rawRef: string };
    const replacementBalance = db.prepare("SELECT fetched_at fetchedAt,raw_ref rawRef FROM balance_snapshots WHERE account_id=? AND date='2026-07-10'").get(accountId) as { fetchedAt: string; rawRef: string };
    assert.equal(customZero.fetchedAt, replacementBalance.fetchedAt);
    assert.equal(customZero.rawRef, replacementBalance.rawRef);
    assert.match(path.basename(customZero.rawRef), /^portfolio-[a-f0-9]{64}\.csv$/);
    assert.equal((db.prepare("SELECT quantity FROM positions WHERE account_id='sbi-securities:other-jpy:tokutei'").get() as { quantity: number }).quantity, 4);

    const countAfterReplacement = (db.prepare("SELECT COUNT(*) count FROM positions").get() as { count: number }).count;
    await syncSnapshot("2026-07-10", [same]);
    assert.equal((db.prepare("SELECT COUNT(*) count FROM positions").get() as { count: number }).count, countAfterReplacement);

    await syncSnapshot("2026-07-11", []);
    assert.deepEqual(db.prepare("SELECT amount,raw_ref rawRef FROM balance_snapshots WHERE account_id=? AND date='2026-07-11'").get(accountId), {
      amount: 0, rawRef: (db.prepare("SELECT raw_ref rawRef FROM positions WHERE account_id=? AND instrument_id=? AND date='2026-07-11'").get(accountId, canonicalId) as { rawRef: string }).rawRef,
    });
    assert.equal((db.prepare("SELECT quantity FROM positions WHERE account_id=? AND instrument_id=? AND date='2026-07-11'").get(accountId, canonicalId) as { quantity: number }).quantity, 0);
    const exported = repository.exportRows("positions");
    assert.deepEqual(repository.exportRows("positions"), exported, "position history export order is deterministic");
    assert.equal(exported.some((row) => row.account_id === accountId && row.quantity === 0), true);

    await assert.rejects(syncSnapshot("2026-07-09", [{ ...same, symbol: "OLD" }]), /stale position snapshot/);
    assert.equal((db.prepare("SELECT COUNT(*) count FROM positions WHERE account_id=? AND symbol='OLD'").get(accountId) as { count: number }).count, 0);
    assert.equal((db.prepare(`WITH ranked AS (
      SELECT quantity,ROW_NUMBER() OVER (PARTITION BY instrument_id ORDER BY date DESC) rank FROM positions WHERE account_id=?
    ) SELECT COUNT(*) count FROM ranked WHERE rank=1 AND quantity>0`).get(accountId) as { count: number }).count, 0);

    await syncSnapshot("2026-07-12", [{ ...same, quantity: 5 }]);
    assert.deepEqual(db.prepare("SELECT date,quantity FROM positions WHERE account_id=? AND instrument_id=? ORDER BY date").all(accountId, canonicalId), [
      { date: "2026-07-10", quantity: 2 },
      { date: "2026-07-11", quantity: 0 },
      { date: "2026-07-12", quantity: 5 },
    ]);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("SBI USD rows convert decimals to cents exactly", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sbi-usd-"));
  const executions = `SBI executions\n国内約定日,通貨,銘柄名,取引,預り区分,約定数量,約定単価,受渡金額\n2026/07/10,米国ドル,Apple,買付,特定預り,2,123.45,246.90\n`;
  const portfolio = `株式（米国/特定預り）\n銘柄（コード）,買付日,数量,取得単価,現在値,前日比,前日比（％）,損益,損益（％）,評価額\nApple（AAPL）,2025/01/01,2,100.00,123.45,0,0,46.90,23.45,246.90\n株式(米国/特定預り)合計\n評価額,含み損益,含み損益（％）,前日比,前日比（％）\n246.90,46.90,23.45,0,0\n総合計\n評価額,含み損益,含み損益（％）,前日比,前日比（％）\n246.90,46.90,23.45,0,0\n`;
  const files = sources(directory, Buffer.from(executions), Buffer.from(portfolio));
  try {
    const sbi = connector(files, {
      accountId: "sbi-securities:main-usd", currency: "USD", expectedSections: ["株式（米国/特定預り）"],
    });
    const artifacts = await sbi.fetch(context(path.join(directory, "raw")));
    const records = await sbi.parse(artifacts);
    const transaction = records.find((record) => record.kind === "transaction")!;
    const balance = records.find((record) => record.kind === "balance")!;
    const position = records.find((record) => record.kind === "position")!;
    assert.equal(transaction.amount, -24_690);
    assert.equal(balance.amount, 24_690);
    assert.equal(position.acquisitionPrice, 10_000);
    assert.equal(position.currentPrice, 12_345);
    assert.equal(position.quantity * position.currentPrice!, balance.amount);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("SBI domestic fund executions preserve buy/sell signs and allow an empty valid history", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sbi-fund-executions-"));
  const header = "約定日,ファンド名,預り区分,取引種別,課税,約定数量,約定単価,手数料/諸経費等,税額,受渡日,受渡金額";
  const fundExecutions = `SBI投信 約定履歴\n${header}\n2026/07/01,Fixture Fund,特定預り,投信金額買付,課税,"10,000","12,000",0,0,2026/07/04,"12,000"\n2026/07/02,Fixture Fund,特定預り,投信金額解約,課税,"10,000","12,500",0,0,2026/07/05,"12,500"\n`;
  try {
    const populatedFiles = sources(directory, Buffer.from(fundExecutions), Buffer.from(portfolioFixture));
    const populated = connector(populatedFiles);
    const populatedRecords = await populated.parse(await populated.fetch(context(path.join(directory, "raw-populated"))));
    assert.deepEqual(populatedRecords.filter((record) => record.kind === "transaction").map((record) => record.amount).sort((left, right) => left - right), [-12_000, 12_500]);

    const emptyFiles = sources(directory, Buffer.from(`${header}\n`), Buffer.from(portfolioFixture));
    const empty = connector(emptyFiles);
    const emptyRecords = await empty.parse(await empty.fetch(context(path.join(directory, "raw-empty"))));
    assert.equal(emptyRecords.filter((record) => record.kind === "transaction").length, 0);
    assert.equal(emptyRecords.some((record) => record.kind === "balance"), true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("SBI rejects tampered content-addressed manifests and CSV artifacts", async () => {
  for (const role of ["manifest", "portfolio"] as const) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), `alh-sbi-tamper-${role}-`));
    const files = sources(directory, Buffer.from(executionFixture), Buffer.from(portfolioFixture));
    try {
      const sbi = connector(files);
      const artifacts = await sbi.fetch(context(path.join(directory, "raw")));
      const artifact = artifacts.find((candidate) => path.basename(candidate.path).startsWith(`${role}-`))!;
      fs.appendFileSync(artifact.path, "tampered");
      await assert.rejects(sbi.parse(artifacts), role === "manifest" ? /manifest hash mismatch/ : /raw hash mismatch/);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("SBI validates every distinct expected-section contract for the same portfolio bundle", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sbi-section-contract-"));
  const files = sources(directory, Buffer.from(executionFixture), Buffer.from(portfolioFixture));
  try {
    const sbi = connector(files);
    const artifacts = await sbi.fetch(context(path.join(directory, "raw")));
    const validManifestArtifact = artifacts.find((artifact) => artifact.kind === "json")!;
    const validManifest = JSON.parse(fs.readFileSync(validManifestArtifact.path, "utf8"));
    const validHash = path.basename(validManifestArtifact.path).slice("manifest-".length, -".json".length);
    let invalidBytes: Buffer | undefined;
    let invalidHash = "";
    for (let ordinal = 0; ordinal < 10_000; ordinal += 1) {
      const candidate = { ...validManifest, expectedSections: [...validManifest.expectedSections, `unsupported-${ordinal}`] };
      const bytes = Buffer.from(`${JSON.stringify(candidate, null, 2)}\n`);
      const digest = crypto.createHash("sha256").update(bytes).digest("hex");
      if (digest > validHash) { invalidBytes = bytes; invalidHash = digest; break; }
    }
    assert.ok(invalidBytes, "construct an invalid manifest sorted after the valid manifest");
    const invalidPath = path.join(path.dirname(validManifestArtifact.path), `manifest-${invalidHash}.json`);
    fs.writeFileSync(invalidPath, invalidBytes);
    await assert.rejects(sbi.parse([...artifacts, { path: invalidPath, kind: "json", fetchedAt: new Date().toISOString() }]), /portfolio sections mismatch/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("SBI unsupported format and valuation mismatch fail before financial writes", async () => {
  const cases = [
    { name: "header", executions: executionFixture.replace("国内約定日,通貨", "unknown,通貨"), portfolio: portfolioFixture, error: /execution CSV header/ },
    { name: "valuation", executions: executionFixture, portfolio: portfolioFixture.replace('100,"3,000","3,000","3,000",100', '100,"3,000","3,000","3,001",100'), error: /valuation mismatch/ },
    { name: "currency", executions: executionFixture.replaceAll("日本円", "米国ドル"), portfolio: portfolioFixture, error: /currency mismatch/ },
    { name: "date", executions: executionFixture, portfolio: `基準日,2026/07/11\n${portfolioFixture}`, error: /as-of date mismatch/ },
    { name: "summary", executions: executionFixture, portfolio: portfolioFixture.replace('"330,000",0,0,"11,000"', '"330,000",0,broken,"11,000"'), error: /summary percentage/ },
    { name: "middle-empty", executions: executionFixture, portfolio: portfolioFixture.replace("銘柄（コード）,買付日", "銘柄（コード）,,買付日"), error: /portfolio header/ },
    { name: "wrapper", executions: executionFixture, portfolio: `【口座サマリー】\n${portfolioFixture}`, error: /wrapper section/ },
    { name: "generic-nisa", executions: executionFixture.replace(",特定預り,", ",NISA預り,"), portfolio: portfolioFixture, error: /custody type/ },
    { name: "lot-average", executions: executionFixture, portfolio: portfolioFixture.replace('2022/03/03,10,"3,000","3,000","3,000"', '2022/03/03,10,"3,000","2,000","3,000"'), error: /aggregated acquisition price/ },
    { name: "partial-page", executions: executionFixture, portfolio: portfolioFixture.replace("選択範囲：1-4件", "選択範囲：1-3件"), error: /partial SBI portfolio page/ },
  ];
  for (const fixtureCase of cases) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), `alh-sbi-fail-${fixtureCase.name}-`));
    const files = sources(directory, Buffer.from(fixtureCase.executions), Buffer.from(fixtureCase.portfolio));
    const db = openDatabase(); const repository = new Repository(db);
    try {
      await assert.rejects(syncConnector(connector(files), { repository, rawRoot: path.join(directory, "raw") }), fixtureCase.error);
      for (const table of ["accounts", "balance_snapshots", "transactions", "positions", "prices"]) {
        assert.equal((db.prepare(`SELECT COUNT(*) count FROM ${table}`).get() as { count: number }).count, 0, `${fixtureCase.name}:${table}`);
      }
    } finally {
      db.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("SBI financial batch rolls back accounts and records when a later Store write fails", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sbi-rollback-"));
  const files = sources(directory, Buffer.from(executionFixture), Buffer.from(portfolioFixture));
  const db = openDatabase(); const repository = new Repository(db);
  db.exec(`CREATE TRIGGER reject_sbi_price BEFORE INSERT ON prices BEGIN SELECT RAISE(ABORT, 'synthetic price failure'); END;`);
  try {
    await assert.rejects(syncConnector(connector(files), { repository, rawRoot: path.join(directory, "raw") }), /synthetic price failure/);
    assert.equal((db.prepare("SELECT COUNT(*) count FROM institutions").get() as { count: number }).count, 1, "attempt metadata remains");
    for (const table of ["accounts", "balance_snapshots", "transactions", "positions", "prices"]) {
      assert.equal((db.prepare(`SELECT COUNT(*) count FROM ${table}`).get() as { count: number }).count, 0, table);
    }
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("SBI rejects a reused local account alias with different stored identity", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sbi-identity-"));
  const files = sources(directory, Buffer.from(executionFixture), Buffer.from(portfolioFixture));
  const db = openDatabase(); const repository = new Repository(db);
  repository.upsertInstitution("other-securities", "other-securities", "manual-import");
  repository.upsertAccount("sbi-securities:main-jpy:tokutei", "other-securities", "existing", "securities", "USD");
  try {
    await assert.rejects(syncConnector(connector(files), { repository, rawRoot: path.join(directory, "raw") }), /account identity mismatch.*other-securities\/USD.*sbi-securities\/JPY/);
    assert.equal((db.prepare("SELECT COUNT(*) count FROM transactions").get() as { count: number }).count, 0);
    assert.deepEqual(repository.accountIdentity("sbi-securities:main-jpy:tokutei"), { institutionId: "other-securities", currency: "USD" });
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("alh sync sbi-securities uses only local files and exposes balances and transactions", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sbi-cli-"));
  const files = sources(directory, Buffer.from(executionFixture), Buffer.from(portfolioFixture));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  const env = {
    ...process.env,
    ALH_DB: databasePath,
    ALH_RAW_DIR: rawRoot,
    ALH_EXPORT_DIR: path.join(directory, "exports"),
    SBI_EXECUTIONS_CSV: files.executionsFile,
    SBI_PORTFOLIO_CSV: files.portfolioFile,
    SBI_ACCOUNT_ID: "sbi-securities:main-jpy",
    SBI_ACCOUNT_CURRENCY: "JPY",
    SBI_AS_OF_DATE: "2026-07-12",
    SBI_EXPECTED_SECTIONS: expectedSections.join("|"),
  };
  const cli = (args: string[]) => spawnSync("npx", ["tsx", "src/cli.ts", ...args], { cwd: root, env, encoding: "utf8" });
  try {
    const synced = cli(["sync", "sbi-securities", "--json"]);
    assert.equal(synced.status, 0, synced.stderr);
    const balances = cli(["balance", "--json"]);
    assert.equal(balances.status, 0, balances.stderr);
    assert.deepEqual(JSON.parse(balances.stdout).balances.map((row: Record<string, unknown>) => ({ accountId: row.accountId, amount: row.amount })), [
      { accountId: "sbi-securities:main-jpy:nisa-growth", amount: 30_000 },
      { accountId: "sbi-securities:main-jpy:tokutei", amount: 342_500 },
    ]);
    const transactions = cli(["tx", "--json"]);
    assert.equal(transactions.status, 0, transactions.stderr);
    assert.equal(JSON.parse(transactions.stdout).transactions.length, 3);
    const archived = JSON.parse(synced.stdout).results[0].artifacts as string[];
    assert.equal(archived.some((file) => path.basename(file).startsWith("manifest-")), true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
