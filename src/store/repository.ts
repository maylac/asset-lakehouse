import crypto from "node:crypto";
import type Database from "better-sqlite3";
import { readExportRows, type ExportTable } from "./export.js";
import { instrumentIdentity, type InstrumentIdentity } from "./instruments.js";

export type Provenance = { sourceConnector: string; fetchedAt: string; rawRef: string };
export type LegacyTransaction = Provenance & { accountId: string; date: string; content: string; amount: number; currency: string; dedupeKey?: string; categoryLarge?: string; categoryMedium?: string; memo?: string };
export type LegacyBalance = Provenance & { accountId: string; date: string; amount: number };
export type Position = Provenance & { accountId: string; date: string; instrumentId?: string; symbol: string; name: string; quantity: number; acquisitionPrice: number; currency: string };
export type StoredPosition = { instrumentId: string; symbol: string; name: string; quantity: number; acquisitionPrice: number; currency: string };
export type PositionTombstone = Provenance & Omit<StoredPosition, "quantity"> & { accountId: string; date: string };
export type Price = Partial<Provenance> & { instrumentId?: string; symbol: string; date: string; price: number; priceScale?: number; currency: string; dividendPerShare?: number };
export type NetworthRange = { from?: string; to?: string };
export type MonthlySummary = {
  yearMonth: string;
  currency: string;
  totalIncome: number;
  totalExpense: number;
  balance: number;
  savingsRate: number | null;
  createdAt: string | null;
};
export type ExpenseCategory = { currency: string; category: string; amount: number };
export type MonthlyReport = { month: string; summaries: MonthlySummary[]; categories: ExpenseCategory[] };
export type TransferTransaction = { id: string; accountId: string; date: string; amount: number; currency: string };
export type TransferCandidate = TransferTransaction & {
  content: string;
  pairId: string;
  pairAccountId: string;
  pairDate: string;
  pairAmount: number;
  pairContent: string;
};
export type StoredTransactionIdentity = {
  id: string;
  accountId: string;
  date: string;
  content: string;
  amount: number;
  currency: string;
  categoryLarge: string;
  categoryMedium: string;
  memo: string;
  sourceConnector: string;
};

export class Repository {
  constructor(private readonly db: Database.Database) {}

  transaction<T>(operation: () => T): T {
    return this.db.transaction(operation).immediate();
  }

  exportRows(table: ExportTable): Array<Record<string, unknown>> {
    return readExportRows(this.db, table);
  }

  upsertInstitution(id: string, name: string, connectorType: string): void {
    this.db.prepare(`INSERT INTO institutions (id,name,connector_type) VALUES (?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,connector_type=excluded.connector_type`).run(id, name, connectorType);
  }
  accountIdentity(id: string): { institutionId: string; currency: string } | undefined {
    return this.db.prepare("SELECT institution_id institutionId, currency FROM accounts WHERE id = ?").get(id) as { institutionId: string; currency: string } | undefined;
  }
  claimSyncAttempt(id: string, name: string, connectorType: string, attemptedAt: string, scheduled: boolean): boolean {
    const claim = this.db.transaction(() => {
      this.upsertInstitution(id, name, connectorType);
      const result = this.db.prepare(`
        UPDATE institutions
        SET last_attempted_at = @attemptedAt
        WHERE id = @id AND (
          @scheduled = 0 OR last_attempted_at IS NULL OR
          date(last_attempted_at, '+9 hours') <> date(@attemptedAt, '+9 hours')
        )
      `).run({ id, attemptedAt, scheduled: scheduled ? 1 : 0 });
      return result.changes === 1;
    });
    return claim();
  }
  markSyncSuccess(id: string, syncedAt: string): void {
    const result = this.db.prepare("UPDATE institutions SET last_synced_at = ? WHERE id = ?").run(syncedAt, id);
    if (result.changes !== 1) throw new Error(`unknown institution: ${id}`);
  }
  upsertAccount(id: string, institutionId: string, name: string, accountType = "other", currency = "JPY"): void {
    this.db.prepare(`INSERT INTO accounts (id,institution_id,name,account_type,currency) VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET institution_id=excluded.institution_id,name=excluded.name,account_type=excluded.account_type,currency=excluded.currency`).run(id, institutionId, name, accountType, currency);
  }
  upsertInstrument(row: InstrumentIdentity): void {
    this.db.prepare(`INSERT INTO instruments
      (id,display_symbol,identification_scheme,identification_value,asset_type,currency)
      VALUES (@id,@displaySymbol,@identificationScheme,@identificationValue,@assetType,@currency)
      ON CONFLICT(id) DO UPDATE SET display_symbol=excluded.display_symbol`).run(row);
  }
  upsertPriceSource(id: string, priority = 0): void {
    this.db.prepare(`INSERT INTO price_sources (id,priority) VALUES (?,?)
      ON CONFLICT(id) DO UPDATE SET priority=excluded.priority`).run(id, priority);
  }
  claimPriceSyncAttempt(id: string, priority: number, attemptedAt: string, scheduled: boolean): boolean {
    return this.db.transaction(() => {
      this.upsertPriceSource(id, priority);
      return this.db.prepare(`UPDATE price_sources SET last_attempted_at=@attemptedAt
        WHERE id=@id AND (@scheduled=0 OR last_attempted_at IS NULL OR
          date(last_attempted_at, '+9 hours') <> date(@attemptedAt, '+9 hours'))`)
        .run({ id, attemptedAt, scheduled: scheduled ? 1 : 0 }).changes === 1;
    })();
  }
  markPriceSyncSuccess(id: string, syncedAt: string): void {
    if (this.db.prepare("UPDATE price_sources SET last_synced_at=? WHERE id=?").run(syncedAt, id).changes !== 1) {
      throw new Error(`unknown price source: ${id}`);
    }
  }
  heldDomesticInstruments(date?: string): Array<{ instrumentId: string; code: string; symbol: string }> {
    return this.db.prepare(`
      WITH ranked AS (
        SELECT p.instrument_id instrumentId, p.symbol, p.date, p.quantity,
          ROW_NUMBER() OVER (PARTITION BY p.account_id, p.instrument_id ORDER BY p.date DESC) rank
        FROM positions p
        WHERE (@date IS NULL OR p.date <= @date)
      )
      SELECT DISTINCT ranked.instrumentId, instrument.identification_value code, ranked.symbol
      FROM ranked
      JOIN instruments instrument ON instrument.id = ranked.instrumentId
      WHERE ranked.rank = 1 AND ranked.quantity > 0 AND instrument.identification_scheme = 'jp-sicc'
      ORDER BY ranked.instrumentId
    `).all({ date: date ?? null }) as Array<{ instrumentId: string; code: string; symbol: string }>;
  }
  unsupportedHoldingCoverage(date?: string): { us: number; fund: number; other: number } {
    const rows = this.db.prepare(`
      WITH ranked AS (
        SELECT p.instrument_id instrumentId, p.quantity,
          ROW_NUMBER() OVER (PARTITION BY p.account_id, p.instrument_id ORDER BY p.date DESC) rank
        FROM positions p WHERE (@date IS NULL OR p.date <= @date)
      )
      SELECT DISTINCT instrument.id, instrument.asset_type assetType, instrument.currency
      FROM ranked JOIN instruments instrument ON instrument.id = ranked.instrumentId
      WHERE ranked.rank = 1 AND ranked.quantity > 0 AND instrument.identification_scheme <> 'jp-sicc'
    `).all({ date: date ?? null }) as Array<{ id: string; assetType: string; currency: string }>;
    return {
      us: rows.filter((row) => row.currency === "USD" && row.assetType === "equity").length,
      fund: rows.filter((row) => row.assetType === "fund").length,
      other: rows.filter((row) => !(row.currency === "USD" && row.assetType === "equity") && row.assetType !== "fund").length,
    };
  }
  upsertBalance(row: LegacyBalance): void {
    this.db.prepare(`INSERT INTO balance_snapshots (account_id,date,amount,source_connector,fetched_at,raw_ref) VALUES (?,?,?,?,?,?)
      ON CONFLICT(account_id,date) DO UPDATE SET amount=excluded.amount,source_connector=excluded.source_connector,fetched_at=excluded.fetched_at,raw_ref=excluded.raw_ref`).run(row.accountId,row.date,row.amount,row.sourceConnector,row.fetchedAt,row.rawRef);
  }
  upsertTransaction(row: LegacyTransaction): string {
    const id = transactionId(row);
    this.db.prepare(`INSERT INTO transactions (id,account_id,date,content,amount,currency,category_large,category_medium,memo,source_connector,fetched_at,raw_ref)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET currency=excluded.currency`).run(id,row.accountId,row.date,row.content,row.amount,row.currency,row.categoryLarge ?? "未分類",row.categoryMedium ?? "未分類",row.memo ?? "",row.sourceConnector,row.fetchedAt,row.rawRef);
    return id;
  }
  transactionIdentity(id: string): StoredTransactionIdentity | undefined {
    return this.db.prepare(`
      SELECT id, account_id accountId, date, content, amount, currency,
        category_large categoryLarge, category_medium categoryMedium,
        memo, source_connector sourceConnector
      FROM transactions WHERE id = ?
    `).get(id) as StoredTransactionIdentity | undefined;
  }
  upsertPosition(row: Position): void {
    if (!Number.isFinite(row.quantity) || row.quantity < 0) throw new Error("position quantity must be finite and nonnegative");
    const identity = instrumentIdentity(row.symbol, row.currency);
    if (row.instrumentId !== undefined && row.instrumentId !== identity.id) throw new Error(`instrument identity mismatch: ${row.instrumentId}`);
    this.upsertInstrument(identity);
    this.db.prepare(`INSERT INTO positions (account_id,date,instrument_id,symbol,name,quantity,acquisition_price,currency,source_connector,fetched_at,raw_ref)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,date,instrument_id) DO UPDATE SET symbol=excluded.symbol,name=excluded.name,quantity=excluded.quantity,acquisition_price=excluded.acquisition_price,currency=excluded.currency,source_connector=excluded.source_connector,fetched_at=excluded.fetched_at,raw_ref=excluded.raw_ref`).run(row.accountId,row.date,identity.id,row.symbol,row.name,row.quantity,row.acquisitionPrice,row.currency,row.sourceConnector,row.fetchedAt,row.rawRef);
  }
  latestBalanceDate(accountId: string): string | undefined {
    return (this.db.prepare("SELECT MAX(date) date FROM balance_snapshots WHERE account_id = ?").get(accountId) as { date: string | null }).date ?? undefined;
  }
  latestOpenPositions(accountId: string, date: string): StoredPosition[] {
    return this.db.prepare(`
      WITH ranked AS (
        SELECT instrument_id instrumentId, symbol, name, quantity,
          acquisition_price acquisitionPrice, currency,
          ROW_NUMBER() OVER (PARTITION BY instrument_id ORDER BY date DESC) rank
        FROM positions
        WHERE account_id = @accountId AND date <= @date
      )
      SELECT instrumentId, symbol, name, quantity, acquisitionPrice, currency
      FROM ranked WHERE rank = 1 AND quantity > 0
      ORDER BY instrumentId
    `).all({ accountId, date }) as StoredPosition[];
  }
  upsertPositionTombstone(row: PositionTombstone): void {
    const previous = this.db.prepare(`
      SELECT instrument_id instrumentId, symbol, name, quantity,
        acquisition_price acquisitionPrice, currency
      FROM positions
      WHERE account_id = @accountId AND instrument_id = @instrumentId AND date <= @date
      ORDER BY date DESC LIMIT 1
    `).get(row) as StoredPosition | undefined;
    if (!previous || previous.quantity <= 0 || previous.symbol !== row.symbol || previous.name !== row.name ||
        previous.acquisitionPrice !== row.acquisitionPrice || previous.currency !== row.currency) {
      throw new Error(`position tombstone previous row mismatch: ${row.accountId}/${row.instrumentId}`);
    }
    const instrument = this.db.prepare("SELECT currency FROM instruments WHERE id = ?").get(row.instrumentId) as { currency: string } | undefined;
    if (!instrument || instrument.currency !== row.currency) {
      throw new Error(`position tombstone instrument mismatch: ${row.instrumentId}`);
    }
    this.db.prepare(`INSERT INTO positions
      (account_id,date,instrument_id,symbol,name,quantity,acquisition_price,currency,source_connector,fetched_at,raw_ref)
      VALUES (?,?,?,?,?,0,?,?,?,?,?)
      ON CONFLICT(account_id,date,instrument_id) DO UPDATE SET
        symbol=excluded.symbol,name=excluded.name,quantity=0,acquisition_price=excluded.acquisition_price,
        currency=excluded.currency,source_connector=excluded.source_connector,
        fetched_at=excluded.fetched_at,raw_ref=excluded.raw_ref`)
      .run(row.accountId,row.date,row.instrumentId,row.symbol,row.name,row.acquisitionPrice,row.currency,row.sourceConnector,row.fetchedAt,row.rawRef);
  }
  upsertPrice(row: Price): void {
    if (!Number.isSafeInteger(row.price) || row.price < 0) throw new Error("price must be a nonnegative safe integer");
    const priceScale = row.priceScale ?? (row.currency === "USD" ? 2 : 0);
    if (!Number.isInteger(priceScale) || priceScale < 0 || priceScale > 8) throw new Error("priceScale must be an integer from 0 to 8");
    const identity = instrumentIdentity(row.symbol, row.currency);
    if (row.instrumentId !== undefined && row.instrumentId !== identity.id) throw new Error(`instrument identity mismatch: ${row.instrumentId}`);
    this.upsertInstrument(identity);
    const sourceConnector = row.sourceConnector ?? "legacy-unattributed";
    if (sourceConnector !== "legacy-unattributed" && (!row.fetchedAt || !row.rawRef)) {
      throw new Error("non-legacy price provenance is required");
    }
    const priority = sourceConnector === "jquants-v2" ? 20 : sourceConnector === "sbi-securities" ? 10 : 0;
    this.upsertPriceSource(sourceConnector, priority);
    this.db.prepare(`INSERT INTO prices
      (instrument_id,symbol,date,price,price_scale,currency,source_connector,fetched_at,raw_ref,dividend_per_share)
      VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(instrument_id,date,source_connector) DO UPDATE SET
        symbol=excluded.symbol,price=excluded.price,price_scale=excluded.price_scale,currency=excluded.currency,
        fetched_at=excluded.fetched_at,raw_ref=excluded.raw_ref,dividend_per_share=excluded.dividend_per_share`)
      .run(identity.id,row.symbol,row.date,row.price,priceScale,row.currency,sourceConnector,row.fetchedAt ?? null,row.rawRef ?? null,row.dividendPerShare ?? null);
  }
  balances(date?: string): Array<{accountId: string; name: string; date: string; amount: number; currency: string}> {
    const query = date ? `WHERE b.date = ?` : `WHERE b.date = (SELECT MAX(b2.date) FROM balance_snapshots b2 WHERE b2.account_id=b.account_id)`;
    return this.db.prepare(`SELECT b.account_id accountId,a.name,b.date,b.amount,a.currency FROM balance_snapshots b JOIN accounts a ON a.id=b.account_id ${query} ORDER BY a.name`).all(...(date ? [date] : [])) as Array<{accountId:string;name:string;date:string;amount:number;currency:string}>;
  }
  transactions(filters: { account?: string; month?: string; category?: string; search?: string } = {}): unknown[] {
    const where: string[] = []; const values: string[] = [];
    if (filters.account) { where.push("account_id = ?"); values.push(filters.account); }
    if (filters.month) { where.push("date LIKE ?"); values.push(`${filters.month}%`); }
    if (filters.category) { where.push("category_large = ?"); values.push(filters.category); }
    if (filters.search) { where.push("content LIKE ?"); values.push(`%${filters.search}%`); }
    return this.db.prepare(`SELECT * FROM transactions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY date DESC`).all(...values);
  }
  transactionWithMonthlySummaryRebuild<T>(
    yearMonths: Iterable<string>,
    operation: () => T,
    now = new Date(),
  ): { result: T; reports: MonthlyReport[] } {
    const rebuiltAt = now.toISOString();
    return this.transaction(() => {
      const result = operation();
      return { result, reports: this.rebuildMonthlySummariesInternal(yearMonths, rebuiltAt) };
    });
  }
  rebuildMonthlySummariesForMonths(yearMonths: Iterable<string>, now = new Date()): MonthlyReport[] {
    return this.transactionWithMonthlySummaryRebuild(yearMonths, () => undefined, now).reports;
  }
  rebuildMonthlySummaries(yearMonth: string, now = new Date()): MonthlyReport {
    const report = this.rebuildMonthlySummariesForMonths([yearMonth], now)[0];
    if (!report) throw new Error(`invalid year-month: ${yearMonth}`);
    return report;
  }
  private rebuildMonthlySummariesInternal(yearMonths: Iterable<string>, rebuiltAt: string): MonthlyReport[] {
    return normalizeYearMonths(yearMonths).map((yearMonth) => this.rebuildMonthlySummaryInternal(yearMonth, rebuiltAt));
  }
  private rebuildMonthlySummaryInternal(yearMonth: string, rebuiltAt: string): MonthlyReport {
    const aggregates = this.db.prepare(`
        SELECT currency,
          SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) totalIncome,
          SUM(CASE WHEN amount < 0 THEN amount ELSE 0 END) totalExpense
        FROM transactions
        WHERE date LIKE @datePrefix AND transfer_state <> 'confirmed'
        GROUP BY currency
        ORDER BY currency
      `).all({ datePrefix: `${yearMonth}-%` }) as Array<{ currency: string; totalIncome: number; totalExpense: number }>;
    const categories = this.db.prepare(`
        SELECT currency, category_large category, SUM(amount) amount
        FROM transactions
        WHERE date LIKE @datePrefix AND amount < 0 AND transfer_state <> 'confirmed'
        GROUP BY currency, category_large
        ORDER BY currency, amount, category_large
      `).all({ datePrefix: `${yearMonth}-%` }) as ExpenseCategory[];

    for (const row of aggregates) validateMonthlyAmounts(row.totalIncome, row.totalExpense, row.currency);
    for (const row of categories) {
      if (!Number.isSafeInteger(row.amount) || row.amount >= 0) throw new Error(`invalid monthly category amount for ${row.currency}/${row.category}`);
    }

    const activeCurrencies = new Set(aggregates.map((row) => row.currency));
    const existingCurrencies = this.db.prepare("SELECT currency FROM monthly_summaries WHERE year_month = ?").all(yearMonth) as Array<{ currency: string }>;
    const remove = this.db.prepare("DELETE FROM monthly_summaries WHERE year_month = ? AND currency = ?");
    for (const { currency } of existingCurrencies) {
      if (!activeCurrencies.has(currency)) remove.run(yearMonth, currency);
    }

    const update = this.db.prepare(`
        UPDATE monthly_summaries
        SET total_income = @totalIncome, total_expense = @totalExpense,
          savings_rate = @savingsRate, created_at = @rebuiltAt
        WHERE year_month = @yearMonth AND currency = @currency
          AND (total_income IS NOT @totalIncome OR total_expense IS NOT @totalExpense OR savings_rate IS NOT @savingsRate)
      `);
    const insert = this.db.prepare(`
        INSERT INTO monthly_summaries
          (year_month, currency, total_income, total_expense, savings_rate, created_at)
        VALUES (@yearMonth, @currency, @totalIncome, @totalExpense, @savingsRate, @rebuiltAt)
        ON CONFLICT(year_month, currency) DO NOTHING
      `);
    for (const row of aggregates) {
      const values = {
        yearMonth,
        currency: row.currency,
        totalIncome: row.totalIncome,
        totalExpense: row.totalExpense,
        savingsRate: row.totalIncome > 0 ? (row.totalIncome + row.totalExpense) / row.totalIncome : null,
        rebuiltAt,
      };
      update.run(values);
      insert.run(values);
    }

    const summaries = this.db.prepare(`
        SELECT year_month yearMonth, currency, total_income totalIncome, total_expense totalExpense,
          total_income + total_expense balance, savings_rate savingsRate, created_at createdAt
        FROM monthly_summaries
        WHERE year_month = ?
        ORDER BY currency
    `).all(yearMonth) as MonthlySummary[];
    return { month: yearMonth, summaries, categories };
  }
  unmatchedTransactions(): TransferTransaction[] {
    return this.db.prepare(`
      SELECT t.id, t.account_id accountId, t.date, t.amount, t.currency
      FROM transactions t
      WHERE t.transfer_state = 'none' AND t.transfer_pair_id IS NULL
      ORDER BY t.date, t.id
    `).all() as TransferTransaction[];
  }
  markTransferCandidate(id: string, pairId: string): void {
    if (id === pairId) throw new Error("a transfer cannot pair with itself");
    const update = this.db.prepare(`
      UPDATE transactions
      SET transfer_state = 'candidate', transfer_pair_id = ?
      WHERE id = ? AND transfer_state = 'none' AND transfer_pair_id IS NULL
    `);
    this.db.transaction(() => {
      const left = update.run(pairId, id);
      const right = update.run(id, pairId);
      if (left.changes !== 1 || right.changes !== 1) throw new Error("transfer candidate changed during pairing");
    })();
  }
  transferCandidates(): TransferCandidate[] {
    return this.db.prepare(`
      SELECT t.id, t.account_id accountId, t.date, t.amount, t.content, t.currency,
        pair.id pairId, pair.account_id pairAccountId, pair.date pairDate,
        pair.amount pairAmount, pair.content pairContent
      FROM transactions t
      JOIN transactions pair ON pair.id = t.transfer_pair_id
      WHERE t.transfer_state = 'candidate' AND pair.transfer_state = 'candidate'
        AND pair.transfer_pair_id = t.id AND t.id < pair.id
      ORDER BY MIN(t.date, pair.date), t.id
    `).all() as TransferCandidate[];
  }
  decideTransfer(id: string, state: "confirmed" | "rejected", now = new Date()): { id: string; pairId: string; state: "confirmed" | "rejected" } {
    const rebuiltAt = now.toISOString();
    return this.transaction(() => {
      const row = this.db.prepare(`
        SELECT id, date, transfer_state state, transfer_pair_id pairId
        FROM transactions WHERE id = ?
      `).get(id) as { id: string; date: string; state: string; pairId: string | null } | undefined;
      if (!row) throw new Error(`unknown transaction: ${id}`);
      if (row.state !== "candidate" || !row.pairId) throw new Error(`transaction is not a transfer candidate: ${id}`);

      const pair = this.db.prepare(`
        SELECT date, transfer_state state, transfer_pair_id pairId
        FROM transactions WHERE id = ?
      `).get(row.pairId) as { date: string; state: string; pairId: string | null } | undefined;
      if (!pair || pair.state !== "candidate" || pair.pairId !== id) throw new Error(`transfer pair is inconsistent: ${id}`);

      const update = this.db.prepare(`UPDATE transactions SET transfer_state = ? WHERE id = ? AND transfer_state = 'candidate'`);
      const left = update.run(state, id);
      const right = update.run(state, row.pairId);
      if (left.changes !== 1 || right.changes !== 1) throw new Error(`transfer pair changed during ${state}`);
      this.rebuildMonthlySummariesInternal([row.date.slice(0, 7), pair.date.slice(0, 7)], rebuiltAt);
      return { id, pairId: row.pairId, state };
    });
  }
  networth(range: NetworthRange = {}): Array<{date: string; currency: string; amount: number}> {
    validateNetworthRange(range);
    return this.db.prepare(`
      WITH dates AS (
        SELECT DISTINCT date
        FROM balance_snapshots
        WHERE (@from IS NULL OR date >= @from) AND (@to IS NULL OR date <= @to)
      ), account_dates AS (
        SELECT dates.date, accounts.account_id, accounts.currency
        FROM dates
        CROSS JOIN (
          SELECT DISTINCT balance.account_id, account.currency
          FROM balance_snapshots balance
          JOIN accounts account ON account.id = balance.account_id
        ) accounts
      ), carried_balances AS (
        SELECT account_dates.date, account_dates.currency,
          (SELECT amount FROM balance_snapshots
           WHERE account_id = account_dates.account_id AND date <= account_dates.date
           ORDER BY date DESC LIMIT 1) amount
        FROM account_dates
      )
      SELECT date, currency, SUM(amount) amount
      FROM carried_balances
      WHERE amount IS NOT NULL
      GROUP BY date, currency
      ORDER BY date, currency
    `).all({ from: range.from ?? null, to: range.to ?? null }) as Array<{date:string;currency:string;amount:number}>;
  }
}

function validateMonthlyAmounts(totalIncome: number, totalExpense: number, currency: string): void {
  const balance = totalIncome + totalExpense;
  if (!Number.isSafeInteger(totalIncome) || totalIncome < 0 ||
      !Number.isSafeInteger(totalExpense) || totalExpense > 0 || !Number.isSafeInteger(balance)) {
    throw new Error(`monthly summary exceeds safe integer range for ${currency}`);
  }
}

function normalizeYearMonths(yearMonths: Iterable<string>): string[] {
  const months = [...new Set(yearMonths)].sort();
  for (const month of months) {
    const timestamp = /^\d{4}-\d{2}$/.test(month) ? Date.parse(`${month}-01T00:00:00Z`) : Number.NaN;
    if (Number.isNaN(timestamp) || new Date(timestamp).toISOString().slice(0, 7) !== month) {
      throw new Error(`invalid year-month: ${month}`);
    }
  }
  return months;
}

function validateNetworthRange(range: NetworthRange): void {
  if (range.from) validateDate("--from", range.from);
  if (range.to) validateDate("--to", range.to);
  if (range.from && range.to && range.from > range.to) {
    throw new Error("--from must be on or before --to");
  }
}

function validateDate(option: string, value: string): void {
  const timestamp = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw new Error(`${option} must be a valid date in YYYY-MM-DD format`);
  }
}

export function transactionId(row: Pick<LegacyTransaction, "accountId" | "date" | "content" | "amount" | "dedupeKey">): string {
  if (row.dedupeKey !== undefined) {
    return crypto.createHash("sha256").update(`dedupe-key\u0000${row.accountId}\u0000${row.dedupeKey}`).digest("hex");
  }
  return crypto.createHash("sha256").update(`${row.accountId}\u0000${row.date}\u0000${row.amount}\u0000${row.content}`).digest("hex");
}
