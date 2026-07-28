import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import iconv from "iconv-lite";
import { Repository, transactionId, type StoredTransactionIdentity } from "../store/repository.js";

const SOURCE = "mf-legacy";
const INSTITUTION_NAME = "MoneyForward legacy";

export type MfLegacyImportOptions = {
  rawRoot: string;
  date?: string;
  now?: Date;
};

type ImportResult = {
  transactions: number;
  balances: number;
  rawRef: string;
  sha256: string;
};

type ArchivedInput = {
  absolutePath: string;
  stablePath: string;
  rawRef: string;
  sha256: string;
  expected: Buffer;
  linked: boolean;
};

type ParsedTransaction = {
  accountName: string;
  legacyAccountId: string;
  date: string;
  content: string;
  amount: number;
  categoryLarge: string;
  categoryMedium: string;
  memo: string;
  dedupeKey: string;
};

type ParsedAsset = {
  date: string;
  assetType: string;
  name: string;
  amount: number;
};

export function importLegacyDatabase(
  file: string,
  repository: Repository,
  options: MfLegacyImportOptions,
): ImportResult {
  const context = importContext(options);
  return withDatabaseSnapshot(file, options.rawRoot, context.date, (archived) => {
    const legacy = new Database(archived.stablePath, { readonly: true, fileMustExist: true });
    try {
      const transactions = readLegacyTransactions(legacy);
      const assets = readLegacyAssets(legacy);
      writeImport(repository, transactions, assets, archived, context.fetchedAt);
      return { transactions: transactions.length, balances: assets.length, rawRef: archived.rawRef, sha256: archived.sha256 };
    } finally {
      legacy.close();
    }
  });
}

export function importMfCsv(
  file: string,
  repository: Repository,
  options: MfLegacyImportOptions,
): ImportResult {
  const context = importContext(options);
  return withExactFile(file, options.rawRoot, context.date, "csv", (archived) => {
    const transactions = readCsvTransactions(fs.readFileSync(archived.stablePath));
    writeImport(repository, transactions, [], archived, context.fetchedAt);
    return { transactions: transactions.length, balances: 0, rawRef: archived.rawRef, sha256: archived.sha256 };
  });
}

function writeImport(
  repository: Repository,
  transactions: ParsedTransaction[],
  assets: ParsedAsset[],
  archived: ArchivedInput,
  fetchedAt: string,
): void {
  const affectedMonths = new Set(transactions.map((row) => row.date.slice(0, 7)));
  repository.transactionWithMonthlySummaryRebuild(affectedMonths, () => {
    verifyArchivedInput(archived);
    rejectCollapsedAssetLayout(repository, assets);
    repository.claimSyncAttempt(SOURCE, INSTITUTION_NAME, "manual-import", fetchedAt, false);
    for (const row of transactions) {
      const accountId = `${SOURCE}:${row.accountName}`;
      if (assertTransactionIdentity(repository, row)) continue;
      repository.upsertAccount(accountId, SOURCE, row.accountName, "other", "JPY");
      repository.upsertTransaction({
        accountId,
        date: row.date,
        content: row.content,
        amount: row.amount,
        currency: "JPY",
        categoryLarge: row.categoryLarge,
        categoryMedium: row.categoryMedium,
        memo: row.memo,
        dedupeKey: row.dedupeKey,
        sourceConnector: SOURCE,
        fetchedAt,
        rawRef: archived.rawRef,
      });
    }
    for (const row of assets) {
      const accountId = assetAccountId(row.assetType, row.name);
      repository.upsertAccount(accountId, SOURCE, row.name, assetAccountType(row.assetType), "JPY");
      repository.upsertBalance({
        accountId,
        date: row.date,
        amount: row.amount,
        sourceConnector: SOURCE,
        fetchedAt,
        rawRef: archived.rawRef,
      });
    }
    repository.markSyncSuccess(SOURCE, fetchedAt);
    verifyArchivedInput(archived);
  }, new Date(fetchedAt));
}

function assertTransactionIdentity(repository: Repository, row: ParsedTransaction): boolean {
  const accountId = `${SOURCE}:${row.accountName}`;
  const legacyId = transactionId({ accountId: row.legacyAccountId, date: row.date, content: row.content, amount: row.amount });
  const currentId = currentTransactionId(row, accountId);
  const legacy = repository.transactionIdentity(legacyId);
  if (legacyId !== currentId && legacy?.sourceConnector === SOURCE && legacy.accountId === row.legacyAccountId) {
    throw new Error("legacy mf transaction layout requires manual repair");
  }
  const current = repository.transactionIdentity(currentId);
  if (current !== undefined) {
    const account = repository.accountIdentity(accountId);
    if (!sameTransaction(current, row, accountId) || account?.institutionId !== SOURCE || account.currency !== "JPY") {
      throw new Error("mf-legacy transaction identity conflict");
    }
  }
  return current !== undefined;
}

function currentTransactionId(row: ParsedTransaction, accountId: string): string {
  return transactionId({ accountId, date: row.date, content: row.content, amount: row.amount, dedupeKey: row.dedupeKey });
}

function sameTransaction(existing: StoredTransactionIdentity, row: ParsedTransaction, accountId: string): boolean {
  return existing.accountId === accountId && existing.date === row.date && existing.content === row.content &&
    existing.amount === row.amount && existing.currency === "JPY" && existing.categoryLarge === row.categoryLarge &&
    existing.categoryMedium === row.categoryMedium && existing.memo === row.memo && existing.sourceConnector === SOURCE;
}

function readLegacyTransactions(legacy: Database.Database): ParsedTransaction[] {
  const columns = tableColumns(legacy, "transactions");
  requireColumns(columns, ["date", "content", "amount"]);
  const sourceId = columns.has("id") ? "id" : "NULL";
  const order = columns.has("id") ? "id" : "rowid";
  const rows = legacy.prepare(`
    SELECT ${sourceId} source_id, date, content, amount,
      ${optionalColumn(columns, "category_large")} category_large,
      ${optionalColumn(columns, "category_medium")} category_medium,
      ${optionalColumn(columns, "account_name")} account_name,
      ${optionalColumn(columns, "memo")} memo
    FROM transactions ORDER BY ${order}
  `).all() as Array<Record<string, unknown>>;
  return normalizedTransactions(rows, "mf-legacy-db");
}

function readLegacyAssets(legacy: Database.Database): ParsedAsset[] {
  const columns = tableColumns(legacy, "assets");
  requireColumns(columns, ["date", "asset_type", "name", "amount"]);
  const assets = (legacy.prepare("SELECT date,asset_type,name,amount FROM assets ORDER BY date,asset_type,name,amount").all() as Array<Record<string, unknown>>)
    .map((row) => ({
      date: parseDate(row.date),
      assetType: requiredText(row.asset_type),
      name: requiredText(row.name),
      amount: parseAmount(row.amount),
    }));
  const snapshots = new Set<string>();
  for (const asset of assets) {
    const key = `${assetAccountId(asset.assetType, asset.name)}\0${asset.date}`;
    if (snapshots.has(key)) throw new Error("duplicate mf-legacy asset snapshot");
    snapshots.add(key);
  }
  return assets;
}

function readCsvTransactions(bytes: Buffer): ParsedTransaction[] {
  const rows = parseCsv(decodeCsv(bytes)).filter(nonEmptyRow);
  const header = rows.shift()?.map(normalizeText);
  if (!header?.length) throw new Error("invalid mf-legacy CSV");
  if (new Set(header).size !== header.length) throw new Error("invalid mf-legacy CSV header");
  for (const required of ["date", "content", "amount"]) {
    if (!header.includes(required)) throw new Error("invalid mf-legacy CSV header");
  }
  const records = rows.map((values) => {
    if (values.length > header.length) throw new Error("invalid mf-legacy CSV row");
    return Object.fromEntries(header.map((column, index) => [column, values[index] ?? ""]));
  });
  return normalizedTransactions(records, "mf-legacy-csv");
}

function normalizedTransactions(rows: Array<Record<string, unknown>>, source: string): ParsedTransaction[] {
  const occurrences = new Map<string, number>();
  return rows.map((row) => {
    const sourceAccountName = optionalText(row.account_name);
    const normalized = {
      accountName: sourceAccountName || "MoneyForward",
      legacyAccountId: `${SOURCE}:${sourceAccountName || (source === "mf-legacy-db" ? "default" : "csv")}`,
      date: parseDate(row.date),
      content: requiredText(row.content),
      amount: parseAmount(row.amount),
      categoryLarge: optionalText(row.category_large) || "未分類",
      categoryMedium: optionalText(row.category_medium) || "未分類",
      memo: optionalText(row.memo),
    };
    const canonical = JSON.stringify([
      normalized.accountName,
      normalized.date,
      normalized.content,
      normalized.amount,
      normalized.categoryLarge,
      normalized.categoryMedium,
      normalized.memo,
    ]);
    const sourceId = row.source_id === null || row.source_id === undefined ? "" : optionalText(row.source_id);
    let dedupeKey: string;
    if (sourceId) {
      dedupeKey = `${source}:id:${sourceId}`;
    } else {
      const ordinal = (occurrences.get(canonical) ?? 0) + 1;
      occurrences.set(canonical, ordinal);
      dedupeKey = `${source}:canonical:${hash(Buffer.from(canonical))}:${ordinal}`;
    }
    return { ...normalized, dedupeKey };
  });
}

function rejectCollapsedAssetLayout(repository: Repository, assets: ParsedAsset[]): void {
  for (const assetType of new Set(assets.map((asset) => asset.assetType))) {
    if (repository.accountIdentity(`${SOURCE}:asset:${assetType}`) !== undefined) {
      throw new Error("legacy mf asset layout requires manual repair");
    }
  }
}

function assetAccountId(assetType: string, name: string): string {
  return `${SOURCE}:asset:v2:${hash(Buffer.from(JSON.stringify([assetType, name]))).slice(0, 24)}`;
}

function assetAccountType(assetType: string): string {
  if (assetType === "預金") return "bank";
  if (assetType === "投資") return "securities";
  return "other";
}

function withDatabaseSnapshot<T>(
  file: string,
  rawRoot: string,
  date: string,
  consume: (archived: ArchivedInput) => T,
): T {
  const directory = archiveDirectory(rawRoot, date);
  const temporary = path.join(directory, `.snapshot-${process.pid}-${crypto.randomUUID()}.db`);
  try {
    const source = new Database(file, { readonly: true, fileMustExist: true });
    try {
      source.prepare("VACUUM INTO ?").run(temporary);
    } finally {
      source.close();
    }
    fs.chmodSync(temporary, 0o600);
    syncFile(temporary);
    const bytes = fs.readFileSync(temporary);
    const archived = publishTemporary(temporary, rawRoot, date, hash(bytes), "db", bytes);
    verifyArchivedInput(archived);
    return consume(archived);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function withExactFile<T>(
  file: string,
  rawRoot: string,
  date: string,
  extension: string,
  consume: (archived: ArchivedInput) => T,
): T {
  const bytes = fs.readFileSync(file);
  const directory = archiveDirectory(rawRoot, date);
  const temporary = path.join(directory, `.input-${process.pid}-${crypto.randomUUID()}`);
  try {
    fs.writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600 });
    syncFile(temporary);
    const archived = publishTemporary(temporary, rawRoot, date, hash(bytes), extension, bytes);
    verifyArchivedInput(archived);
    return consume(archived);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function publishTemporary(
  temporary: string,
  rawRoot: string,
  date: string,
  sha256: string,
  extension: string,
  expected: Buffer,
): ArchivedInput {
  const rawRef = path.posix.join(SOURCE, date, `${sha256}.${extension}`);
  const absolutePath = path.join(rawRoot, ...rawRef.split("/"));
  let linked = false;
  try {
    fs.linkSync(temporary, absolutePath);
    linked = true;
    syncDirectory(path.dirname(absolutePath));
  } catch (error) {
    if (!isAlreadyExists(error) || !equalFile(absolutePath, expected)) {
      throw new Error("mf-legacy raw archive integrity check failed");
    }
  }
  return { absolutePath, stablePath: temporary, rawRef, sha256, expected, linked };
}

function verifyArchivedInput(archived: ArchivedInput): void {
  if (!equalFile(archived.stablePath, archived.expected) || !equalFile(archived.absolutePath, archived.expected)) {
    throw new Error("mf-legacy raw archive integrity check failed");
  }
  if (archived.linked) {
    const stable = fs.lstatSync(archived.stablePath);
    const published = fs.lstatSync(archived.absolutePath);
    if (stable.dev !== published.dev || stable.ino !== published.ino) {
      throw new Error("mf-legacy raw archive integrity check failed");
    }
  }
}

function archiveDirectory(rawRoot: string, date: string): string {
  fs.mkdirSync(rawRoot, { recursive: true, mode: 0o700 });
  const canonicalRoot = fs.realpathSync(rawRoot);
  const sourceDirectory = path.join(rawRoot, SOURCE);
  fs.mkdirSync(sourceDirectory, { recursive: true, mode: 0o700 });
  assertInsideRawRoot(canonicalRoot, fs.realpathSync(sourceDirectory));
  const directory = path.join(sourceDirectory, date);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const canonicalDirectory = fs.realpathSync(directory);
  assertInsideRawRoot(canonicalRoot, canonicalDirectory);
  return directory;
}

function assertInsideRawRoot(canonicalRoot: string, candidate: string): void {
  const relative = path.relative(canonicalRoot, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("invalid mf-legacy raw archive root");
}

function equalFile(file: string, expected: Buffer): boolean {
  try {
    if (!fs.lstatSync(file).isFile()) return false;
    const actual = fs.readFileSync(file);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function syncFile(file: string): void {
  const descriptor = fs.openSync(file, "r");
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function syncDirectory(directory: string): void {
  const descriptor = fs.openSync(directory, "r");
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

function tableColumns(legacy: Database.Database, table: string): Set<string> {
  return new Set((legacy.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((column) => column.name));
}

function requireColumns(columns: Set<string>, required: string[]): void {
  if (required.some((column) => !columns.has(column))) throw new Error("invalid mf-legacy database schema");
}

function optionalColumn(columns: Set<string>, column: string): string {
  return columns.has(column) ? column : "NULL";
}

function parseCsv(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  const finishField = () => { row.push(field); field = ""; closedQuote = false; };
  const finishRow = () => { finishField(); rows.push(row); row = []; };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === "\"") {
        if (source[index + 1] === "\"") { field += "\""; index += 1; }
        else { quoted = false; closedQuote = true; }
      } else field += char;
      continue;
    }
    if (closedQuote && char !== "," && char !== "\r" && char !== "\n") throw new Error("invalid mf-legacy CSV quote");
    if (char === "\"") {
      if (field !== "") throw new Error("invalid mf-legacy CSV quote");
      quoted = true;
    } else if (char === ",") finishField();
    else if (char === "\n") finishRow();
    else if (char === "\r") {
      if (source[index + 1] === "\n") index += 1;
      finishRow();
    } else field += char;
  }
  if (quoted) throw new Error("invalid mf-legacy CSV quote");
  if (field !== "" || row.length) finishRow();
  return rows;
}

function decodeCsv(bytes: Buffer): string {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    throw new Error("unsupported mf-legacy CSV encoding");
  }
  const utf8 = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(utf8);
  } catch {
    source = iconv.decode(bytes, "cp932");
    if (source.includes("\uFFFD") || !iconv.encode(source, "cp932").equals(bytes)) {
      throw new Error("unsupported mf-legacy CSV encoding");
    }
  }
  if (source.includes("\0")) throw new Error("invalid mf-legacy CSV");
  return source.replace(/^\uFEFF/, "");
}

function parseDate(value: unknown): string {
  const date = requiredText(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("invalid mf-legacy date");
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new Error("invalid mf-legacy date");
  }
  return date;
}

function parseAmount(value: unknown): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("invalid mf-legacy amount");
    return value;
  }
  const text = requiredText(value);
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) throw new Error("invalid mf-legacy amount");
  const amount = Number(text.replaceAll(",", ""));
  if (!Number.isSafeInteger(amount)) throw new Error("invalid mf-legacy amount");
  return amount;
}

function requiredText(value: unknown): string {
  const text = optionalText(value);
  if (!text) throw new Error("missing mf-legacy value");
  return text;
}

function optionalText(value: unknown): string {
  return value === null || value === undefined ? "" : normalizeText(String(value));
}

function normalizeText(value: string): string {
  return value.trim().normalize("NFC");
}

function nonEmptyRow(row: string[]): boolean {
  return row.some((field) => normalizeText(field) !== "");
}

function hash(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function importContext(options: MfLegacyImportOptions): { date: string; fetchedAt: string } {
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new Error("invalid mf-legacy import time");
  const date = options.date ?? new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  parseDate(date);
  return { date, fetchedAt: now.toISOString() };
}
