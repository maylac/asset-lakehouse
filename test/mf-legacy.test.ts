import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import iconv from "iconv-lite";
import { runDoctor } from "../src/doctor.js";
import { importLegacyDatabase, importMfCsv, type MfLegacyImportOptions } from "../src/ingest/mf-legacy.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const tsx = path.join(root, "node_modules", ".bin", "tsx");
const importOptions = (rawRoot: string): MfLegacyImportOptions => ({
  rawRoot,
  date: "2026-07-13",
  now: new Date("2026-07-13T03:00:00.000Z"),
});

function fileHash(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function count(db: Database.Database, table: string): number {
  return (db.prepare(`SELECT COUNT(*) count FROM ${table}`).get() as { count: number }).count;
}

function createLegacyDatabase(file: string, includeId = true): Database.Database {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("wal_autocheckpoint = 0");
  db.exec(`
    CREATE TABLE transactions (${includeId ? "id INTEGER PRIMARY KEY," : ""}date TEXT,content TEXT,amount INTEGER,category_large TEXT,category_medium TEXT,account_name TEXT,memo TEXT);
    CREATE TABLE assets (date TEXT,asset_type TEXT,name TEXT,amount INTEGER);
    CREATE TABLE portfolios (name TEXT);
    CREATE TABLE accounts (name TEXT);
    CREATE TABLE monthly_summaries (year_month TEXT);
  `);
  const transactionValues = includeId ? "(date,content,amount,category_large,category_medium,account_name,memo)" : "";
  const insertTransaction = db.prepare(`INSERT INTO transactions ${transactionValues} VALUES (?,?,?,?,?,?,?)`);
  insertTransaction.run("2025-01-01", "same transaction", -100, "食費", "外食", "Bank", "same memo");
  insertTransaction.run("2025-01-01", "same transaction", -100, "食費", "外食", "Bank", "same memo");
  const insertAsset = db.prepare("INSERT INTO assets VALUES (?,?,?,?)");
  insertAsset.run("2025-01-01", "預金", "Bank A", 5000);
  insertAsset.run("2025-01-01", "預金", "Bank B", 7000);
  db.exec("INSERT INTO portfolios VALUES ('must-not-import'); INSERT INTO accounts VALUES ('must-not-import'); INSERT INTO monthly_summaries VALUES ('2025-01')");
  return db;
}

test("WAL-consistent DB snapshot preserves duplicate transactions and stable type+name assets without changing the source", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-wal-"));
  const sourcePath = path.join(directory, "moneyforward.db");
  const rawRoot = path.join(directory, "raw");
  const targetPath = path.join(directory, "target.db");
  const source = createLegacyDatabase(sourcePath);
  const walPath = `${sourcePath}-wal`;
  const sourceHash = fileHash(sourcePath);
  const walHash = fileHash(walPath);
  const target = openDatabase(targetPath);
  const repository = new Repository(target);
  try {
    const first = importLegacyDatabase(sourcePath, repository, importOptions(rawRoot));
    const second = importLegacyDatabase(sourcePath, repository, importOptions(rawRoot));
    assert.deepEqual(second, first);
    assert.match(first.rawRef, /^mf-legacy\/2026-07-13\/[a-f0-9]{64}\.db$/);
    assert.equal(path.isAbsolute(first.rawRef), false);
    assert.equal(fileHash(sourcePath), sourceHash);
    assert.equal(fileHash(walPath), walHash);
    assert.equal(count(target, "transactions"), 2);
    assert.equal(count(target, "balance_snapshots"), 2);
    assert.equal(count(target, "accounts"), 3);
    assert.equal(count(target, "positions"), 0);
    assert.equal(count(target, "monthly_summaries"), 1);
    assert.deepEqual(target.prepare(`
      SELECT year_month yearMonth, currency, total_income totalIncome, total_expense totalExpense
      FROM monthly_summaries
    `).get(), { yearMonth: "2025-01", currency: "JPY", totalIncome: 0, totalExpense: -200 });

    const duplicateIds = target.prepare("SELECT id,content,raw_ref rawRef FROM transactions ORDER BY id").all() as Array<{ id: string; content: string; rawRef: string }>;
    assert.equal(new Set(duplicateIds.map((row) => row.id)).size, 2);
    assert.ok(duplicateIds.every((row) => row.content === "same transaction" && row.rawRef === first.rawRef));
    const assets = target.prepare("SELECT id,name,account_type accountType FROM accounts WHERE id LIKE 'mf-legacy:asset:v2:%' ORDER BY name").all();
    assert.deepEqual(assets, [
      { id: (assets[0] as { id: string }).id, name: "Bank A", accountType: "bank" },
      { id: (assets[1] as { id: string }).id, name: "Bank B", accountType: "bank" },
    ]);
    assert.notEqual((assets[0] as { id: string }).id, (assets[1] as { id: string }).id);

    const archivedPath = path.join(rawRoot, ...first.rawRef.split("/"));
    assert.equal(fileHash(archivedPath), first.sha256);
    const archived = new Database(archivedPath, { readonly: true, fileMustExist: true });
    assert.equal(count(archived, "transactions"), 2);
    assert.equal(count(archived, "assets"), 2);
    archived.close();
  } finally {
    target.close();
    source.close();
  }
  const diagnosis = runDoctor(targetPath, rawRoot);
  assert.equal(diagnosis.status, "healthy");
  assert.deepEqual(diagnosis.issues, []);
  assert.deepEqual(diagnosis.rawReferences, {
    status: "ok", referenced: 1, valid: 1, absolute: 0, escape: 0, outsideRoot: 0, missing: 0,
  });
  fs.rmSync(directory, { recursive: true, force: true });
});

test("RFC4180 CSV imports exact UTF-8 BOM and cp932 bytes with canonical ordinals", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-csv-"));
  const rawRoot = path.join(directory, "raw");
  const databasePath = path.join(directory, "target.db");
  const utf8Path = path.join(directory, "utf8.csv");
  const record = '2025-01-03,"Cafe, ""Blue""\nsecond line","-1,200",食費,外食,Bank,"memo, ""quoted"""';
  const utf8Bytes = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(`date,content,amount,category_large,category_medium,account_name,memo\r\n${record}\r\n${record}\r\n`),
  ]);
  fs.writeFileSync(utf8Path, utf8Bytes);
  const cp932Path = path.join(directory, "cp932.csv");
  const cp932Bytes = iconv.encode("date,content,amount,category_large,category_medium,account_name,memo\r\n2025-01-04,電車,-300,交通費,鉄道,Bank,往復\r\n", "cp932");
  fs.writeFileSync(cp932Path, cp932Bytes);
  const db = openDatabase(databasePath);
  const repository = new Repository(db);
  try {
    const utf8 = importMfCsv(utf8Path, repository, importOptions(rawRoot));
    const cp932 = importMfCsv(cp932Path, repository, importOptions(rawRoot));
    assert.deepEqual(importMfCsv(utf8Path, repository, importOptions(rawRoot)), utf8);
    assert.deepEqual(importMfCsv(cp932Path, repository, importOptions(rawRoot)), cp932);
    assert.deepEqual(fs.readFileSync(path.join(rawRoot, ...utf8.rawRef.split("/"))), utf8Bytes);
    assert.deepEqual(fs.readFileSync(path.join(rawRoot, ...cp932.rawRef.split("/"))), cp932Bytes);
    assert.equal(count(db, "transactions"), 3);
    const rows = db.prepare("SELECT content,amount,memo FROM transactions ORDER BY date,id").all();
    assert.equal(rows.filter((row) => (row as { content: string }).content === 'Cafe, "Blue"\nsecond line').length, 2);
    assert.ok(rows.some((row) => (row as { content: string }).content === "電車"));
    assert.ok(rows.some((row) => (row as { amount: number }).amount === -1200 && (row as { memo: string }).memo === 'memo, "quoted"'));
  } finally {
    db.close();
  }
  assert.equal(runDoctor(databasePath, rawRoot).status, "healthy");
  fs.rmSync(directory, { recursive: true, force: true });
});

test("an injected target failure rolls back all imported financial and institution state", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-rollback-"));
  const rawRoot = path.join(directory, "raw");
  const sourcePath = path.join(directory, "rollback.csv");
  const source = Buffer.from("date,content,amount,account_name\n2025-01-01,first,-1,Bank\n2025-01-02,FAIL,-2,Bank\n");
  fs.writeFileSync(sourcePath, source);
  const sourceHash = fileHash(sourcePath);
  const db = openDatabase(path.join(directory, "target.db"));
  db.exec("CREATE TRIGGER fail_mf_import BEFORE INSERT ON transactions WHEN NEW.content = 'FAIL' BEGIN SELECT RAISE(ABORT, 'injected'); END");
  const repository = new Repository(db);
  assert.throws(() => importMfCsv(sourcePath, repository, importOptions(rawRoot)), /injected/);
  assert.equal(count(db, "institutions"), 0);
  assert.equal(count(db, "accounts"), 0);
  assert.equal(count(db, "transactions"), 0);
  assert.equal(fileHash(sourcePath), sourceHash);
  const archived = fs.readdirSync(path.join(rawRoot, "mf-legacy", "2026-07-13"));
  assert.equal(archived.length, 1);
  assert.deepEqual(fs.readFileSync(path.join(rawRoot, "mf-legacy", "2026-07-13", archived[0])), source);
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("tampered content-addressed raw is rejected without overwrite or target writes", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-tamper-"));
  const rawRoot = path.join(directory, "raw");
  const sourcePath = path.join(directory, "source.csv");
  fs.writeFileSync(sourcePath, "date,content,amount,account_name\n2025-01-01,coffee,-100,Bank\n");
  const firstDb = openDatabase(path.join(directory, "first.db"));
  const first = importMfCsv(sourcePath, new Repository(firstDb), importOptions(rawRoot));
  firstDb.close();
  const archivedPath = path.join(rawRoot, ...first.rawRef.split("/"));
  const tampered = Buffer.alloc(fs.statSync(archivedPath).size, 0x78);
  fs.writeFileSync(archivedPath, tampered);

  const secondDb = openDatabase(path.join(directory, "second.db"));
  assert.throws(
    () => importMfCsv(sourcePath, new Repository(secondDb), importOptions(rawRoot)),
    /raw archive integrity check failed/,
  );
  assert.equal(count(secondDb, "institutions"), 0);
  assert.equal(count(secondDb, "accounts"), 0);
  assert.equal(count(secondDb, "transactions"), 0);
  assert.deepEqual(fs.readFileSync(archivedPath), tampered);
  secondDb.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("post-publication pathname replacement cannot change the private parse snapshot", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-replace-"));
  const rawRoot = path.join(directory, "raw");
  const sourcePath = path.join(directory, "source.csv");
  const replacementPath = path.join(directory, "replacement.csv");
  fs.writeFileSync(sourcePath, "date,content,amount,account_name\n2025-01-01,expected,-100,Bank\n");
  fs.writeFileSync(replacementPath, "date,content,amount,account_name\n2025-01-01,substituted,-999,Bank\n");
  const db = openDatabase(path.join(directory, "target.db"));
  const originalLink = fs.linkSync;
  let publishedPath = "";
  (fs as { linkSync: typeof fs.linkSync }).linkSync = (existingPath, newPath) => {
    originalLink(existingPath, newPath);
    publishedPath = newPath.toString();
    fs.unlinkSync(newPath);
    fs.symlinkSync(replacementPath, newPath);
  };
  try {
    assert.throws(
      () => importMfCsv(sourcePath, new Repository(db), importOptions(rawRoot)),
      /mf-legacy raw archive integrity check failed/,
    );
  } finally {
    (fs as { linkSync: typeof fs.linkSync }).linkSync = originalLink;
  }
  assert.equal(count(db, "institutions"), 0);
  assert.equal(count(db, "accounts"), 0);
  assert.equal(count(db, "transactions"), 0);
  assert.equal(fs.lstatSync(publishedPath).isSymbolicLink(), true);
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("a raw connector symlink outside the configured root is rejected before publication", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-raw-symlink-"));
  const rawRoot = path.join(directory, "raw");
  const outside = path.join(directory, "outside");
  fs.mkdirSync(rawRoot);
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(rawRoot, "mf-legacy"));
  const sourcePath = path.join(directory, "source.csv");
  fs.writeFileSync(sourcePath, "date,content,amount\n2025-01-01,coffee,-100\n");
  const db = openDatabase(path.join(directory, "target.db"));
  assert.throws(
    () => importMfCsv(sourcePath, new Repository(db), importOptions(rawRoot)),
    /invalid mf-legacy raw archive root/,
  );
  assert.equal(fs.readdirSync(outside).length, 0);
  assert.equal(count(db, "institutions"), 0);
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("old collapsed TASK-4 asset accounts fail loudly before corrected writes can double-count", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-legacy-layout-"));
  const sourcePath = path.join(directory, "source.db");
  createLegacyDatabase(sourcePath, false).close();
  const db = openDatabase(path.join(directory, "target.db"));
  const repository = new Repository(db);
  repository.upsertInstitution("mf-legacy", "MoneyForward legacy", "manual-import");
  repository.upsertAccount("mf-legacy:asset:預金", "mf-legacy", "預金", "other", "JPY");
  repository.upsertBalance({
    accountId: "mf-legacy:asset:預金", date: "2025-01-01", amount: 12000,
    sourceConnector: "mf-legacy", fetchedAt: "2025-01-01T00:00:00.000Z", rawRef: "legacy.db",
  });
  assert.throws(
    () => importLegacyDatabase(sourcePath, repository, importOptions(path.join(directory, "raw"))),
    /legacy mf asset layout requires manual repair/,
  );
  assert.equal(count(db, "institutions"), 1);
  assert.equal(count(db, "accounts"), 1);
  assert.equal(count(db, "balance_snapshots"), 1);
  assert.equal(count(db, "transactions"), 0);
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("old TASK-4 transaction ids fail loudly for CSV-only stores before duplicate writes", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-old-transaction-"));
  const sourcePath = path.join(directory, "source.csv");
  fs.writeFileSync(sourcePath, "date,content,amount,category_large,category_medium,memo\n2025-01-01,coffee,-100,食費,外食,memo\n");
  const db = openDatabase(path.join(directory, "target.db"));
  const repository = new Repository(db);
  repository.upsertInstitution("mf-legacy", "MoneyForward legacy", "manual-import");
  repository.upsertAccount("mf-legacy:csv", "mf-legacy", "MoneyForward CSV", "other", "JPY");
  repository.upsertTransaction({
    accountId: "mf-legacy:csv", date: "2025-01-01", content: "coffee", amount: -100,
    currency: "JPY", categoryLarge: "食費", categoryMedium: "外食", memo: "memo",
    sourceConnector: "mf-legacy", fetchedAt: "2025-01-01T00:00:00.000Z", rawRef: sourcePath,
  });
  assert.throws(
    () => importMfCsv(sourcePath, repository, importOptions(path.join(directory, "raw"))),
    /legacy mf transaction layout requires manual repair/,
  );
  assert.equal(count(db, "institutions"), 1);
  assert.equal(count(db, "accounts"), 1);
  assert.equal(count(db, "transactions"), 1);
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("source-id reuse is idempotent only when every normalized transaction field matches", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-lineage-"));
  const createSource = (file: string, content: string) => {
    const source = new Database(file);
    source.exec("CREATE TABLE transactions (id INTEGER PRIMARY KEY,date TEXT,content TEXT,amount INTEGER,category_large TEXT,category_medium TEXT,account_name TEXT,memo TEXT); CREATE TABLE assets (date TEXT,asset_type TEXT,name TEXT,amount INTEGER)");
    source.prepare("INSERT INTO transactions VALUES (1,?,?,?,?,?,?,?)")
      .run("2025-01-01", content, -100, "食費", "外食", "Bank", "memo");
    source.close();
  };
  const firstPath = path.join(directory, "first.db");
  const samePath = path.join(directory, "same.db");
  const conflictingPath = path.join(directory, "conflicting.db");
  createSource(firstPath, "first lineage");
  createSource(samePath, "first lineage");
  createSource(conflictingPath, "second lineage");
  const db = openDatabase(path.join(directory, "target.db"));
  const repository = new Repository(db);
  const rawRoot = path.join(directory, "raw");
  importLegacyDatabase(firstPath, repository, importOptions(rawRoot));
  importLegacyDatabase(samePath, repository, importOptions(rawRoot));
  assert.equal(count(db, "transactions"), 1);
  assert.throws(
    () => importLegacyDatabase(conflictingPath, repository, importOptions(rawRoot)),
    /mf-legacy transaction identity conflict/,
  );
  assert.deepEqual(db.prepare("SELECT content,amount FROM transactions").all(), [
    { content: "first lineage", amount: -100 },
  ]);
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("conflicting repeated source ids inside one DB batch roll back the entire import", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-batch-id-"));
  const sourcePath = path.join(directory, "source.db");
  const source = new Database(sourcePath);
  source.exec("CREATE TABLE transactions (id INTEGER,date TEXT,content TEXT,amount INTEGER); CREATE TABLE assets (date TEXT,asset_type TEXT,name TEXT,amount INTEGER)");
  source.prepare("INSERT INTO transactions VALUES (1,?,?,?)").run("2025-01-01", "first", -100);
  source.prepare("INSERT INTO transactions VALUES (1,?,?,?)").run("2025-01-01", "conflict", -200);
  source.close();
  const db = openDatabase(path.join(directory, "target.db"));
  assert.throws(
    () => importLegacyDatabase(sourcePath, new Repository(db), importOptions(path.join(directory, "raw"))),
    /mf-legacy transaction identity conflict/,
  );
  assert.equal(count(db, "institutions"), 0);
  assert.equal(count(db, "accounts"), 0);
  assert.equal(count(db, "transactions"), 0);
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("duplicate asset snapshots and corrupt source DBs fail before target writes and leave no plaintext temp", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-invalid-db-"));
  const rawRoot = path.join(directory, "raw");
  const duplicatePath = path.join(directory, "duplicate.db");
  const source = createLegacyDatabase(duplicatePath);
  source.prepare("INSERT INTO assets VALUES (?,?,?,?)").run("2025-01-01", "預金", "Bank A", 9999);
  source.close();
  const db = openDatabase(path.join(directory, "target.db"));
  assert.throws(
    () => importLegacyDatabase(duplicatePath, new Repository(db), importOptions(rawRoot)),
    /duplicate mf-legacy asset snapshot/,
  );
  assert.equal(count(db, "institutions"), 0);
  assert.equal(count(db, "accounts"), 0);
  assert.equal(count(db, "transactions"), 0);
  db.close();

  const corruptPath = path.join(directory, "corrupt.db");
  fs.writeFileSync(corruptPath, "not a sqlite database");
  const corruptTarget = openDatabase(path.join(directory, "corrupt-target.db"));
  assert.throws(() => importLegacyDatabase(
    corruptPath,
    new Repository(corruptTarget),
    importOptions(rawRoot),
  ));
  corruptTarget.close();
  const archiveDirectory = path.join(rawRoot, "mf-legacy", "2026-07-13");
  assert.equal(fs.readdirSync(archiveDirectory).some((name) => name.startsWith(".snapshot-")), false);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("import CLI emits a fixed safe failure without source paths or internal details", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mf-cli-"));
  const secretPath = path.join(directory, "credential-private-source.csv");
  const result = spawnSync(tsx, [path.join(root, "src", "cli.ts"), "import", secretPath, "--institution", "mf-legacy", "--json"], {
    cwd: root,
    env: {
      ...process.env,
      ALH_DB: path.join(directory, "target.db"),
      ALH_RAW_DIR: path.join(directory, "raw"),
    },
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    command: "import", status: "failed", error: "mf-legacy import failed",
  });
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /credential-private-source|ENOENT/);
  fs.rmSync(directory, { recursive: true, force: true });
});
