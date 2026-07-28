import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { migrate, openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

test("migration creates every design schema table and repository upserts", () => {
  const db = openDatabase(); const repository = new Repository(db);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row: any) => row.name);
  for (const table of ["institutions", "accounts", "balance_snapshots", "transactions", "positions", "prices", "monthly_summaries"]) assert.ok(tables.includes(table));
  const institutionColumns = db.prepare("PRAGMA table_info(institutions)").all().map((row: any) => row.name);
  assert.equal(institutionColumns.includes("last_attempted_at"), true);
  repository.upsertInstitution("fixture", "Fixture", "manual-import"); repository.upsertAccount("fixture:a", "fixture", "Account");
  const provenance = { sourceConnector: "fixture", fetchedAt: "2026-07-12T00:00:00Z", rawRef: "fixture" };
  repository.upsertBalance({ accountId: "fixture:a", date: "2026-01-01", amount: 100, ...provenance });
  repository.upsertBalance({ accountId: "fixture:a", date: "2026-01-01", amount: 120, ...provenance });
  const originalTransactionId = repository.upsertTransaction({ accountId: "fixture:a", date: "2026-01-01", content: "coffee", amount: -100, currency: "JPY", ...provenance });
  repository.upsertAccount("fixture:a", "fixture", "Account", "other", "USD");
  const correctedTransactionId = repository.upsertTransaction({ accountId: "fixture:a", date: "2026-01-01", content: "coffee", amount: -100, currency: "USD", ...provenance });
  assert.equal(correctedTransactionId, originalTransactionId);
  assert.equal((db.prepare("SELECT COUNT(*) count FROM balance_snapshots").get() as { count: number }).count, 1);
  assert.equal((db.prepare("SELECT amount FROM balance_snapshots").get() as { amount: number }).amount, 120);
  assert.equal((db.prepare("SELECT COUNT(*) count FROM transactions").get() as { count: number }).count, 1);
  assert.equal((db.prepare("SELECT currency FROM transactions").get() as { currency: string }).currency, "USD");
  db.close();
});

test("migration adds last_attempted_at to an existing institutions table", () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE institutions (id TEXT PRIMARY KEY, name TEXT NOT NULL, connector_type TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, last_synced_at TEXT)");
  migrate(db);
  const columns = db.prepare("PRAGMA table_info(institutions)").all().map((row: any) => row.name);
  assert.equal(columns.includes("last_synced_at"), true);
  assert.equal(columns.includes("last_attempted_at"), true);
  db.close();
});

test("migration rebuilds legacy monthly summaries without losing ids, timestamps, or sequence", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE monthly_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, year_month TEXT NOT NULL UNIQUE,
      total_income INTEGER NOT NULL DEFAULT 0, total_expense INTEGER NOT NULL DEFAULT 0,
      savings_rate REAL DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
    );
    INSERT INTO monthly_summaries (id, year_month, total_income, total_expense, savings_rate, created_at)
    VALUES (7, '2025-01', 1000, -400, NULL, '2025-02-01T00:00:00Z');
    INSERT INTO monthly_summaries (id, year_month) VALUES (10, 'deleted');
    DELETE FROM monthly_summaries WHERE id = 10;
  `);

  migrate(db);
  assert.deepEqual(db.prepare("SELECT * FROM monthly_summaries").get(), {
    id: 7, year_month: "2025-01", currency: "JPY", total_income: 1000, total_expense: -400,
    savings_rate: null, created_at: "2025-02-01T00:00:00Z",
  });
  const uniqueColumns = (db.prepare("PRAGMA index_list(monthly_summaries)").all() as Array<{ name: string; unique: number }>)
    .filter((index) => index.unique === 1)
    .map((index) => (db.prepare("SELECT name FROM pragma_index_info(?) ORDER BY seqno").all(index.name) as Array<{ name: string }>).map((column) => column.name));
  assert.deepEqual(uniqueColumns, [["year_month", "currency"]]);
  const usd = db.prepare(`
    INSERT INTO monthly_summaries (year_month, currency, total_income, total_expense)
    VALUES ('2025-01', 'USD', 100, -40)
  `).run();
  assert.equal(Number(usd.lastInsertRowid), 11);
  assert.throws(() => db.prepare("INSERT INTO monthly_summaries (year_month, currency) VALUES ('2025-01', 'JPY')").run(), /UNIQUE/);
  const beforeSecondMigration = db.prepare("SELECT * FROM monthly_summaries ORDER BY id").all();
  migrate(db);
  assert.deepEqual(db.prepare("SELECT * FROM monthly_summaries ORDER BY id").all(), beforeSecondMigration);
  assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
  db.close();
});

test("failed monthly summary rebuild rolls back the original table and rows", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE monthly_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, year_month TEXT NOT NULL,
      currency TEXT, total_income INTEGER NOT NULL DEFAULT 0,
      total_expense INTEGER NOT NULL DEFAULT 0, savings_rate REAL, created_at TEXT
    );
    INSERT INTO monthly_summaries (year_month, currency, total_income) VALUES ('2025-01', 'JPY', 1);
    INSERT INTO monthly_summaries (year_month, currency, total_income) VALUES ('2025-01', 'JPY', 2);
  `);

  assert.throws(() => migrate(db), /UNIQUE constraint failed/);
  assert.equal((db.prepare("SELECT COUNT(*) count FROM monthly_summaries").get() as { count: number }).count, 2);
  assert.equal((db.prepare("SELECT COUNT(*) count FROM sqlite_master WHERE type='table' AND name='monthly_summaries_currency_migration'").get() as { count: number }).count, 0);
  assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
  db.close();
});

test("migration backfills transaction and position currencies from their accounts", () => {
  const db = new Database(":memory:");
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE institutions (id TEXT PRIMARY KEY, name TEXT NOT NULL, connector_type TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, last_synced_at TEXT, last_attempted_at TEXT);
    CREATE TABLE accounts (id TEXT PRIMARY KEY, institution_id TEXT NOT NULL REFERENCES institutions(id), name TEXT NOT NULL, account_type TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'JPY');
    CREATE TABLE transactions (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), date TEXT NOT NULL, content TEXT NOT NULL, amount INTEGER NOT NULL, category_large TEXT NOT NULL DEFAULT '未分類', category_medium TEXT NOT NULL DEFAULT '未分類', transfer_state TEXT NOT NULL DEFAULT 'none', transfer_pair_id TEXT, memo TEXT DEFAULT '', source_connector TEXT NOT NULL, fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL);
    CREATE TABLE positions (account_id TEXT NOT NULL REFERENCES accounts(id), date TEXT NOT NULL, symbol TEXT NOT NULL, name TEXT NOT NULL, quantity REAL NOT NULL, acquisition_price INTEGER NOT NULL, source_connector TEXT NOT NULL, fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL, PRIMARY KEY (account_id, date, symbol));
    INSERT INTO institutions (id, name, connector_type) VALUES ('legacy', 'Legacy', 'manual-import');
    INSERT INTO accounts (id, institution_id, name, account_type, currency) VALUES ('legacy:usd', 'legacy', 'USD', 'bank', 'USD');
    INSERT INTO transactions (id, account_id, date, content, amount, source_connector, fetched_at, raw_ref) VALUES ('tx', 'legacy:usd', '2025-01-01', 'legacy', 100, 'legacy', '2025-01-01', 'legacy');
    INSERT INTO positions (account_id, date, symbol, name, quantity, acquisition_price, source_connector, fetched_at, raw_ref) VALUES ('legacy:usd', '2025-01-01', 'USD-ASSET', 'Asset', 1, 100, 'legacy', '2025-01-01', 'legacy');
  `);

  migrate(db);
  assert.equal((db.prepare("SELECT currency FROM transactions").get() as { currency: string }).currency, "USD");
  assert.equal((db.prepare("SELECT currency FROM positions").get() as { currency: string }).currency, "USD");
  migrate(db);
  assert.equal((db.prepare("SELECT currency FROM transactions").get() as { currency: string }).currency, "USD");
  db.close();
});

test("instrument price migration preserves legacy JPY and USD meanings and is idempotent", () => {
  const db = new Database(":memory:");
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE institutions (id TEXT PRIMARY KEY, name TEXT NOT NULL, connector_type TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, last_synced_at TEXT, last_attempted_at TEXT);
    CREATE TABLE accounts (id TEXT PRIMARY KEY, institution_id TEXT NOT NULL REFERENCES institutions(id), name TEXT NOT NULL, account_type TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'JPY');
    CREATE TABLE positions (account_id TEXT NOT NULL REFERENCES accounts(id), date TEXT NOT NULL, symbol TEXT NOT NULL, name TEXT NOT NULL, quantity REAL NOT NULL, acquisition_price INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'JPY', source_connector TEXT NOT NULL, fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL, PRIMARY KEY (account_id, date, symbol));
    CREATE TABLE prices (symbol TEXT NOT NULL, date TEXT NOT NULL, price INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'JPY', dividend_per_share REAL, PRIMARY KEY (symbol, date));
    INSERT INTO institutions (id,name,connector_type) VALUES ('legacy','Legacy','manual-import');
    INSERT INTO accounts (id,institution_id,name,account_type,currency) VALUES
      ('jpy','legacy','JPY','securities','JPY'), ('usd','legacy','USD','securities','USD');
    INSERT INTO positions VALUES
      ('jpy','2026-07-01','7203.T','Toyota',1,1900,'JPY','legacy','2026-07-01T00:00:00Z','jpy.csv'),
      ('usd','2026-07-01','AAPL','Apple',1,1200,'USD','legacy','2026-07-01T00:00:00Z','usd.csv');
    INSERT INTO prices VALUES
      ('7203.T','2026-07-01',1977,'JPY',NULL), ('AAPL','2026-07-01',1234,'USD',NULL);
  `);

  migrate(db);
  assert.deepEqual(db.prepare("SELECT instrument_id instrumentId, symbol FROM positions ORDER BY symbol").all(), [
    { instrumentId: "jp-sicc:72030", symbol: "7203.T" },
    { instrumentId: "us-ticker:AAPL", symbol: "AAPL" },
  ]);
  assert.deepEqual(db.prepare("SELECT symbol,price,price_scale priceScale,source_connector source,fetched_at fetchedAt,raw_ref rawRef FROM prices ORDER BY symbol").all(), [
    { symbol: "7203.T", price: 1977, priceScale: 0, source: "legacy-unattributed", fetchedAt: null, rawRef: null },
    { symbol: "AAPL", price: 1234, priceScale: 2, source: "legacy-unattributed", fetchedAt: null, rawRef: null },
  ]);
  const snapshot = JSON.stringify({
    instruments: db.prepare("SELECT * FROM instruments ORDER BY id").all(),
    sources: db.prepare("SELECT * FROM price_sources ORDER BY id").all(),
    positions: db.prepare("SELECT * FROM positions ORDER BY account_id").all(),
    prices: db.prepare("SELECT * FROM prices ORDER BY instrument_id").all(),
  });
  migrate(db);
  assert.equal(JSON.stringify({
    instruments: db.prepare("SELECT * FROM instruments ORDER BY id").all(),
    sources: db.prepare("SELECT * FROM price_sources ORDER BY id").all(),
    positions: db.prepare("SELECT * FROM positions ORDER BY account_id").all(),
    prices: db.prepare("SELECT * FROM prices ORDER BY instrument_id").all(),
  }), snapshot);
  assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
  db.close();
});

test("instrument migration failure rolls back legacy financial tables", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE institutions (id TEXT PRIMARY KEY, name TEXT NOT NULL, connector_type TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, last_synced_at TEXT, last_attempted_at TEXT);
    CREATE TABLE accounts (id TEXT PRIMARY KEY, institution_id TEXT NOT NULL REFERENCES institutions(id), name TEXT NOT NULL, account_type TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'JPY');
    CREATE TABLE positions (account_id TEXT NOT NULL REFERENCES accounts(id), date TEXT NOT NULL, symbol TEXT NOT NULL, name TEXT NOT NULL, quantity REAL NOT NULL, acquisition_price INTEGER NOT NULL, currency TEXT NOT NULL, source_connector TEXT NOT NULL, fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL, PRIMARY KEY (account_id,date,symbol));
    CREATE TABLE prices (symbol TEXT NOT NULL, date TEXT NOT NULL, price INTEGER NOT NULL, currency TEXT NOT NULL, dividend_per_share REAL, PRIMARY KEY(symbol,date));
    INSERT INTO institutions (id,name,connector_type) VALUES ('legacy','Legacy','manual-import');
    INSERT INTO accounts (id,institution_id,name,account_type,currency) VALUES ('a','legacy','A','securities','JPY');
    INSERT INTO positions VALUES
      ('a','2026-07-01','7203.T','A',1,1,'JPY','legacy','2026-07-01','a'),
      ('a','2026-07-01','7203','B',1,1,'JPY','legacy','2026-07-01','b');
  `);
  assert.throws(() => migrate(db), /UNIQUE constraint failed/);
  assert.deepEqual((db.prepare("PRAGMA table_info(positions)").all() as Array<{ name: string }>).map((row) => row.name), [
    "account_id", "date", "symbol", "name", "quantity", "acquisition_price", "currency", "source_connector", "fetched_at", "raw_ref",
  ]);
  assert.equal((db.prepare("SELECT COUNT(*) count FROM positions").get() as { count: number }).count, 2);
  assert.equal((db.prepare("SELECT COUNT(*) count FROM sqlite_master WHERE name LIKE '%_migration'").get() as { count: number }).count, 0);
  assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
  db.close();
});

test("domestic holding identity excludes generic symbols and sold positions", () => {
  const db = openDatabase();
  const repository = new Repository(db);
  repository.upsertInstitution("fixture", "Fixture", "manual-import");
  repository.upsertAccount("a", "fixture", "A", "securities", "JPY");
  const provenance = { sourceConnector: "fixture", fetchedAt: "2026-07-01T00:00:00Z", rawRef: "fixture.csv" };
  repository.upsertPosition({ accountId: "a", date: "2026-07-01", symbol: "CASH", name: "Cash", quantity: 1, acquisitionPrice: 1, currency: "JPY", ...provenance });
  repository.upsertPosition({ accountId: "a", date: "2026-07-01", symbol: "130A.T", name: "Equity", quantity: 1, acquisitionPrice: 1, currency: "JPY", ...provenance });
  repository.upsertPosition({ accountId: "a", date: "2026-07-02", symbol: "130A.T", name: "Equity", quantity: 0, acquisitionPrice: 1, currency: "JPY", ...provenance });
  repository.upsertPosition({ accountId: "a", date: "2026-07-01", symbol: "7203.T", name: "Toyota", quantity: 1, acquisitionPrice: 1, currency: "JPY", ...provenance });
  assert.deepEqual(repository.heldDomesticInstruments(), [
    { instrumentId: "jp-sicc:72030", code: "72030", symbol: "7203.T" },
  ]);
  db.close();
});

test("repository rejects negative and non-finite position quantities before instrument writes", () => {
  const db = openDatabase();
  const repository = new Repository(db);
  repository.upsertInstitution("fixture", "Fixture", "manual-import");
  repository.upsertAccount("a", "fixture", "A", "securities", "JPY");
  const base = {
    accountId: "a", date: "2026-07-01", symbol: "7203.T", name: "Toyota",
    acquisitionPrice: 1, currency: "JPY", sourceConnector: "fixture",
    fetchedAt: "2026-07-01T00:00:00Z", rawRef: "fixture.csv",
  };
  for (const quantity of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => repository.upsertPosition({ ...base, quantity }), /position quantity must be finite and nonnegative/);
  }
  assert.equal((db.prepare("SELECT COUNT(*) count FROM positions").get() as { count: number }).count, 0);
  assert.equal((db.prepare("SELECT COUNT(*) count FROM instruments").get() as { count: number }).count, 0);
  db.close();
});

test("networth carries balances forward and applies an inclusive range", () => {
  const db = openDatabase(); const repository = new Repository(db);
  repository.upsertInstitution("fixture", "Fixture", "manual-import");
  repository.upsertAccount("fixture:a", "fixture", "Account A");
  repository.upsertAccount("fixture:b", "fixture", "Account B");
  const provenance = { sourceConnector: "fixture", fetchedAt: "2026-01-02T00:00:00Z", rawRef: "fixture" };
  repository.upsertBalance({ accountId: "fixture:a", date: "2026-01-01", amount: 100, ...provenance });
  repository.upsertBalance({ accountId: "fixture:b", date: "2026-01-01", amount: 1000, ...provenance });
  repository.upsertBalance({ accountId: "fixture:a", date: "2026-01-02", amount: 120, ...provenance });

  assert.deepEqual(repository.networth(), [
    { date: "2026-01-01", currency: "JPY", amount: 1100 },
    { date: "2026-01-02", currency: "JPY", amount: 1120 },
  ]);
  assert.deepEqual(repository.networth({ from: "2026-01-02", to: "2026-01-02" }), [
    { date: "2026-01-02", currency: "JPY", amount: 1120 },
  ]);
  assert.throws(() => repository.networth({ from: "2026-02-29" }), /valid date/);
  assert.throws(() => repository.networth({ from: "2026-01-02", to: "2026-01-01" }), /on or before/);
  db.close();
});

test("networth carries forward each currency without cross-currency sums", () => {
  const db = openDatabase(); const repository = new Repository(db);
  repository.upsertInstitution("fixture", "Fixture", "manual-import");
  repository.upsertAccount("fixture:jpy", "fixture", "JPY", "bank", "JPY");
  repository.upsertAccount("fixture:usd", "fixture", "USD", "bank", "USD");
  const provenance = { sourceConnector: "fixture", fetchedAt: "2026-01-02T00:00:00Z", rawRef: "fixture" };
  repository.upsertBalance({ accountId: "fixture:jpy", date: "2026-01-01", amount: 1000, ...provenance });
  repository.upsertBalance({ accountId: "fixture:usd", date: "2026-01-01", amount: 100, ...provenance });
  repository.upsertBalance({ accountId: "fixture:jpy", date: "2026-01-02", amount: 1200, ...provenance });

  assert.deepEqual(repository.networth(), [
    { date: "2026-01-01", currency: "JPY", amount: 1000 },
    { date: "2026-01-01", currency: "USD", amount: 100 },
    { date: "2026-01-02", currency: "JPY", amount: 1200 },
    { date: "2026-01-02", currency: "USD", amount: 100 },
  ]);
  assert.equal(repository.networth().some((row) => row.amount === 1100), false);
  db.close();
});
