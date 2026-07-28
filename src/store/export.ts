import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";

export const EXPORT_TABLES = [
  "institutions",
  "accounts",
  "instruments",
  "price_sources",
  "balance_snapshots",
  "transactions",
  "positions",
  "prices",
  "monthly_summaries",
] as const;

export type ExportTable = typeof EXPORT_TABLES[number];
export type ExportFormat = "json" | "csv";
export type ExportFile = { table: ExportTable; format: ExportFormat; path: string; rows: number };

type ExportReader = { exportRows(table: ExportTable): Array<Record<string, unknown>> };
type TableSpec = { columns: readonly string[]; orderBy: readonly string[] };

const TABLE_SPECS: Record<ExportTable, TableSpec> = {
  institutions: {
    columns: ["id", "name", "connector_type", "enabled", "last_synced_at", "last_attempted_at"],
    orderBy: ["id"],
  },
  accounts: {
    columns: ["id", "institution_id", "name", "account_type", "currency"],
    orderBy: ["id"],
  },
  instruments: {
    columns: ["id", "display_symbol", "identification_scheme", "identification_value", "asset_type", "currency"],
    orderBy: ["id"],
  },
  price_sources: {
    columns: ["id", "priority", "last_attempted_at", "last_synced_at"],
    orderBy: ["id"],
  },
  balance_snapshots: {
    columns: ["account_id", "date", "amount", "source_connector", "fetched_at", "raw_ref"],
    orderBy: ["account_id", "date"],
  },
  transactions: {
    columns: [
      "id", "account_id", "date", "content", "amount", "currency", "category_large", "category_medium",
      "transfer_state", "transfer_pair_id", "memo", "source_connector", "fetched_at", "raw_ref",
    ],
    orderBy: ["id"],
  },
  positions: {
    columns: ["account_id", "date", "instrument_id", "symbol", "name", "quantity", "acquisition_price", "currency", "source_connector", "fetched_at", "raw_ref"],
    orderBy: ["account_id", "date", "instrument_id"],
  },
  prices: {
    columns: ["instrument_id", "symbol", "date", "price", "price_scale", "currency", "source_connector", "fetched_at", "raw_ref", "dividend_per_share"],
    orderBy: ["instrument_id", "date", "source_connector"],
  },
  monthly_summaries: {
    columns: ["id", "year_month", "currency", "total_income", "total_expense", "savings_rate", "created_at"],
    orderBy: ["year_month", "currency"],
  },
};

export function isExportTable(value: string): value is ExportTable {
  return (EXPORT_TABLES as readonly string[]).includes(value);
}

export function readExportRows(db: Database.Database, table: ExportTable): Array<Record<string, unknown>> {
  const spec = TABLE_SPECS[table];
  return db.prepare(`SELECT ${spec.columns.join(", ")} FROM ${table} ORDER BY ${spec.orderBy.join(", ")}`).all() as Array<Record<string, unknown>>;
}

export function generateExports(
  reader: ExportReader,
  outputDir: string,
  formats: readonly ExportFormat[],
  table?: ExportTable,
): ExportFile[] {
  const tables = table ? [table] : EXPORT_TABLES;
  const files: ExportFile[] = [];
  fs.mkdirSync(outputDir, { recursive: true });
  for (const selectedTable of tables) {
    const rows = reader.exportRows(selectedTable);
    for (const format of formats) {
      const target = path.resolve(outputDir, `${selectedTable}.${format}`);
      const content = format === "json" ? `${JSON.stringify(rows, null, 2)}\n` : toCsv(rows, TABLE_SPECS[selectedTable].columns);
      atomicWrite(target, content);
      files.push({ table: selectedTable, format, path: target, rows: rows.length });
    }
  }
  return files;
}

function toCsv(rows: Array<Record<string, unknown>>, columns: readonly string[]): string {
  const lines = [columns.map(csvField).join(",")];
  for (const row of rows) lines.push(columns.map((column) => csvField(row[column])).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

function csvField(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function atomicWrite(target: string, content: string): void {
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, content, { flag: "wx" });
    fs.renameSync(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}
