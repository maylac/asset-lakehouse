import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import iconv from "iconv-lite";
import type { Connector, NormalizedRecord, RawArtifact } from "../types.js";

type Currency = "JPY" | "USD";
type PositionRecord = Extract<NormalizedRecord, { kind: "position" }>;
type PortfolioPagination = { total?: number; from?: number; to?: number; page?: number };
type SbiConfig = {
  executionsFile?: string;
  portfolioFile?: string;
  accountId?: string;
  currency?: string;
  asOfDate?: string;
  expectedSections?: readonly string[];
};
type AccountConfig = { accountId: string; currency: Currency; asOfDate: string; expectedSections: string[] };
type ManifestFile = { file: string; sha256: string };
type SbiManifest = {
  schemaVersion: 1;
  connector: "sbi-securities";
  accountId: string;
  currency: Currency;
  asOfDate: string;
  expectedSections: string[];
  executions: ManifestFile;
  portfolio: ManifestFile;
};

const EXECUTION_FOREIGN_HEADER = ["国内約定日", "通貨", "銘柄名", "取引", "預り区分", "約定数量", "約定単価", "受渡金額"];
const EXECUTION_FUND_HEADER = ["約定日", "ファンド名", "預り区分", "取引種別", "課税", "約定数量", "約定単価", "手数料/諸経費等", "税額", "受渡日", "受渡金額"];
const STOCK_HEADERS = [
  ["銘柄（コード）", "買付日", "数量", "参考単価", "取得単価", "現在値", "前日比", "前日比（％）", "損益", "損益（％）", "評価額"],
  ["銘柄（コード）", "買付日", "数量", "取得単価", "現在値", "前日比", "前日比（％）", "損益", "損益（％）", "評価額"],
];
const FUND_HEADERS = [
  ["ファンド名", "買付日", "数量", "参考単価", "取得単価", "現在値", "前日比", "前日比（％）", "損益", "損益（％）", "評価額"],
  ["ファンド名", "買付日", "数量", "取得単価", "現在値", "前日比", "前日比（％）", "損益", "損益（％）", "評価額"],
];
const SUMMARY_HEADER = ["評価額", "含み損益", "含み損益（％）", "前日比", "前日比（％）"];

export function createSbiSecuritiesConnector(config: SbiConfig): Connector {
  return {
    id: "sbi-securities",
    type: "manual-import",
    strictAccountIdentity: true,
    async fetch(ctx) {
      const account = validateAccountConfig(config);
      const executionsFile = required(config.executionsFile, "SBI_EXECUTIONS_CSV");
      const portfolioFile = required(config.portfolioFile, "SBI_PORTFOLIO_CSV");
      await fs.mkdir(ctx.rawDir, { recursive: true });
      const executions = await archiveFile("executions", executionsFile, ctx.rawDir);
      const portfolio = await archiveFile("portfolio", portfolioFile, ctx.rawDir);
      const manifest: SbiManifest = {
        schemaVersion: 1,
        connector: "sbi-securities",
        accountId: account.accountId,
        currency: account.currency,
        asOfDate: account.asOfDate,
        expectedSections: account.expectedSections,
        executions: { file: path.basename(executions.path), sha256: hash(await fs.readFile(executions.path)) },
        portfolio: { file: path.basename(portfolio.path), sha256: hash(await fs.readFile(portfolio.path)) },
      };
      const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      const manifestArtifact = await archiveBytes("manifest", manifestBytes, ctx.rawDir, "json");
      return [executions, portfolio, manifestArtifact];
    },
    async parse(artifacts) {
      return parseBundles(artifacts);
    },
  };
}

export const sbiSecuritiesConnector = createSbiSecuritiesConnector({
  executionsFile: process.env.SBI_EXECUTIONS_CSV,
  portfolioFile: process.env.SBI_PORTFOLIO_CSV,
  accountId: process.env.SBI_ACCOUNT_ID,
  currency: process.env.SBI_ACCOUNT_CURRENCY,
  asOfDate: process.env.SBI_AS_OF_DATE,
  expectedSections: process.env.SBI_EXPECTED_SECTIONS?.split("|").map((section) => section.trim()).filter(Boolean),
});

async function archiveFile(role: string, source: string, rawDir: string): Promise<RawArtifact> {
  const bytes = await fs.readFile(source);
  return archiveBytes(role, bytes, rawDir, "csv");
}

async function archiveBytes(role: string, bytes: Buffer, rawDir: string, kind: RawArtifact["kind"]): Promise<RawArtifact> {
  const target = path.join(rawDir, `${role}-${hash(bytes)}.${kind}`);
  try {
    await fs.writeFile(target, bytes, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!(await fs.readFile(target)).equals(bytes)) throw new Error(`raw hash collision for ${path.basename(target)}`);
  }
  return { path: target, kind, fetchedAt: new Date().toISOString() };
}

async function parseBundles(artifacts: RawArtifact[]): Promise<NormalizedRecord[]> {
  const byName = new Map(artifacts.map((artifact) => [path.basename(artifact.path), artifact]));
  if (byName.size !== artifacts.length) throw new Error("duplicate SBI raw artifact filename");
  const manifests = artifacts.filter((artifact) => artifact.kind === "json").sort((left, right) => left.path.localeCompare(right.path));
  if (!manifests.length) throw new Error("SBI raw manifest is required");
  const referenced = new Set<string>();
  const transactions: NormalizedRecord[] = [];
  const portfolioRecords: NormalizedRecord[] = [];
  const positionKeys = new Set<string>();
  const balanceKeys = new Set<string>();
  const parsedExecutions = new Set<string>();
  const parsedPortfolios = new Set<string>();

  for (const manifestArtifact of manifests) {
    const manifestBytes = await fs.readFile(manifestArtifact.path);
    const expectedManifestName = `manifest-${hash(manifestBytes)}.json`;
    if (path.basename(manifestArtifact.path) !== expectedManifestName) {
      throw new Error(`SBI raw manifest hash mismatch: ${path.basename(manifestArtifact.path)}`);
    }
    const manifest = parseManifest(manifestBytes.toString("utf8"));
    const account = validateAccountConfig(manifest);
    const executions = await referencedCsv(manifest.executions, byName, referenced);
    const portfolio = await referencedCsv(manifest.portfolio, byName, referenced);
    const executionKey = `${account.accountId}\u0000${account.currency}\u0000${manifest.executions.sha256}`;
    if (!parsedExecutions.has(executionKey)) {
      transactions.push(...parseExecutions(await fs.readFile(executions.path), account, executions.path));
      parsedExecutions.add(executionKey);
    }
    const sectionContract = [...account.expectedSections].sort().join("\u0000");
    const portfolioKey = `${account.accountId}\u0000${account.currency}\u0000${account.asOfDate}\u0000${sectionContract}\u0000${manifest.portfolio.sha256}`;
    if (parsedPortfolios.has(portfolioKey)) continue;
    parsedPortfolios.add(portfolioKey);
    for (const record of parsePortfolio(await fs.readFile(portfolio.path), account, portfolio.path)) {
      if (record.kind === "position") {
        const key = `${record.accountId}\u0000${record.date}\u0000${record.symbol}`;
        if (positionKeys.has(key)) throw new Error(`duplicate SBI portfolio position: ${record.accountId}/${record.date}/${record.symbol}`);
        positionKeys.add(key);
      } else if (record.kind === "balance") {
        const key = `${record.accountId}\u0000${record.date}`;
        if (balanceKeys.has(key)) throw new Error(`duplicate SBI portfolio balance: ${record.accountId}/${record.date}`);
        balanceKeys.add(key);
      }
      portfolioRecords.push(record);
    }
  }

  for (const artifact of artifacts) {
    if (artifact.kind === "json") continue;
    if (!referenced.has(path.basename(artifact.path))) throw new Error(`unreferenced SBI raw artifact: ${path.basename(artifact.path)}`);
  }
  return [
    ...transactions.sort((left, right) => (left.dedupeKey ?? "").localeCompare(right.dedupeKey ?? "")),
    ...portfolioRecords.sort(comparePortfolioRecords),
  ];
}

function parseManifest(source: string): SbiManifest {
  let value: unknown;
  try { value = JSON.parse(source); } catch { throw new Error("invalid SBI raw manifest JSON"); }
  const manifest = value as Partial<SbiManifest>;
  if (manifest.schemaVersion !== 1 || manifest.connector !== "sbi-securities" ||
      typeof manifest.accountId !== "string" || typeof manifest.currency !== "string" ||
      typeof manifest.asOfDate !== "string" || !Array.isArray(manifest.expectedSections) ||
      !manifest.expectedSections.every((section) => typeof section === "string") ||
      !isManifestFile(manifest.executions) || !isManifestFile(manifest.portfolio)) {
    throw new Error("unsupported SBI raw manifest");
  }
  return manifest as SbiManifest;
}

function isManifestFile(value: unknown): value is ManifestFile {
  const file = value as Partial<ManifestFile> | undefined;
  return typeof file?.file === "string" && path.basename(file.file) === file.file &&
    typeof file.sha256 === "string" && /^[a-f0-9]{64}$/.test(file.sha256);
}

async function referencedCsv(file: ManifestFile, artifacts: Map<string, RawArtifact>, referenced: Set<string>): Promise<RawArtifact> {
  const artifact = artifacts.get(file.file);
  if (!artifact || artifact.kind !== "csv") throw new Error(`missing SBI raw artifact: ${file.file}`);
  if (hash(await fs.readFile(artifact.path)) !== file.sha256) throw new Error(`SBI raw hash mismatch: ${file.file}`);
  referenced.add(file.file);
  return artifact;
}

function parseExecutions(bytes: Buffer, account: AccountConfig, sourceArtifact: string): NormalizedRecord[] {
  const rows = parseCsv(decodeCsv(bytes));
  const foreignHeader = findExactRow(rows, EXECUTION_FOREIGN_HEADER);
  const fundHeader = findExactRow(rows, EXECUTION_FUND_HEADER);
  if ((foreignHeader === undefined) === (fundHeader === undefined)) throw new Error("unsupported or ambiguous SBI execution CSV header");
  const headerIndex = foreignHeader ?? fundHeader!;
  for (const row of rows.slice(0, headerIndex).filter(nonEmptyRow)) {
    if (row.length > 2) throw new Error("unsupported SBI execution preamble row");
  }
  const header = rows[headerIndex].map(normalizeText);
  const ordinalByCanonical = new Map<string, number>();
  const records: NormalizedRecord[] = [];
  for (const row of rows.slice(headerIndex + 1)) {
    if (!nonEmptyRow(row)) continue;
    if (row.length !== header.length) throw new Error("ragged SBI execution CSV row");
    const values = Object.fromEntries(header.map((column, index) => [column, normalizeText(row[index])]));
    const date = parseDate(value(values, foreignHeader !== undefined ? "国内約定日" : "約定日"));
    const rowCurrency = foreignHeader !== undefined ? parseCurrency(value(values, "通貨")) : account.currency;
    if (rowCurrency !== account.currency) throw new Error(`SBI execution currency mismatch: ${rowCurrency} != ${account.currency}`);
    const custody = custodySuffix(value(values, "預り区分"));
    const accountId = `${account.accountId}:${custody}`;
    const trade = value(values, foreignHeader !== undefined ? "取引" : "取引種別");
    const name = value(values, foreignHeader !== undefined ? "銘柄名" : "ファンド名");
    const settlement = parseMinor(value(values, "受渡金額"), rowCurrency);
    const amount = signedSettlement(trade, settlement);
    const canonical = JSON.stringify(header.map((column) => normalizeText(values[column])));
    const ordinal = (ordinalByCanonical.get(canonical) ?? 0) + 1;
    ordinalByCanonical.set(canonical, ordinal);
    records.push({
      kind: "transaction",
      accountId,
      date,
      amount,
      content: `${trade} ${name}`,
      currency: rowCurrency,
      category: "投資",
      dedupeKey: `sbi-executions:${hash(Buffer.from(canonical))}:${ordinal}`,
      sourceArtifact: path.resolve(sourceArtifact),
    });
  }
  return records;
}

function parsePortfolio(bytes: Buffer, account: AccountConfig, sourceArtifact: string): NormalizedRecord[] {
  const rows = parseCsv(decodeCsv(bytes));
  const asOf = portfolioDate(rows, account.asOfDate);
  const sections = new Set<string>();
  const positions = new Map<string, PositionRecord>();
  const evaluationByAccount = new Map<string, number>();
  const sectionsByAccount = new Map<string, string[]>();
  const priceByKey = new Map<string, NormalizedRecord>();
  let sawSection = false;
  let grandTotal = 0;
  let grandTotalSummary: number | undefined;
  const pagination: PortfolioPagination = {};

  for (let index = 0; index < rows.length;) {
    const row = rows[index];
    if (!nonEmptyRow(row)) { index += 1; continue; }
    if (singleCell(row) === "総合計") {
      if (!sawSection) throw new Error("SBI portfolio grand total appears before sections");
      const summary = parseSummary(rows, index + 1, account.currency, "総合計");
      grandTotalSummary = summary.amount;
      index = summary.nextIndex;
      while (index < rows.length && !nonEmptyRow(rows[index])) index += 1;
      if (index !== rows.length) throw new Error(`unsupported SBI portfolio row after grand total: ${rows[index].join(",")}`);
      break;
    }
    const section = sectionName(row);
    if (!section) {
      if (isWrapperSection(row)) throw new Error(`unsupported SBI portfolio wrapper section: ${singleCell(row)}`);
      if (!sawSection && row.length <= 2) {
        capturePortfolioPagination(row, pagination);
        index += 1;
        continue;
      }
      throw new Error(`unsupported SBI portfolio row outside section: ${row.join(",")}`);
    }
    sawSection = true;
    if (!account.expectedSections.includes(section)) throw new Error(`unexpected SBI portfolio section: ${section}`);
    if (sections.has(section)) throw new Error(`duplicate SBI portfolio section: ${section}`);
    sections.add(section);
    const sectionInfo = parseSection(section, account.currency);
    index += 1;
    while (index < rows.length && !nonEmptyRow(rows[index])) index += 1;
    if (index >= rows.length) throw new Error(`missing header for SBI portfolio section: ${section}`);
    const header = rows[index].map(normalizeText);
    if (!portfolioHeaderMatches(sectionInfo.kind, header)) throw new Error(`unsupported SBI portfolio header for ${section}`);
    index += 1;
    const accountId = `${account.accountId}:${sectionInfo.custody}`;
    sectionsByAccount.set(accountId, [...(sectionsByAccount.get(accountId) ?? []), section]);
    let sectionTotal = 0;

    while (index < rows.length && singleCell(rows[index]) !== sectionSummaryLabel(section)) {
      const data = rows[index];
      index += 1;
      if (!nonEmptyRow(data)) continue;
      if (sectionName(data) || singleCell(data) === "総合計") {
        throw new Error(`missing SBI portfolio summary for ${section}`);
      }
      if (data.length !== header.length) throw new Error(`ragged SBI portfolio row in ${section}`);
      const values = Object.fromEntries(header.map((column, columnIndex) => [column, normalizeText(data[columnIndex])]));
      const parsed = sectionInfo.kind === "stock"
        ? parseStockPosition(values, accountId, account.currency, asOf, sourceArtifact)
        : parseFundPosition(values, accountId, account.currency, asOf, sourceArtifact);
      const expectedValue = parseMinor(value(values, "評価額"), account.currency);
      const normalizedValue = parsed.position.quantity * parsed.position.currentPrice!;
      if (!Number.isSafeInteger(normalizedValue) || normalizedValue !== expectedValue) {
        throw new Error(`SBI portfolio valuation mismatch for ${parsed.position.symbol}`);
      }
      sectionTotal = safeAdd(sectionTotal, expectedValue);
      const positionKey = `${parsed.position.accountId}\u0000${parsed.position.date}\u0000${parsed.position.symbol}`;
      const existingPosition = positions.get(positionKey);
      positions.set(positionKey, existingPosition ? mergePositionLots(existingPosition, parsed.position) : parsed.position);
      const priceKey = `${parsed.price.symbol}\u0000${parsed.price.date}\u0000${parsed.price.currency}`;
      const existingPrice = priceByKey.get(priceKey);
      if (existingPrice && existingPrice.kind === "price" && existingPrice.price !== parsed.price.price) {
        throw new Error(`conflicting SBI portfolio price for ${parsed.price.symbol}`);
      }
      priceByKey.set(priceKey, parsed.price);
    }
    if (index >= rows.length) throw new Error(`missing SBI portfolio summary for ${section}`);
    const summary = parseSummary(rows, index + 1, account.currency, section);
    if (summary.amount !== sectionTotal) {
      throw new Error(`SBI portfolio section total mismatch for ${section}: ${summary.amount} != ${sectionTotal}`);
    }
    evaluationByAccount.set(accountId, safeAdd(evaluationByAccount.get(accountId) ?? 0, sectionTotal));
    grandTotal = safeAdd(grandTotal, sectionTotal);
    index = summary.nextIndex;
  }

  const actualSections = [...sections].sort();
  const expectedSections = [...account.expectedSections].sort();
  if (JSON.stringify(actualSections) !== JSON.stringify(expectedSections)) {
    throw new Error(`SBI portfolio sections mismatch: ${actualSections.join("|")} != ${expectedSections.join("|")}`);
  }
  if (grandTotalSummary === undefined) throw new Error("SBI portfolio grand total is required");
  if (grandTotalSummary !== grandTotal) {
    throw new Error(`SBI portfolio grand total mismatch: ${grandTotalSummary} != ${grandTotal}`);
  }
  validatePortfolioPagination(pagination);
  const balances: NormalizedRecord[] = [...evaluationByAccount].map(([accountId, amount]) => ({
    kind: "balance", accountId, date: asOf, amount, currency: account.currency,
    sourceArtifact: path.resolve(sourceArtifact),
  }));
  const snapshots: NormalizedRecord[] = [...sectionsByAccount].map(([accountId, accountSections]) => ({
    kind: "positionSnapshot", accountId, date: asOf, currency: account.currency,
    sections: [...accountSections].sort(), sourceArtifact: path.resolve(sourceArtifact),
  }));
  return [...balances, ...snapshots, ...positions.values(), ...priceByKey.values()];
}

function parseStockPosition(values: Record<string, string>, accountId: string, currency: Currency, date: string, sourceArtifact: string) {
  parseDate(value(values, "買付日"));
  const { symbol, name } = stockIdentity(value(values, "銘柄（コード）"), currency);
  const quantity = parseQuantity(value(values, "数量"));
  const acquisitionPrice = parseMinor(value(values, "取得単価"), currency);
  const currentPrice = parseMinor(value(values, "現在値"), currency);
  return positionAndPrice(accountId, currency, date, sourceArtifact, symbol, name, quantity, acquisitionPrice, currentPrice);
}

function parseFundPosition(values: Record<string, string>, accountId: string, currency: Currency, date: string, sourceArtifact: string) {
  const name = value(values, "ファンド名");
  const purchaseDate = value(values, "買付日");
  if (purchaseDate !== "----/--/--") parseDate(purchaseDate);
  const rawUnits = parseQuantity(value(values, "数量"));
  if (!Number.isSafeInteger(rawUnits)) throw new Error(`SBI fund units must be an integer: ${rawUnits}`);
  const quantity = rawUnits / 10_000;
  const acquisitionPrice = parseMinor(value(values, "取得単価"), currency);
  const currentPrice = parseMinor(value(values, "現在値"), currency);
  const symbol = `fund:${hash(Buffer.from(name.normalize("NFC"))).slice(0, 16)}`;
  return positionAndPrice(accountId, currency, date, sourceArtifact, symbol, name, quantity, acquisitionPrice, currentPrice);
}

function positionAndPrice(accountId: string, currency: Currency, date: string, sourceArtifact: string, symbol: string, name: string, quantity: number, acquisitionPrice: number, currentPrice: number) {
  return {
    position: { kind: "position" as const, accountId, date, symbol, name, quantity, acquisitionPrice, currentPrice, currency, sourceArtifact: path.resolve(sourceArtifact) },
    price: { kind: "price" as const, symbol, date, price: currentPrice, currency, sourceArtifact: path.resolve(sourceArtifact) },
  };
}

function mergePositionLots(existing: PositionRecord, incoming: PositionRecord): PositionRecord {
  if (existing.name !== incoming.name || existing.currency !== incoming.currency ||
      existing.currentPrice !== incoming.currentPrice || existing.sourceArtifact !== incoming.sourceArtifact) {
    throw new Error(`conflicting SBI portfolio lots for ${incoming.accountId}/${incoming.symbol}`);
  }
  const quantity = existing.quantity + incoming.quantity;
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`invalid aggregated SBI quantity for ${incoming.symbol}`);
  const existingValue = existing.quantity * existing.currentPrice!;
  const incomingValue = incoming.quantity * incoming.currentPrice!;
  const aggregateValue = quantity * existing.currentPrice!;
  if (!Number.isSafeInteger(existingValue) || !Number.isSafeInteger(incomingValue) ||
      !Number.isSafeInteger(aggregateValue) || aggregateValue !== existingValue + incomingValue) {
    throw new Error(`SBI aggregated valuation is not exact for ${incoming.symbol}`);
  }
  const acquisitionTotal = existing.quantity * existing.acquisitionPrice + incoming.quantity * incoming.acquisitionPrice;
  const weightedPrice = acquisitionTotal / quantity;
  if (!Number.isSafeInteger(acquisitionTotal) || !Number.isSafeInteger(weightedPrice)) {
    throw new Error(`SBI aggregated acquisition price is not an exact minor-unit integer for ${incoming.symbol}`);
  }
  return { ...existing, quantity, acquisitionPrice: weightedPrice };
}

function validateAccountConfig(config: Pick<SbiConfig, "accountId" | "currency" | "asOfDate" | "expectedSections">): AccountConfig {
  const accountId = required(config.accountId, "SBI_ACCOUNT_ID");
  if (!/^sbi-securities:[A-Za-z0-9][A-Za-z0-9_-]*$/.test(accountId)) {
    throw new Error("SBI_ACCOUNT_ID must be a local alias such as sbi-securities:main-jpy");
  }
  const currency = required(config.currency, "SBI_ACCOUNT_CURRENCY").toUpperCase();
  if (currency !== "JPY" && currency !== "USD") throw new Error("SBI_ACCOUNT_CURRENCY must be JPY or USD");
  const asOfDate = parseDate(required(config.asOfDate, "SBI_AS_OF_DATE"));
  const expectedSections = config.expectedSections?.map((section) => section.trim()).filter(Boolean) ?? [];
  if (!expectedSections.length || new Set(expectedSections).size !== expectedSections.length) {
    throw new Error("SBI_EXPECTED_SECTIONS must contain unique exact section labels");
  }
  return { accountId, currency, asOfDate, expectedSections };
}

function parseSection(section: string, currency: Currency): { kind: "stock" | "fund"; custody: string } {
  const match = /^(株式|投資信託)（(.+)）$/.exec(section);
  if (!match) throw new Error(`unsupported SBI portfolio section: ${section}`);
  const sectionCurrency: Currency = match[2].includes("米国") ? "USD" : "JPY";
  if (sectionCurrency !== currency) throw new Error(`SBI portfolio currency mismatch in ${section}`);
  return { kind: match[1] === "株式" ? "stock" : "fund", custody: custodySuffix(match[2]) };
}

function custodySuffix(value: string): string {
  const normalized = normalizeText(value);
  const matches = [
    { suffix: "nisa-growth", match: normalized.includes("NISA預り（成長投資枠）") || normalized.includes("NISA成長投資枠") },
    { suffix: "nisa-tsumitate", match: normalized.includes("NISA預り（つみたて投資枠）") || normalized.includes("NISAつみたて投資枠") },
    { suffix: "tokutei", match: normalized === "特定" || normalized.includes("特定預り") },
    { suffix: "ippan", match: normalized === "一般" || normalized.includes("一般預り") },
  ].filter((candidate) => candidate.match);
  if (matches.length !== 1) throw new Error(`unsupported or ambiguous SBI custody type: ${value}`);
  return matches[0].suffix;
}

function portfolioHeaderMatches(kind: "stock" | "fund", header: string[]): boolean {
  const candidates = kind === "fund" ? FUND_HEADERS : STOCK_HEADERS;
  return candidates.some((candidate) => equalRow(header, candidate));
}

function sectionName(row: string[]): string | undefined {
  const cells = row.filter((cell) => normalizeText(cell) !== "");
  if (cells.length !== 1) return undefined;
  const name = normalizeText(cells[0]);
  return /^(株式|投資信託)（.+）$/.test(name) ? name : undefined;
}

function isWrapperSection(row: string[]): boolean {
  const cell = singleCell(row);
  return cell !== undefined && (/^【.+】$/.test(cell) || /^\[.+\]$/.test(cell));
}

function capturePortfolioPagination(row: string[], pagination: PortfolioPagination): void {
  const cell = singleCell(row);
  if (!cell) return;
  let match = /^総件数[:：](\d+)件$/.exec(cell);
  if (match) {
    setPaginationValue(pagination, "total", match[1]);
    return;
  }
  match = /^選択範囲[:：](\d+)[-－](\d+)件$/.exec(cell);
  if (match) {
    setPaginationValue(pagination, "from", match[1]);
    setPaginationValue(pagination, "to", match[2]);
    return;
  }
  match = /^ページ[:：](\d+)$/.exec(cell);
  if (match) setPaginationValue(pagination, "page", match[1]);
}

function setPaginationValue(pagination: PortfolioPagination, key: keyof PortfolioPagination, source: string): void {
  if (pagination[key] !== undefined) throw new Error(`duplicate SBI portfolio pagination metadata: ${key}`);
  const value = Number(source);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`invalid SBI portfolio pagination metadata: ${key}`);
  pagination[key] = value;
}

function validatePortfolioPagination(pagination: PortfolioPagination): void {
  if (Object.values(pagination).every((value) => value === undefined)) return;
  const { total, from, to, page } = pagination;
  if (total === undefined || from === undefined || to === undefined || page === undefined) {
    throw new Error("incomplete SBI portfolio pagination metadata");
  }
  const coversAll = total === 0 ? from === 0 && to === 0 : from === 1 && to === total;
  if (!coversAll || page !== 1) {
    throw new Error(`partial SBI portfolio page is unsupported: total=${total}, range=${from}-${to}, page=${page}`);
  }
}

function portfolioDate(rows: string[][], configuredDate: string): string {
  const dates = new Set<string>();
  for (const row of rows) {
    if (["基準日", "評価日", "作成日"].includes(normalizeText(row[0] ?? "")) && row[1]) dates.add(parseDate(row[1]));
    for (const cell of row) {
      const match = /(\d{4}[/-]\d{1,2}[/-]\d{1,2})\s*現在/.exec(normalizeText(cell));
      if (match) dates.add(parseDate(match[1]));
    }
  }
  for (const date of dates) {
    if (date !== configuredDate) throw new Error(`SBI portfolio as-of date mismatch: ${date} != ${configuredDate}`);
  }
  return configuredDate;
}

function parseSummary(rows: string[][], startIndex: number, currency: Currency, label: string): { amount: number; nextIndex: number } {
  let index = startIndex;
  while (index < rows.length && !nonEmptyRow(rows[index])) index += 1;
  if (index >= rows.length || !equalRow(rows[index].map(normalizeText), SUMMARY_HEADER)) {
    throw new Error(`unsupported SBI portfolio summary header for ${label}`);
  }
  index += 1;
  while (index < rows.length && !nonEmptyRow(rows[index])) index += 1;
  if (index >= rows.length || rows[index].length !== SUMMARY_HEADER.length) {
    throw new Error(`unsupported SBI portfolio summary values for ${label}`);
  }
  const amount = parseMinor(rows[index][0], currency);
  parseMinor(rows[index][1], currency);
  parseDecimal(rows[index][2], `SBI portfolio summary percentage for ${label}`);
  parseMinor(rows[index][3], currency);
  parseDecimal(rows[index][4], `SBI portfolio summary percentage for ${label}`);
  return { amount, nextIndex: index + 1 };
}

function sectionSummaryLabel(section: string): string {
  return `${section.replaceAll("（", "(").replaceAll("）", ")")}合計`;
}

function singleCell(row: string[]): string | undefined {
  const cells = row.map(normalizeText).filter(Boolean);
  return cells.length === 1 ? cells[0] : undefined;
}

function signedSettlement(trade: string, amount: number): number {
  const buy = new Set(["買付", "投信金額買付"]);
  const sell = new Set(["売付", "投信金額解約"]);
  if (buy.has(trade)) return -Math.abs(amount);
  if (sell.has(trade)) return Math.abs(amount);
  throw new Error(`unsupported SBI transaction type: ${trade}`);
}

function parseCurrency(value: string): Currency {
  if (["JPY", "日本円", "円"].includes(value)) return "JPY";
  if (["USD", "米国ドル"].includes(value)) return "USD";
  throw new Error(`unsupported SBI currency: ${value}`);
}

function parseMinor(value: string, currency: Currency): number {
  let normalized = normalizeText(value).replace(/[,_\s　¥￥$＄]/g, "");
  let negative = false;
  if (/^\(.+\)$/.test(normalized)) { negative = true; normalized = normalized.slice(1, -1); }
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(normalized);
  if (!match) throw new Error(`invalid ${currency} amount: ${value}`);
  const exponent = currency === "JPY" ? 0 : 2;
  const fraction = match[3] ?? "";
  if (fraction.length > exponent) throw new Error(`too many decimal places for ${currency}: ${value}`);
  const scale = 10n ** BigInt(exponent);
  let minor = BigInt(match[2]) * scale + BigInt((fraction + "0".repeat(exponent)).slice(0, exponent) || "0");
  if (match[1] === "-" || negative) minor = -minor;
  const result = Number(minor);
  if (!Number.isSafeInteger(result)) throw new Error(`${currency} amount exceeds safe integer range: ${value}`);
  return result;
}

function parseQuantity(value: string): number {
  const normalized = normalizeText(value).replace(/[,\s　]/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) throw new Error(`invalid SBI quantity: ${value}`);
  const quantity = Number(normalized);
  if (!Number.isFinite(quantity) || quantity < 0) throw new Error(`invalid SBI quantity: ${value}`);
  return quantity;
}

function parseDecimal(value: string, label: string): number {
  let normalized = normalizeText(value).replace(/[,\s　]/g, "");
  let negative = false;
  if (/^\(.+\)$/.test(normalized)) { negative = true; normalized = normalized.slice(1, -1); }
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(normalized)) throw new Error(`invalid ${label}: ${value}`);
  const parsed = Number(normalized);
  const result = negative ? -Math.abs(parsed) : parsed;
  if (!Number.isFinite(result)) throw new Error(`invalid ${label}: ${value}`);
  return result;
}

function parseDate(value: string): string {
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(normalizeText(value));
  if (!match) throw new Error(`invalid SBI date: ${value}`);
  const date = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) throw new Error(`invalid SBI date: ${value}`);
  return date;
}

function stockIdentity(value: string, currency: Currency): { symbol: string; name: string } {
  const normalized = normalizeText(value);
  let match = /^(.+?)[（(]([A-Za-z0-9.]+)[）)]$/.exec(normalized);
  let name: string;
  let code: string;
  if (match) {
    [, name, code] = match;
  } else {
    match = /^([A-Za-z0-9.]+)\s+(.+)$/.exec(normalized);
    if (!match) throw new Error(`unsupported SBI stock identity: ${value}`);
    [, code, name] = match;
  }
  const upperCode = code.toUpperCase();
  const symbol = currency === "JPY" && /^(?:\d{4}|\d{3}[A-Z])$/.test(upperCode) ? `${upperCode}.T` : upperCode;
  return { symbol, name: normalizeText(name) };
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
      if (char === '"') {
        if (source[index + 1] === '"') { field += '"'; index += 1; }
        else { quoted = false; closedQuote = true; }
      } else field += char;
      continue;
    }
    if (closedQuote && char !== "," && char !== "\r" && char !== "\n") throw new Error("junk after closing quote in SBI CSV");
    if (char === '"') {
      if (field !== "") throw new Error("bare quote in SBI CSV");
      quoted = true;
    } else if (char === ",") finishField();
    else if (char === "\n") finishRow();
    else if (char === "\r") {
      if (source[index + 1] === "\n") index += 1;
      finishRow();
    } else field += char;
  }
  if (quoted) throw new Error("unterminated quote in SBI CSV");
  if (field !== "" || row.length) finishRow();
  return rows.map(trimTrailingEmptyCells);
}

function trimTrailingEmptyCells(row: string[]): string[] {
  let length = row.length;
  while (length > 0 && normalizeText(row[length - 1]) === "") length -= 1;
  return row.slice(0, length);
}

function decodeCsv(bytes: Buffer): string {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    throw new Error("UTF-16 SBI CSV is unsupported");
  }
  let source: string;
  const utf8Bytes = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(utf8Bytes);
  } catch {
    source = iconv.decode(bytes, "cp932");
    if (source.includes("\uFFFD") || !iconv.encode(source, "cp932").equals(bytes)) throw new Error("invalid UTF-8/cp932 SBI CSV encoding");
  }
  if (source.includes("\0")) throw new Error("NUL byte in SBI CSV");
  return source.replace(/^\uFEFF/, "");
}

function findExactRow(rows: string[][], expected: readonly string[]): number | undefined {
  const matches = rows.map((row, index) => ({ row: row.map(normalizeText), index })).filter(({ row }) => equalRow(row, expected));
  if (matches.length > 1) throw new Error(`duplicate SBI CSV header: ${expected[0]}`);
  return matches[0]?.index;
}

function comparePortfolioRecords(left: NormalizedRecord, right: NormalizedRecord): number {
  const leftKey = "accountId" in left ? `${left.accountId}\u0000${left.kind}\u0000${"symbol" in left ? left.symbol : ""}` : `${left.kind}\u0000${left.symbol}`;
  const rightKey = "accountId" in right ? `${right.accountId}\u0000${right.kind}\u0000${"symbol" in right ? right.symbol : ""}` : `${right.kind}\u0000${right.symbol}`;
  return leftKey.localeCompare(rightKey);
}

function equalRow(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function normalizeText(value: string): string {
  return value.trim().normalize("NFC");
}

function nonEmptyRow(row: string[]): boolean {
  return row.some((cell) => normalizeText(cell) !== "");
}

function value(values: Record<string, string>, key: string): string {
  const result = values[key];
  if (result === undefined || result === "") throw new Error(`missing SBI CSV value: ${key}`);
  return result;
}

function safeAdd(left: number, right: number): number {
  const result = left + right;
  if (!Number.isSafeInteger(result)) throw new Error("SBI portfolio balance exceeds safe integer range");
  return result;
}

function hash(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function required(value: string | undefined, name: string): string {
  if (!value?.trim()) throw new Error(`${name} is required for the SBI local-file connector`);
  return value.trim();
}
