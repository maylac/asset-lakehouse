import type Database from "better-sqlite3";
import { openDatabase } from "../store/db.js";

export const MAX_ROWS = 200;

export type StoreHealthMetadata = {
  storeHealth: {
    status: "healthy" | "warning";
    syncWarnings: Array<{
      code: "institution_sync_incomplete" | "institution_sync_timestamp_invalid";
      institutionId: string;
      state: "never_succeeded" | "latest_attempt_failed" | "invalid_timestamp";
    }>;
  };
};

const REQUIRED_SCHEMA: Record<string, string[]> = {
  institutions: ["id", "name", "connector_type", "enabled", "last_synced_at", "last_attempted_at"],
  accounts: ["id", "institution_id", "name", "account_type", "currency"],
  instruments: ["id", "display_symbol", "identification_scheme", "identification_value", "asset_type", "currency"],
  price_sources: ["id", "priority", "last_attempted_at", "last_synced_at"],
  balance_snapshots: ["account_id", "date", "amount", "source_connector", "fetched_at", "raw_ref"],
  transactions: ["id", "account_id", "date", "content", "amount", "currency", "category_large", "category_medium", "transfer_state", "transfer_pair_id", "memo", "source_connector", "fetched_at", "raw_ref"],
  positions: ["account_id", "date", "instrument_id", "symbol", "name", "quantity", "acquisition_price", "currency", "source_connector", "fetched_at", "raw_ref"],
  prices: ["instrument_id", "symbol", "date", "price", "price_scale", "currency", "source_connector", "fetched_at", "raw_ref", "dividend_per_share"],
  monthly_summaries: ["id", "year_month", "currency", "total_income", "total_expense", "savings_rate", "created_at"],
};

export class McpStore {
  private constructor(private readonly db: Database.Database) {}

  static open(databasePath = process.env.ASSET_LAKEHOUSE_DB_PATH): McpStore {
    if (!databasePath) throw new Error("ASSET_LAKEHOUSE_DB_PATH is required for the MCP server");
    const db = openDatabase(databasePath, true);
    try {
      db.pragma("query_only = ON");
      if (db.pragma("query_only", { simple: true }) !== 1) throw new Error("failed to enable SQLite query_only mode");
      validateSchema(db);
      return new McpStore(db);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  healthMetadata(): StoreHealthMetadata {
    const rows = this.db.prepare(`
      SELECT id, last_attempted_at lastAttemptedAt, last_synced_at lastSyncedAt
      FROM institutions
      ORDER BY id
    `).all() as Array<{ id: string; lastAttemptedAt: string | null; lastSyncedAt: string | null }>;
    const syncWarnings: StoreHealthMetadata["storeHealth"]["syncWarnings"] = [];
    for (const row of rows) {
      const attemptedAt = row.lastAttemptedAt === null ? null : Date.parse(row.lastAttemptedAt);
      const syncedAt = row.lastSyncedAt === null ? null : Date.parse(row.lastSyncedAt);
      if ((attemptedAt !== null && Number.isNaN(attemptedAt)) || (syncedAt !== null && Number.isNaN(syncedAt))) {
        syncWarnings.push({
          code: "institution_sync_timestamp_invalid",
          institutionId: row.id,
          state: "invalid_timestamp",
        });
        continue;
      }
      if (row.lastAttemptedAt === null) continue;
      if (row.lastSyncedAt === null) {
        syncWarnings.push({
          code: "institution_sync_incomplete",
          institutionId: row.id,
          state: "never_succeeded",
        });
        continue;
      }
      if (attemptedAt! > syncedAt!) {
        syncWarnings.push({
          code: "institution_sync_incomplete",
          institutionId: row.id,
          state: "latest_attempt_failed",
        });
      }
    }
    return {
      storeHealth: {
        status: syncWarnings.length ? "warning" : "healthy",
        syncWarnings,
      },
    };
  }

  getNetworth(date?: string) {
    const byClass = this.db.prepare(`
      WITH ranked AS (
        SELECT b.date, b.amount, a.account_type accountType, a.currency,
          ROW_NUMBER() OVER (PARTITION BY b.account_id ORDER BY b.date DESC) rank
        FROM balance_snapshots b
        JOIN accounts a ON a.id = b.account_id
        WHERE (@date IS NULL OR b.date <= @date)
      )
      SELECT accountType, currency, SUM(amount) amount, MAX(date) observedDate
      FROM ranked WHERE rank = 1
      GROUP BY accountType, currency
      ORDER BY accountType, currency
    `).all({ date: date ?? null }) as Array<{ accountType: string; currency: string; amount: number; observedDate: string }>;
    const totals = new Map<string, number>();
    for (const row of byClass) totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.amount);
    return {
      date: byClass.map((row) => row.observedDate).sort().at(-1) ?? null,
      totals: [...totals].sort(([left], [right]) => left.localeCompare(right)).map(([currency, amount]) => ({ currency, amount })),
      byClass: byClass.map(({ observedDate: _observedDate, ...row }) => row),
    };
  }

  getBalances(accountPattern?: string) {
    const pattern = accountPattern === undefined ? null : `%${accountPattern}%`;
    return {
      balances: this.db.prepare(`
        WITH ranked AS (
          SELECT b.*, ROW_NUMBER() OVER (PARTITION BY b.account_id ORDER BY b.date DESC) rank
          FROM balance_snapshots b
        )
        SELECT a.id accountId, a.institution_id institutionId, a.name, a.account_type accountType,
          a.currency, balance.date, balance.amount
        FROM accounts a
        LEFT JOIN ranked balance ON balance.account_id = a.id AND balance.rank = 1
        WHERE (@pattern IS NULL OR a.id LIKE @pattern OR a.name LIKE @pattern)
        ORDER BY a.name, a.id
      `).all({ pattern }),
    };
  }

  getTransactions(filters: { account?: string; since?: string; category?: string; limit?: number }) {
    const limit = Math.min(filters.limit ?? MAX_ROWS, MAX_ROWS);
    const rows = this.db.prepare(`
      SELECT id, account_id accountId, date, content, amount, currency,
        category_large categoryLarge, category_medium categoryMedium,
        transfer_state transferState, transfer_pair_id transferPairId, memo
      FROM transactions
      WHERE (@account IS NULL OR account_id = @account)
        AND (@since IS NULL OR date >= @since)
        AND (@category IS NULL OR category_large = @category OR category_medium = @category)
      ORDER BY date DESC, id DESC
      LIMIT @fetchLimit
    `).all({
      account: filters.account ?? null,
      since: filters.since ?? null,
      category: filters.category ?? null,
      fetchLimit: limit + 1,
    });
    return { transactions: rows.slice(0, limit), limit, truncated: rows.length > limit };
  }

  getPositions(date?: string) {
    return {
      positions: this.db.prepare(`
        WITH ranked_positions AS (
          SELECT p.*, ROW_NUMBER() OVER (
            PARTITION BY p.account_id, p.instrument_id ORDER BY p.date DESC
          ) rank
          FROM positions p
          WHERE (@date IS NULL OR p.date <= @date)
        ), ranked_prices AS (
          SELECT p.*, source.priority, ROW_NUMBER() OVER (
            PARTITION BY p.instrument_id
            ORDER BY p.date DESC, source.priority DESC, p.fetched_at DESC, p.source_connector
          ) rank
          FROM prices p
          JOIN price_sources source ON source.id = p.source_connector
          WHERE (@date IS NULL OR p.date <= @date)
        )
        SELECT position.account_id accountId, account.name accountName, position.date,
          position.instrument_id instrumentId, position.symbol, position.name, position.quantity,
          position.acquisition_price acquisitionPrice, position.currency acquisitionCurrency,
          price.date priceDate,
          CASE WHEN price.price IS NULL THEN NULL ELSE price.price * (CASE price.currency WHEN 'USD' THEN 100.0 ELSE 1.0 END) / POWER(10, price.price_scale) END currentPrice,
          price.price currentPriceMantissa, price.price_scale currentPriceScale,
          price.currency priceCurrency, price.source_connector priceSource, price.fetched_at priceFetchedAt,
          CASE
            WHEN price.price IS NULL THEN 'missing_price'
            WHEN position.currency <> price.currency THEN 'currency_mismatch'
            ELSE 'valued'
          END status,
          position.quantity * position.acquisition_price acquisitionAmount,
          CASE WHEN price.price IS NULL OR position.currency <> price.currency THEN NULL ELSE
            position.quantity * price.price * (CASE price.currency WHEN 'USD' THEN 100.0 ELSE 1.0 END) / POWER(10, price.price_scale)
          END currentAmount,
          CASE WHEN price.price IS NULL OR position.currency <> price.currency THEN NULL ELSE
            position.quantity * (price.price * (CASE price.currency WHEN 'USD' THEN 100.0 ELSE 1.0 END) / POWER(10, price.price_scale) - position.acquisition_price)
          END unrealizedGain
        FROM ranked_positions position
        JOIN accounts account ON account.id = position.account_id
        LEFT JOIN ranked_prices price ON price.instrument_id = position.instrument_id AND price.rank = 1
        WHERE position.rank = 1 AND position.quantity > 0
        ORDER BY account.name, position.symbol, position.instrument_id
      `).all({ date: date ?? null }),
    };
  }

  getMonthlySummary(yearMonth: string, currency?: string) {
    const summaries = this.db.prepare(`
      SELECT year_month yearMonth, currency, total_income totalIncome, total_expense totalExpense,
        savings_rate savingsRate, created_at createdAt
      FROM monthly_summaries
      WHERE year_month = @yearMonth AND (@currency IS NULL OR currency = @currency)
      ORDER BY currency
    `).all({ yearMonth, currency: currency ?? null });
    return { summaries };
  }

  listTransferCandidates() {
    return {
      candidates: this.db.prepare(`
        SELECT transaction_row.id, transaction_row.account_id accountId,
          transaction_row.date, transaction_row.amount, transaction_row.content,
          pair.id pairId, pair.account_id pairAccountId, pair.date pairDate,
          pair.amount pairAmount, pair.content pairContent, transaction_row.currency
        FROM transactions transaction_row
        JOIN transactions pair ON pair.id = transaction_row.transfer_pair_id
        WHERE transaction_row.transfer_state = 'candidate'
          AND pair.transfer_state = 'candidate'
          AND pair.transfer_pair_id = transaction_row.id
          AND transaction_row.id < pair.id
        ORDER BY MIN(transaction_row.date, pair.date), transaction_row.id
      `).all(),
    };
  }

  query(sql: string) {
    const statement = prepareReadQuery(this.db, sql);
    const rows: Record<string, unknown>[] = [];
    for (const row of statement.iterate() as Iterable<Record<string, unknown>>) {
      rows.push(jsonSafeRow(row));
      if (rows.length > MAX_ROWS) break;
    }
    return { rows: rows.slice(0, MAX_ROWS), limit: MAX_ROWS, truncated: rows.length > MAX_ROWS };
  }
}

function validateSchema(db: Database.Database): void {
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name));
  const missing: string[] = [];
  for (const [table, requiredColumns] of Object.entries(REQUIRED_SCHEMA)) {
    if (!tables.has(table)) {
      missing.push(table);
      continue;
    }
    const columns = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name));
    for (const column of requiredColumns) if (!columns.has(column)) missing.push(`${table}.${column}`);
  }
  if (missing.length) throw new Error(`asset-lakehouse Store schema is missing: ${missing.join(", ")}`);
}

function prepareReadQuery(db: Database.Database, sql: string): Database.Statement {
  const trimmed = sql.trim();
  const statementSql = trimmed.endsWith(";") ? trimmed.slice(0, -1).trimEnd() : trimmed;
  if (!statementSql || statementSql.includes(";") || !/^(SELECT|WITH)\b/i.test(statementSql)) {
    throw new Error("query must be one SELECT or WITH statement");
  }
  let statement: Database.Statement;
  try {
    statement = db.prepare(statementSql);
  } catch {
    throw new Error("query must be a valid read-only SELECT or WITH statement");
  }
  if (!statement.reader || !statement.readonly) throw new Error("query must be read-only");
  return statement;
}

function jsonSafeRow(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, jsonSafeValue(value)]));
}

function jsonSafeValue(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Buffer.isBuffer(value)) return value.toString("base64");
  return value;
}
