import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { generateExports, EXPORT_TABLES } from "../src/store/export.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const tsx = path.join(root, "node_modules", ".bin", "tsx");
const provenance = { sourceConnector: "fixture", fetchedAt: "2026-07-13T00:00:00Z", rawRef: "fixture.json" };

function createFixture(directory: string): { databasePath: string; repository: Repository; close: () => void } {
  const databasePath = path.join(directory, "store.db");
  const db = openDatabase(databasePath);
  const repository = new Repository(db);
  repository.upsertInstitution("z-fixture", "Quoted, \"name\"\nnext line", "manual-import");
  repository.upsertInstitution("a-fixture", "First", "manual-import");
  repository.upsertAccount("fixture:bank", "z-fixture", "Bank", "bank", "JPY");
  repository.upsertBalance({ accountId: "fixture:bank", date: "2026-02-02", amount: 200, ...provenance });
  repository.upsertBalance({ accountId: "fixture:bank", date: "2026-02-01", amount: 100, ...provenance });
  repository.upsertTransaction({
    accountId: "fixture:bank", date: "2026-02-01", content: "Comma, quote \" and\nnewline", amount: -50,
    currency: "JPY", memo: "", ...provenance,
  });
  repository.upsertPosition({
    accountId: "fixture:bank", date: "2026-02-02", symbol: "FUND", name: "Fund",
    quantity: 2, acquisitionPrice: 80, currency: "JPY", ...provenance,
  });
  repository.upsertPrice({ symbol: "FUND", date: "2026-02-02", price: 100, currency: "JPY" });
  db.prepare(`
    INSERT INTO monthly_summaries (year_month, currency, total_income, total_expense, savings_rate, created_at)
    VALUES ('2026-02', 'USD', 100, -40, NULL, NULL),
           ('2026-02', 'JPY', 1000, -400, NULL, NULL)
  `).run();
  return { databasePath, repository, close: () => db.close() };
}

function cli(
  args: string[],
  options: { cwd: string; databasePath: string; rawRoot?: string; exportDir?: string },
) {
  const env: NodeJS.ProcessEnv = { ...process.env, ALH_DB: options.databasePath };
  if (options.rawRoot) env.ALH_RAW_DIR = options.rawRoot;
  if (options.exportDir) env.ALH_EXPORT_DIR = options.exportDir;
  else delete env.ALH_EXPORT_DIR;
  return spawnSync(tsx, [path.join(root, "src", "cli.ts"), ...args], {
    cwd: options.cwd,
    env,
    encoding: "utf8",
  });
}

test("exports contain every row in deterministic JSON and RFC-compatible CSV", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-export-store-"));
  const exportDir = path.join(directory, "exports");
  const fixture = createFixture(directory);
  try {
    const files = generateExports(fixture.repository, exportDir, ["json", "csv"]);
    assert.equal(EXPORT_TABLES.length, 9);
    assert.equal(files.length, EXPORT_TABLES.length * 2);
    assert.deepEqual(files.map(({ table, format, rows }) => ({ table, format, rows })), EXPORT_TABLES.flatMap((table) => [
      { table, format: "json", rows: table === "price_sources" ? 3 : ["institutions", "balance_snapshots", "monthly_summaries"].includes(table) ? 2 : 1 },
      { table, format: "csv", rows: table === "price_sources" ? 3 : ["institutions", "balance_snapshots", "monthly_summaries"].includes(table) ? 2 : 1 },
    ]));

    const balances = JSON.parse(fs.readFileSync(path.join(exportDir, "balance_snapshots.json"), "utf8"));
    assert.deepEqual(balances.map((row: Record<string, unknown>) => ({ date: row.date, amount: row.amount })), [
      { date: "2026-02-01", amount: 100 },
      { date: "2026-02-02", amount: 200 },
    ]);
    const institutions = JSON.parse(fs.readFileSync(path.join(exportDir, "institutions.json"), "utf8"));
    assert.deepEqual(institutions.map((row: Record<string, unknown>) => row.id), ["a-fixture", "z-fixture"]);

    const institutionCsv = fs.readFileSync(path.join(exportDir, "institutions.csv"), "utf8");
    assert.match(institutionCsv, /"Quoted, ""name""\nnext line"/);
    assert.match(institutionCsv, /manual-import,1,,\r\n/);
    const transactionCsv = fs.readFileSync(path.join(exportDir, "transactions.csv"), "utf8");
    assert.match(transactionCsv.split("\r\n", 1)[0], /amount,currency,category_large/);
    assert.match(transactionCsv, /"Comma, quote "" and\nnewline"/);
    const positionCsv = fs.readFileSync(path.join(exportDir, "positions.csv"), "utf8");
    assert.match(positionCsv.split("\r\n", 1)[0], /acquisition_price,currency,source_connector/);
    const monthlyCsv = fs.readFileSync(path.join(exportDir, "monthly_summaries.csv"), "utf8");
    assert.match(monthlyCsv, /2,2026-02,JPY,1000,-400,,\r\n1,2026-02,USD,100,-40,,\r\n$/);

    const firstContents = new Map(files.map((file) => [path.basename(file.path), fs.readFileSync(file.path)]));
    const regenerated = generateExports(fixture.repository, exportDir, ["json", "csv"]);
    for (const file of regenerated) assert.deepEqual(fs.readFileSync(file.path), firstContents.get(path.basename(file.path)));

    const target = path.join(exportDir, "transactions.json");
    const targetBeforeFailure = fs.readFileSync(target);
    const renameSync = fs.renameSync;
    try {
      fs.renameSync = (() => { throw new Error("fixture rename failure"); }) as typeof fs.renameSync;
      assert.throws(() => generateExports(fixture.repository, exportDir, ["json"], "transactions"), /fixture rename failure/);
    } finally {
      fs.renameSync = renameSync;
    }
    assert.deepEqual(fs.readFileSync(target), targetBeforeFailure);
    assert.deepEqual(fs.readdirSync(exportDir).filter((file) => file.endsWith(".tmp")), []);
  } finally {
    fixture.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("alh export supports all tables, one table, default directory, and fail-loud validation", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-export-cli-"));
  const fixture = createFixture(directory);
  fixture.close();
  try {
    const all = cli(["export", "--format", "json", "--json"], { cwd: directory, databasePath: fixture.databasePath });
    assert.equal(all.status, 0, all.stderr);
    const result = JSON.parse(all.stdout) as { command: string; format: string; files: Array<{ table: string; path: string; rows: number }> };
    assert.equal(result.command, "export");
    assert.equal(result.format, "json");
    assert.deepEqual(result.files.map((file) => file.table), EXPORT_TABLES);
    for (const file of result.files) {
      assert.equal(fs.realpathSync(path.dirname(file.path)), fs.realpathSync(path.join(directory, "exports")), JSON.stringify(file));
      assert.ok(file.rows >= 1, JSON.stringify(file));
    }

    const exportDir = path.join(directory, "selected");
    const selected = cli(["export", "--format", "csv", "--table", "balance_snapshots", "--json"], {
      cwd: directory, databasePath: fixture.databasePath, exportDir,
    });
    assert.equal(selected.status, 0, selected.stderr);
    assert.deepEqual(JSON.parse(selected.stdout).files, [{
      table: "balance_snapshots", format: "csv", path: path.join(exportDir, "balance_snapshots.csv"), rows: 2,
    }]);
    assert.deepEqual(fs.readdirSync(exportDir), ["balance_snapshots.csv"]);

    for (const args of [
      ["export", "--format", "yaml", "--json"],
      ["export", "--format", "json", "--table", "sqlite_master", "--json"],
    ]) {
      const invalid = cli(args, { cwd: directory, databasePath: fixture.databasePath, exportDir });
      assert.notEqual(invalid.status, 0);
      assert.equal(typeof JSON.parse(invalid.stderr).error, "string");
    }

    const failedTarget = path.join(exportDir, "transactions.json");
    fs.mkdirSync(failedTarget);
    const failed = cli(["export", "--format", "json", "--table", "transactions", "--json"], {
      cwd: directory, databasePath: fixture.databasePath, exportDir,
    });
    assert.notEqual(failed.status, 0);
    assert.equal(fs.statSync(failedTarget).isDirectory(), true);
    assert.deepEqual(fs.readdirSync(exportDir).filter((file) => file.endsWith(".tmp")), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("full and parse-only sync regenerate both formats while fetch-only and skip do not", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-export-sync-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  const exportDir = path.join(directory, "exports");
  const invoke = (args: string[]) => cli(args, { cwd: root, databasePath, rawRoot, exportDir });
  try {
    const full = invoke(["sync", "fixture-securities", "--json"]);
    assert.equal(full.status, 0, full.stderr);
    assert.equal(JSON.parse(full.stdout).exports.length, EXPORT_TABLES.length * 2);
    const marker = path.join(exportDir, "balance_snapshots.json");
    assert.equal(fs.existsSync(marker), true);

    const oldTime = new Date("2000-01-01T00:00:00Z");
    fs.utimesSync(marker, oldTime, oldTime);
    const fetchOnly = invoke(["sync", "fixture-securities", "--fetch-only", "--json"]);
    assert.equal(fetchOnly.status, 0, fetchOnly.stderr);
    assert.equal("exports" in JSON.parse(fetchOnly.stdout), false);
    assert.equal(fs.statSync(marker).mtime.toISOString(), oldTime.toISOString());

    const parseOnly = invoke(["sync", "fixture-securities", "--parse-only", "--json"]);
    assert.equal(parseOnly.status, 0, parseOnly.stderr);
    assert.equal(JSON.parse(parseOnly.stdout).exports.length, EXPORT_TABLES.length * 2);
    assert.notEqual(fs.statSync(marker).mtime.toISOString(), oldTime.toISOString());

    fs.utimesSync(marker, oldTime, oldTime);
    const skipped = invoke(["sync", "fixture-securities", "--scheduled", "--json"]);
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.equal(JSON.parse(skipped.stdout).results[0].status, "skipped");
    assert.equal("exports" in JSON.parse(skipped.stdout), false);
    assert.equal(fs.statSync(marker).mtime.toISOString(), oldTime.toISOString());
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("failed sync exits non-zero before creating exports", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-export-failed-sync-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "missing-raw");
  const exportDir = path.join(directory, "exports");
  try {
    const failed = cli(["sync", "fixture-securities", "--parse-only", "--json"], {
      cwd: root, databasePath, rawRoot, exportDir,
    });
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stderr, "");
    assert.deepEqual(JSON.parse(failed.stdout), {
      command: "sync",
      status: "failed",
      results: [{
        connectorId: "fixture-securities", mode: "parse-only", status: "failed", error: "connector sync failed",
      }],
    });
    assert.equal(fs.existsSync(exportDir), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
