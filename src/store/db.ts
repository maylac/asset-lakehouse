import Database from "better-sqlite3";
import { instrumentIdentity } from "./instruments.js";

export function openDatabase(path = ":memory:", readonly = false): Database.Database {
  const db = new Database(path, readonly ? { readonly: true, fileMustExist: true } : undefined);
  if (!readonly) {
    db.pragma("journal_mode = WAL");
    migrate(db);
  }
  return db;
}

export function migrate(db: Database.Database): void {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS institutions (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, connector_type TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, last_synced_at TEXT, last_attempted_at TEXT
    );
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, institution_id TEXT NOT NULL REFERENCES institutions(id),
      name TEXT NOT NULL, account_type TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'JPY'
    );
    CREATE TABLE IF NOT EXISTS instruments (
      id TEXT PRIMARY KEY, display_symbol TEXT NOT NULL,
      identification_scheme TEXT NOT NULL, identification_value TEXT NOT NULL,
      asset_type TEXT NOT NULL, currency TEXT NOT NULL,
      UNIQUE (identification_scheme, identification_value)
    );
    CREATE TABLE IF NOT EXISTS price_sources (
      id TEXT PRIMARY KEY, priority INTEGER NOT NULL,
      last_attempted_at TEXT, last_synced_at TEXT
    );
    CREATE TABLE IF NOT EXISTS balance_snapshots (
      account_id TEXT NOT NULL REFERENCES accounts(id), date TEXT NOT NULL, amount INTEGER NOT NULL,
      source_connector TEXT NOT NULL, fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL,
      PRIMARY KEY (account_id, date)
    );
    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), date TEXT NOT NULL,
      content TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'JPY',
      category_large TEXT NOT NULL DEFAULT '未分類',
      category_medium TEXT NOT NULL DEFAULT '未分類', transfer_state TEXT NOT NULL DEFAULT 'none',
      transfer_pair_id TEXT, memo TEXT DEFAULT '', source_connector TEXT NOT NULL,
      fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS positions (
      account_id TEXT NOT NULL REFERENCES accounts(id), date TEXT NOT NULL, symbol TEXT NOT NULL,
      name TEXT NOT NULL, quantity REAL NOT NULL, acquisition_price INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'JPY',
      source_connector TEXT NOT NULL, fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL,
      PRIMARY KEY (account_id, date, symbol)
    );
    CREATE TABLE IF NOT EXISTS prices (
      symbol TEXT NOT NULL, date TEXT NOT NULL, price INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'JPY', dividend_per_share REAL,
      PRIMARY KEY (symbol, date)
    );
    CREATE TABLE IF NOT EXISTS monthly_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, year_month TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'JPY',
      total_income INTEGER NOT NULL DEFAULT 0, total_expense INTEGER NOT NULL DEFAULT 0,
      savings_rate REAL DEFAULT 0, created_at TEXT DEFAULT (datetime('now')),
      UNIQUE (year_month, currency)
    );
  `);
  const institutionColumns = db.prepare("PRAGMA table_info(institutions)").all() as Array<{ name: string }>;
  if (!institutionColumns.some((column) => column.name === "last_attempted_at")) {
    db.exec("ALTER TABLE institutions ADD COLUMN last_attempted_at TEXT");
  }
  migrateRecordCurrencies(db);
  migrateInstrumentPrices(db);
  migrateMonthlySummaries(db);
}

type SchemaColumn = { name: string; notnull: number; dflt_value: string | null };

function migrateRecordCurrencies(db: Database.Database): void {
  const transactionColumns = new Set((db.prepare("PRAGMA table_info(transactions)").all() as SchemaColumn[]).map((column) => column.name));
  const positionColumns = new Set((db.prepare("PRAGMA table_info(positions)").all() as SchemaColumn[]).map((column) => column.name));
  if (transactionColumns.has("currency") && positionColumns.has("currency")) return;
  const migrate = db.transaction(() => {
    if (!transactionColumns.has("currency")) {
      db.exec("ALTER TABLE transactions ADD COLUMN currency TEXT NOT NULL DEFAULT 'JPY'");
      db.exec("UPDATE transactions SET currency = COALESCE((SELECT currency FROM accounts WHERE accounts.id = transactions.account_id), 'JPY')");
    }
    if (!positionColumns.has("currency")) {
      db.exec("ALTER TABLE positions ADD COLUMN currency TEXT NOT NULL DEFAULT 'JPY'");
      db.exec("UPDATE positions SET currency = COALESCE((SELECT currency FROM accounts WHERE accounts.id = positions.account_id), 'JPY')");
    }
  });
  migrate.immediate();
}

function migrateInstrumentPrices(db: Database.Database): void {
  const positionColumns = new Set((db.prepare("PRAGMA table_info(positions)").all() as SchemaColumn[]).map((column) => column.name));
  const priceColumns = new Set((db.prepare("PRAGMA table_info(prices)").all() as SchemaColumn[]).map((column) => column.name));
  const positionsCurrent = positionColumns.has("instrument_id");
  const pricesCurrent = ["instrument_id", "price_scale", "source_connector", "fetched_at", "raw_ref"].every((column) => priceColumns.has(column));

  const apply = db.transaction(() => {
    const source = db.prepare(`
      INSERT INTO price_sources (id, priority) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET priority = excluded.priority
    `);
    source.run("legacy-unattributed", 0);
    source.run("sbi-securities", 10);
    source.run("jquants-v2", 20);
    if (positionsCurrent && pricesCurrent) {
      db.exec("CREATE INDEX IF NOT EXISTS prices_selection_idx ON prices(instrument_id, date DESC, source_connector)");
      return;
    }

    const instrument = db.prepare(`
      INSERT INTO instruments
        (id, display_symbol, identification_scheme, identification_value, asset_type, currency)
      VALUES (@id, @displaySymbol, @identificationScheme, @identificationValue, @assetType, @currency)
      ON CONFLICT(id) DO UPDATE SET display_symbol = excluded.display_symbol
    `);

    if (!positionsCurrent) {
      const rows = db.prepare("SELECT * FROM positions ORDER BY account_id, date, symbol").all() as Array<{
        account_id: string; date: string; symbol: string; name: string; quantity: number;
        acquisition_price: number; currency: string; source_connector: string; fetched_at: string; raw_ref: string;
      }>;
      db.exec(`
        CREATE TABLE positions_instrument_migration (
          account_id TEXT NOT NULL REFERENCES accounts(id), date TEXT NOT NULL,
          instrument_id TEXT NOT NULL REFERENCES instruments(id), symbol TEXT NOT NULL,
          name TEXT NOT NULL, quantity REAL NOT NULL, acquisition_price INTEGER NOT NULL,
          currency TEXT NOT NULL DEFAULT 'JPY', source_connector TEXT NOT NULL,
          fetched_at TEXT NOT NULL, raw_ref TEXT NOT NULL,
          PRIMARY KEY (account_id, date, instrument_id)
        )
      `);
      const insert = db.prepare(`
        INSERT INTO positions_instrument_migration
          (account_id, date, instrument_id, symbol, name, quantity, acquisition_price, currency, source_connector, fetched_at, raw_ref)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const row of rows) {
        const identity = instrumentIdentity(row.symbol, row.currency);
        instrument.run(identity);
        insert.run(row.account_id, row.date, identity.id, row.symbol, row.name, row.quantity,
          row.acquisition_price, row.currency, row.source_connector, row.fetched_at, row.raw_ref);
      }
      db.exec("DROP TABLE positions; ALTER TABLE positions_instrument_migration RENAME TO positions");
    }

    if (!pricesCurrent) {
      const rows = db.prepare("SELECT * FROM prices ORDER BY symbol, date").all() as Array<{
        symbol: string; date: string; price: number; currency: string; dividend_per_share: number | null;
      }>;
      db.exec(`
        CREATE TABLE prices_scaled_migration (
          instrument_id TEXT NOT NULL REFERENCES instruments(id), symbol TEXT NOT NULL,
          date TEXT NOT NULL, price INTEGER NOT NULL CHECK(price >= 0),
          price_scale INTEGER NOT NULL DEFAULT 0 CHECK(price_scale BETWEEN 0 AND 8),
          currency TEXT NOT NULL DEFAULT 'JPY', source_connector TEXT NOT NULL REFERENCES price_sources(id),
          fetched_at TEXT, raw_ref TEXT, dividend_per_share REAL,
          CHECK(source_connector = 'legacy-unattributed' OR (fetched_at IS NOT NULL AND raw_ref IS NOT NULL)),
          PRIMARY KEY (instrument_id, date, source_connector)
        )
      `);
      const insert = db.prepare(`
        INSERT INTO prices_scaled_migration
          (instrument_id, symbol, date, price, price_scale, currency, source_connector, fetched_at, raw_ref, dividend_per_share)
        VALUES (?, ?, ?, ?, ?, ?, 'legacy-unattributed', NULL, NULL, ?)
      `);
      for (const row of rows) {
        const identity = instrumentIdentity(row.symbol, row.currency);
        instrument.run(identity);
        insert.run(identity.id, row.symbol, row.date, row.price, row.currency === "USD" ? 2 : 0, row.currency, row.dividend_per_share);
      }
      db.exec("DROP TABLE prices; ALTER TABLE prices_scaled_migration RENAME TO prices");
    }
    db.exec("CREATE INDEX IF NOT EXISTS prices_selection_idx ON prices(instrument_id, date DESC, source_connector)");
  });
  apply.immediate();
}

function migrateMonthlySummaries(db: Database.Database): void {
  const columns = db.prepare("PRAGMA table_info(monthly_summaries)").all() as SchemaColumn[];
  const currency = columns.find((column) => column.name === "currency");
  const uniqueIndexes = (db.prepare("PRAGMA index_list(monthly_summaries)").all() as Array<{ name: string; unique: number }>)
    .filter((index) => index.unique === 1)
    .map((index) => (db.prepare("SELECT name FROM pragma_index_info(?) ORDER BY seqno").all(index.name) as Array<{ name: string }>).map((column) => column.name));
  const hasCompositeUnique = uniqueIndexes.some((indexColumns) =>
    indexColumns.length === 2 && indexColumns[0] === "year_month" && indexColumns[1] === "currency");
  const hasLegacyUnique = uniqueIndexes.some((indexColumns) => indexColumns.length === 1 && indexColumns[0] === "year_month");
  const current = currency?.notnull === 1 && currency.dflt_value === "'JPY'" && hasCompositeUnique && !hasLegacyUnique;
  if (current) return;

  const hasCurrency = currency !== undefined;
  const rebuild = db.transaction(() => {
    const oldSequence = (db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'monthly_summaries'").get() as { seq: number } | undefined)?.seq ?? 0;
    db.exec(`
      CREATE TABLE monthly_summaries_currency_migration (
        id INTEGER PRIMARY KEY AUTOINCREMENT, year_month TEXT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'JPY',
        total_income INTEGER NOT NULL DEFAULT 0, total_expense INTEGER NOT NULL DEFAULT 0,
        savings_rate REAL DEFAULT 0, created_at TEXT DEFAULT (datetime('now')),
        UNIQUE (year_month, currency)
      );
      INSERT INTO monthly_summaries_currency_migration
        (id, year_month, currency, total_income, total_expense, savings_rate, created_at)
      SELECT id, year_month, ${hasCurrency ? "COALESCE(currency, 'JPY')" : "'JPY'"},
        total_income, total_expense, savings_rate, created_at
      FROM monthly_summaries;
      DROP TABLE monthly_summaries;
      ALTER TABLE monthly_summaries_currency_migration RENAME TO monthly_summaries;
    `);
    const maxId = (db.prepare("SELECT COALESCE(MAX(id), 0) maxId FROM monthly_summaries").get() as { maxId: number }).maxId;
    const sequence = Math.max(oldSequence, maxId);
    db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('monthly_summaries', 'monthly_summaries_currency_migration')").run();
    if (sequence > 0) db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('monthly_summaries', ?)").run(sequence);
  });
  rebuild.immediate();
}
