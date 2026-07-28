import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Connector } from "../src/connectors/types.js";
import { importMfCsv } from "../src/ingest/mf-legacy.js";
import { syncAll } from "../src/ingest/sync-all.js";
import { syncConnector } from "../src/ingest/sync.js";
import { detectTransferCandidates } from "../src/ingest/transfers.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const tsx = path.join(root, "node_modules", ".bin", "tsx");
const provenance = { sourceConnector: "monthly-fixture", fetchedAt: "2026-07-13T00:00:00.000Z", rawRef: "fixture.json" };

function count(db: ReturnType<typeof openDatabase>, table: string): number {
  return (db.prepare(`SELECT COUNT(*) count FROM ${table}`).get() as { count: number }).count;
}

function createTransferStore(databasePath = ":memory:") {
  const db = openDatabase(databasePath);
  const repository = new Repository(db);
  repository.upsertInstitution("monthly-fixture", "Monthly Fixture", "manual-import");
  repository.upsertAccount("monthly:a", "monthly-fixture", "Account A", "bank", "JPY");
  repository.upsertAccount("monthly:b", "monthly-fixture", "Account B", "bank", "JPY");
  return { db, repository };
}

function add(repository: Repository, accountId: string, date: string, amount: number, content: string): string {
  return repository.upsertTransaction({ accountId, date, amount, content, currency: "JPY", ...provenance });
}

function transferStates(db: ReturnType<typeof openDatabase>, ids: string[]): string[] {
  return (db.prepare(`SELECT transfer_state state FROM transactions WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id`).all(...ids) as Array<{ state: string }>).map((row) => row.state);
}

function invokeImport(file: string, databasePath: string, rawRoot: string, exportDir: string) {
  return spawnSync(tsx, [path.join(root, "src", "cli.ts"), "import", file, "--institution", "mf-legacy", "--json"], {
    cwd: root,
    env: { ...process.env, ALH_DB: databasePath, ALH_RAW_DIR: rawRoot, ALH_EXPORT_DIR: exportDir },
    encoding: "utf8",
  });
}

function invokeTransfers(args: string[], databasePath: string, exportDir: string) {
  return spawnSync(tsx, [path.join(root, "src", "cli.ts"), "transfers", ...args, "--json"], {
    cwd: root,
    env: { ...process.env, ALH_DB: databasePath, ALH_EXPORT_DIR: exportDir },
    encoding: "utf8",
  });
}

function transactionConnector(id: string, record: () => { accountId: string; date: string; amount: number; content: string; currency: string; dedupeKey?: string }): Connector {
  return {
    id,
    type: "manual-import",
    async fetch(ctx) {
      fs.mkdirSync(ctx.rawDir, { recursive: true });
      fs.writeFileSync(path.join(ctx.rawDir, "transactions.json"), "{}\n");
      return [{ path: "transactions.json", kind: "json", fetchedAt: "2026-07-13T00:00:00.000Z" }];
    },
    async parse() { return [{ kind: "transaction", ...record() }]; },
  };
}

test("connector full/parse-only correct currencies atomically and partial sync exports one consistent success", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-monthly-sync-"));
  const db = openDatabase();
  const repository = new Repository(db);
  let currency = "JPY";
  const correcting = transactionConnector("currency-correction", () => ({
    accountId: "currency:account", date: "2026-07-10", amount: -100, content: "fee", currency, dedupeKey: "stable-fee",
  }));
  try {
    await syncConnector(correcting, {
      repository, rawRoot: directory, now: () => new Date("2026-07-13T01:00:00.000Z"),
    });
    assert.deepEqual(db.prepare("SELECT currency,total_expense totalExpense FROM monthly_summaries").all(), [
      { currency: "JPY", totalExpense: -100 },
    ]);

    currency = "USD";
    await syncConnector(correcting, {
      repository, rawRoot: directory, parseOnly: true, now: () => new Date("2026-07-14T01:00:00.000Z"),
    });
    const corrected = db.prepare("SELECT id,currency,total_expense totalExpense,created_at createdAt FROM monthly_summaries").all();
    assert.deepEqual(corrected, [
      { id: 2, currency: "USD", totalExpense: -100, createdAt: "2026-07-14T01:00:00.000Z" },
    ]);
    await syncConnector(correcting, {
      repository, rawRoot: directory, parseOnly: true, now: () => new Date("2026-07-15T01:00:00.000Z"),
    });
    assert.deepEqual(db.prepare("SELECT id,currency,total_expense totalExpense,created_at createdAt FROM monthly_summaries").all(), corrected);

    const failing: Connector = {
      id: "partial-failure", type: "manual-import",
      async fetch() { throw new Error("synthetic connector failure"); },
      async parse() { return []; },
    };
    const succeeding = transactionConnector("partial-success", () => ({
      accountId: "partial:account", date: "2026-08-01", amount: 500, content: "income", currency: "JPY",
    }));
    let exports = 0;
    const result = await syncAll([failing, succeeding], {
      repository, rawRoot: directory, now: () => new Date("2026-08-02T00:00:00.000Z"),
    }, () => {
      exports += 1;
      assert.deepEqual(db.prepare(`
        SELECT year_month yearMonth, currency, total_income totalIncome
        FROM monthly_summaries WHERE year_month = '2026-08'
      `).get(), { yearMonth: "2026-08", currency: "JPY", totalIncome: 500 });
      return [];
    });
    assert.equal(result.status, "failed");
    assert.deepEqual(result.results.map((entry) => entry.status), ["failed", "completed"]);
    assert.equal(exports, 1);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("connector rebuild failure rolls back financial writes, nested transfer pairing, and sync success", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-monthly-sync-rollback-"));
  const { db, repository } = createTransferStore();
  const outgoing = add(repository, "monthly:a", "2026-07-10", -100, "existing outgoing");
  repository.rebuildMonthlySummaries("2026-07");
  db.exec(`
    CREATE TRIGGER reject_connector_summary BEFORE UPDATE ON monthly_summaries
    WHEN OLD.year_month = '2026-07'
    BEGIN SELECT RAISE(ABORT, 'synthetic connector summary failure'); END
  `);
  const connector = transactionConnector("rollback-connector", () => ({
    accountId: "rollback:incoming", date: "2026-07-11", amount: 100, content: "new incoming", currency: "JPY",
  }));
  try {
    await assert.rejects(syncConnector(connector, {
      repository, rawRoot: directory, now: () => new Date("2026-07-13T01:00:00.000Z"),
    }), /synthetic connector summary failure/);
    assert.equal(count(db, "transactions"), 1);
    assert.equal(repository.accountIdentity("rollback:incoming"), undefined);
    assert.deepEqual(db.prepare("SELECT transfer_state state,transfer_pair_id pairId FROM transactions WHERE id=?").get(outgoing), { state: "none", pairId: null });
    assert.deepEqual(db.prepare("SELECT last_synced_at synced FROM institutions WHERE id='rollback-connector'").get(), { synced: null });
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("mf-legacy rebuilds sorted multi-year months once and rolls back import when rebuild fails", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-monthly-mf-"));
  const source = path.join(directory, "multi-year.csv");
  const rawRoot = path.join(directory, "raw");
  fs.writeFileSync(source, [
    "date,content,amount,account_name",
    "2024-12-31,year end,-100,Bank",
    "2025-01-01,new year,500,Bank",
    "2025-01-02,food,-200,Bank",
    "",
  ].join("\n"));
  const db = openDatabase(path.join(directory, "store.db"));
  const repository = new Repository(db);
  try {
    const options = { rawRoot, date: "2026-07-13", now: new Date("2026-07-13T03:00:00.000Z") };
    importMfCsv(source, repository, options);
    const first = db.prepare(`
      SELECT id, year_month yearMonth, currency, total_income totalIncome,
        total_expense totalExpense, created_at createdAt
      FROM monthly_summaries ORDER BY year_month
    `).all();
    assert.deepEqual(first, [
      { id: 1, yearMonth: "2024-12", currency: "JPY", totalIncome: 0, totalExpense: -100, createdAt: "2026-07-13T03:00:00.000Z" },
      { id: 2, yearMonth: "2025-01", currency: "JPY", totalIncome: 500, totalExpense: -200, createdAt: "2026-07-13T03:00:00.000Z" },
    ]);
    importMfCsv(source, repository, { ...options, now: new Date("2026-07-14T00:00:00.000Z") });
    assert.deepEqual(db.prepare(`
      SELECT id, year_month yearMonth, currency, total_income totalIncome,
        total_expense totalExpense, created_at createdAt
      FROM monthly_summaries ORDER BY year_month
    `).all(), first);
  } finally {
    db.close();
  }

  const failedDb = openDatabase(path.join(directory, "failed.db"));
  failedDb.exec(`
    CREATE TRIGGER reject_import_summary BEFORE INSERT ON monthly_summaries
    BEGIN SELECT RAISE(ABORT, 'synthetic summary failure'); END
  `);
  try {
    assert.throws(() => importMfCsv(source, new Repository(failedDb), {
      rawRoot: path.join(directory, "failed-raw"), date: "2026-07-13", now: new Date("2026-07-13T03:00:00.000Z"),
    }), /synthetic summary failure/);
    for (const table of ["institutions", "accounts", "transactions", "monthly_summaries"]) assert.equal(count(failedDb, table), 0);
  } finally {
    failedDb.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("transfer decisions rebuild both cross-month sides and rollback both states on summary failure", () => {
  const { db, repository } = createTransferStore();
  try {
    const confirmed = [
      add(repository, "monthly:a", "2026-01-31", -100, "confirm outgoing"),
      add(repository, "monthly:b", "2026-02-01", 100, "confirm incoming"),
    ];
    repository.rebuildMonthlySummariesForMonths(["2026-02", "2026-01", "2026-02"], new Date("2026-02-02T00:00:00.000Z"));
    assert.equal(detectTransferCandidates(repository), 1);
    repository.decideTransfer(confirmed[0], "confirmed", new Date("2026-02-03T00:00:00.000Z"));
    assert.deepEqual(transferStates(db, confirmed), ["confirmed", "confirmed"]);
    assert.equal(count(db, "monthly_summaries"), 0);

    const rejected = [
      add(repository, "monthly:a", "2026-03-31", -200, "reject outgoing"),
      add(repository, "monthly:b", "2026-04-01", 200, "reject incoming"),
    ];
    repository.rebuildMonthlySummariesForMonths(["2026-03", "2026-04"]);
    db.prepare("UPDATE monthly_summaries SET total_income = 999, total_expense = -999 WHERE year_month IN ('2026-03','2026-04')").run();
    assert.equal(detectTransferCandidates(repository), 1);
    repository.decideTransfer(rejected[1], "rejected", new Date("2026-04-02T00:00:00.000Z"));
    assert.deepEqual(transferStates(db, rejected), ["rejected", "rejected"]);
    assert.deepEqual(db.prepare(`
      SELECT year_month yearMonth, total_income totalIncome, total_expense totalExpense
      FROM monthly_summaries WHERE year_month IN ('2026-03','2026-04') ORDER BY year_month
    `).all(), [
      { yearMonth: "2026-03", totalIncome: 0, totalExpense: -200 },
      { yearMonth: "2026-04", totalIncome: 200, totalExpense: 0 },
    ]);

    const rollback = [
      add(repository, "monthly:a", "2026-05-31", -300, "rollback outgoing"),
      add(repository, "monthly:b", "2026-06-01", 300, "rollback incoming"),
    ];
    repository.rebuildMonthlySummariesForMonths(["2026-05", "2026-06"]);
    assert.equal(detectTransferCandidates(repository), 1);
    const before = db.prepare("SELECT * FROM monthly_summaries ORDER BY year_month, currency").all();
    db.exec(`
      CREATE TRIGGER reject_transfer_summary BEFORE DELETE ON monthly_summaries
      WHEN OLD.year_month = '2026-05'
      BEGIN SELECT RAISE(ABORT, 'synthetic transfer summary failure'); END
    `);
    assert.throws(() => repository.decideTransfer(rollback[0], "confirmed"), /synthetic transfer summary failure/);
    assert.deepEqual(transferStates(db, rollback), ["candidate", "candidate"]);
    assert.deepEqual(db.prepare("SELECT * FROM monthly_summaries ORDER BY year_month, currency").all(), before);
  } finally {
    db.close();
  }
});

test("import and transfer CLI refresh all exports, while export failure retains committed Store state", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-monthly-cli-"));
  const source = path.join(directory, "source.csv");
  fs.writeFileSync(source, "date,content,amount,account_name\n2025-01-01,coffee,-100,Bank\n");
  const databasePath = path.join(directory, "import.db");
  const exportDir = path.join(directory, "exports");
  try {
    const imported = invokeImport(source, databasePath, path.join(directory, "raw"), exportDir);
    assert.equal(imported.status, 0, imported.stderr);
    const payload = JSON.parse(imported.stdout) as { exports: unknown[] };
    assert.equal(payload.exports.length, 18);
    const importedDb = openDatabase(databasePath, true);
    try {
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(exportDir, "transactions.json"), "utf8")), new Repository(importedDb).exportRows("transactions"));
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(exportDir, "monthly_summaries.json"), "utf8")), new Repository(importedDb).exportRows("monthly_summaries"));
    } finally {
      importedDb.close();
    }

    const transferPath = path.join(directory, "transfer.db");
    const transferExports = path.join(directory, "transfer-exports");
    const setup = createTransferStore(transferPath);
    add(setup.repository, "monthly:a", "2026-01-31", -700, "CLI outgoing");
    add(setup.repository, "monthly:b", "2026-02-01", 700, "CLI incoming");
    setup.db.close();
    const listing = JSON.parse(invokeTransfers([], transferPath, transferExports).stdout) as { candidates: Array<{ id: string }>; exports: unknown[] };
    assert.equal(listing.exports.length, 18);
    const decided = invokeTransfers(["--confirm", listing.candidates[0].id], transferPath, transferExports);
    assert.equal(decided.status, 0, decided.stderr);
    assert.equal((JSON.parse(decided.stdout) as { exports: unknown[] }).exports.length, 18);
    const transferDb = openDatabase(transferPath, true);
    try {
      const repository = new Repository(transferDb);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(transferExports, "transactions.json"), "utf8")), repository.exportRows("transactions"));
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(transferExports, "monthly_summaries.json"), "utf8")), repository.exportRows("monthly_summaries"));
    } finally {
      transferDb.close();
    }

    const failedPath = path.join(directory, "failed-import.db");
    const failedExports = path.join(directory, "failed-exports");
    fs.mkdirSync(path.join(failedExports, "institutions.json"), { recursive: true });
    const failed = invokeImport(source, failedPath, path.join(directory, "failed-raw"), failedExports);
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stderr, "");
    const failedPayload = JSON.parse(failed.stdout);
    assert.equal(failedPayload.exportError, "export generation failed");
    assert.equal(failedPayload.transactions, 1);
    const committed = openDatabase(failedPath, true);
    assert.equal(count(committed, "transactions"), 1);
    assert.equal(count(committed, "monthly_summaries"), 1);
    committed.close();

    const failedTransferPath = path.join(directory, "failed-transfer.db");
    const failedTransferExports = path.join(directory, "failed-transfer-exports");
    const failedTransferSetup = createTransferStore(failedTransferPath);
    const failedTransferIds = [
      add(failedTransferSetup.repository, "monthly:a", "2026-05-31", -800, "failed export outgoing"),
      add(failedTransferSetup.repository, "monthly:b", "2026-06-01", 800, "failed export incoming"),
    ];
    failedTransferSetup.db.close();
    fs.mkdirSync(path.join(failedTransferExports, "institutions.json"), { recursive: true });
    const failedTransferListingResult = invokeTransfers([], failedTransferPath, failedTransferExports);
    assert.notEqual(failedTransferListingResult.status, 0);
    assert.equal(failedTransferListingResult.stderr, "");
    const failedTransferListing = JSON.parse(failedTransferListingResult.stdout) as { candidates: Array<{ id: string }>; exportError: string };
    assert.equal(failedTransferListing.exportError, "export generation failed");
    const candidateStore = openDatabase(failedTransferPath, true);
    assert.deepEqual(transferStates(candidateStore, failedTransferIds), ["candidate", "candidate"]);
    candidateStore.close();
    const failedTransfer = invokeTransfers(["--confirm", failedTransferListing.candidates[0].id], failedTransferPath, failedTransferExports);
    assert.notEqual(failedTransfer.status, 0);
    assert.equal(failedTransfer.stderr, "");
    assert.equal(JSON.parse(failedTransfer.stdout).exportError, "export generation failed");
    const committedTransfer = openDatabase(failedTransferPath, true);
    assert.deepEqual(transferStates(committedTransfer, failedTransferIds), ["confirmed", "confirmed"]);
    committedTransfer.close();
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
