#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { createEncryptedBackup } from "./backup.js";
import { getConnector, listDefaultConnectors } from "./connectors/registry.js";
import { renderDoctor, runDoctor } from "./doctor.js";
import { importLegacyDatabase, importMfCsv } from "./ingest/mf-legacy.js";
import { syncAll } from "./ingest/sync-all.js";
import { detectTransferCandidates } from "./ingest/transfers.js";
import { runMarketSyncCommand } from "./market/command.js";
import {
  createDoctorIssueEnvelope,
  createMarketSyncFailedEnvelope,
  createMonthlyReportEnvelope,
  createSyncFailedEnvelope,
  deliverNotification,
  DryRunNotificationSink,
  type NotificationEnvelope,
} from "./notifications.js";
import {
  captureMfReference,
  missingReconciliationContract,
  renderReconciliation,
  runPilotReconciliation,
} from "./reconcile.js";
import { planRawRetention, renderRawRetention } from "./raw-retention.js";
import { currentTokyoMonth, renderMonthlyReport, validateYearMonth } from "./report.js";
import { openDatabase } from "./store/db.js";
import { generateExports, isExportTable, type ExportFormat } from "./store/export.js";
import { Repository } from "./store/repository.js";

type Options = { json?: boolean };
type NotificationOptions = Options & { notifyDryRun?: boolean };
const dbPath = process.env.ALH_DB ?? path.join(process.cwd(), "data", "asset-lakehouse.db");
const rawRoot = process.env.ALH_RAW_DIR ?? path.join(process.cwd(), "raw");
const exportDir = process.env.ALH_EXPORT_DIR ?? path.join(process.cwd(), "exports");
const backupTemporaryRoot = process.env.ALH_BACKUP_TMP_DIR;

function repository(): Repository {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  return new Repository(openDatabase(dbPath));
}
function readonlyRepository(): Repository {
  return new Repository(openDatabase(dbPath, true));
}
function output(value: unknown, options: Options): void { console.log(options.json ? JSON.stringify(value) : JSON.stringify(value, null, 2)); }
function json(command: Command): Command { return command.option("--json", "emit structured JSON"); }
function notification(command: Command): Command {
  return json(command).option("--notify-dry-run", "include a local notification dry-run result (requires --json)");
}
function requireNotificationJson(options: NotificationOptions): void {
  if (options.notifyDryRun && !options.json) throw new Error("--notify-dry-run requires --json");
}
async function outputWithNotification(
  value: Record<string, unknown>,
  options: NotificationOptions,
  envelope: NotificationEnvelope | null,
): Promise<void> {
  if (!options.notifyDryRun) {
    output(value, options);
    return;
  }
  const notification = envelope === null ? null : {
    delivery: await deliverNotification(envelope, new DryRunNotificationSink()),
    envelope,
  };
  output({ ...value, notification }, options);
}
function currentTokyoDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (!year || !month || !day) throw new Error("failed to resolve the current Asia/Tokyo date");
  return `${year}-${month}-${day}`;
}
function isCalendarDate(value: string): boolean {
  const timestamp = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
  return !Number.isNaN(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}
function syncLogicalKey(
  connectorIds: readonly string[],
  options: { fetchOnly?: boolean; parseOnly?: boolean },
): string {
  const mode = options.fetchOnly ? "fetch-only" : options.parseOnly ? "parse-only" : "full";
  const scope = crypto.createHash("sha256").update([...connectorIds].sort().join("\u0000")).digest("hex");
  return `sync:${currentTokyoDate()}:${mode}:${scope}`;
}

const program = new Command().name("alh").description("Self-sovereign asset lakehouse CLI").showSuggestionAfterError();
const market = program.command("market").description("Market price operations");
const reconcile = program.command("reconcile").description("Pinned reference reconciliation operations");
const raw = program.command("raw").description("Read-only raw archive operations");
json(raw.command("retention")
  .description("plan raw retention without deleting files")
  .requiredOption("--as-of <YYYY-MM-DD>")
  .action((options: Options & { asOf: string }) => {
    try {
      const result = planRawRetention({ databasePath: dbPath, rawRoot, asOf: options.asOf });
      if (options.json) output({ command: "raw retention", ...result }, options);
      else console.log(renderRawRetention(result).trimEnd());
    } catch {
      output({ command: "raw retention", status: "failed", code: "raw_retention_plan_failed" }, options);
      process.exitCode = 1;
    }
  }));
json(reconcile.command("capture-mf")
  .description("capture a standalone MoneyForward reconciliation reference")
  .requiredOption("--input <path>")
  .action((options: Options & { input: string }) => {
    try {
      const result = captureMfReference(options.input, rawRoot);
      if (options.json) output({ command: "reconcile capture-mf", ...result }, options);
      else console.log([
        "MoneyForward reference capture: COMPLETED",
        `Capture date: ${result.captureDate}`,
        `SHA-256: ${result.sha256}`,
        `Rows: ${result.rows}`,
        `Date bounds: ${result.minDate} to ${result.maxDate}`,
        `quick_check: ${result.quickCheck}`,
      ].join("\n"));
    } catch {
      output({ command: "reconcile capture-mf", status: "failed", error: "reference capture failed" }, options);
      process.exitCode = 1;
    }
  }));
notification(market.command("sync")
  .requiredOption("--source <source>")
  .requiredOption("--date <YYYY-MM-DD>")
  .option("--fetch-only")
  .option("--parse-only")
  .option("--scheduled", "enforce the daily price-source access gate")
  .action(async (options: NotificationOptions & { source: string; date: string; fetchOnly?: boolean; parseOnly?: boolean; scheduled?: boolean }) => {
    requireNotificationJson(options);
    const result = await runMarketSyncCommand(options, { repository: repository(), rawRoot, exportDir });
    let envelope: NotificationEnvelope | null = null;
    if (options.notifyDryRun && result.exitCode !== 0 && options.source === "jquants" && isCalendarDate(options.date)) {
      const error = result.payload.error;
      if (error !== "market sync failed" && error !== "export generation failed") {
        throw new Error("invalid market notification result");
      }
      envelope = createMarketSyncFailedEnvelope(
        { source: options.source, status: "failed", error },
        `market:${options.date}:${options.source}`,
      );
    }
    await outputWithNotification(result.payload, options, envelope);
    if (result.exitCode !== 0) process.exitCode = result.exitCode;
  }));
notification(program.command("sync [institution...]" ).option("--fetch-only").option("--parse-only").option("--scheduled", "enforce the daily scheduler access gate").action(async (institutions: string[], options: NotificationOptions & { fetchOnly?: boolean; parseOnly?: boolean; scheduled?: boolean }) => {
  requireNotificationJson(options);
  const selected = institutions.length ? institutions.map(getConnector) : listDefaultConnectors();
  if (!selected.length) throw new Error("no default sync connectors configured; specify an institution explicitly");
  const store = repository();
  const result = await syncAll(selected, {
    repository: store, rawRoot,
    fetchOnly: options.fetchOnly, parseOnly: options.parseOnly, scheduled: options.scheduled,
  }, () => generateExports(store, exportDir, ["json", "csv"]));
  const envelope = options.notifyDryRun && result.status === "failed"
    ? createSyncFailedEnvelope(result, syncLogicalKey(selected.map((connector) => connector.id), options))
    : null;
  await outputWithNotification({ command: "sync", ...result }, options, envelope);
  if (result.status === "failed") process.exitCode = 1;
}));
json(program.command("balance").option("--date <date>").action((options: Options & { date?: string }) => output({ balances: readonlyRepository().balances(options.date) }, options)));
json(program.command("networth").option("--from <date>").option("--to <date>").action((options: Options & { from?: string; to?: string }) => output({ networth: readonlyRepository().networth({ from: options.from, to: options.to }) }, options)));
json(program.command("tx").option("--account <account>").option("--month <month>").option("--category <category>").option("--search <search>").action((options: Options & { account?: string; month?: string; category?: string; search?: string }) => output({ transactions: readonlyRepository().transactions(options) }, options)));
json(program.command("transfers").option("--confirm <id>").option("--reject <id>").action((options: Options & { confirm?: string; reject?: string }) => {
  if (options.confirm && options.reject) throw new Error("--confirm and --reject are mutually exclusive");
  const store = repository();
  const detected = detectTransferCandidates(store);
  const id = options.confirm ?? options.reject;
  const decision = id ? store.decideTransfer(id, options.confirm ? "confirmed" : "rejected") : undefined;
  const candidates = store.transferCandidates();
  if (!decision && detected === 0) {
    output({ detected, candidates }, options);
    return;
  }
  try {
    const exports = generateExports(store, exportDir, ["json", "csv"]);
    output({ detected, decision, candidates, exports }, options);
  } catch {
    output({ detected, decision, candidates, exportError: "export generation failed" }, options);
    process.exitCode = 1;
  }
}));
notification(program.command("report").option("--month <year-month>").action(async (options: NotificationOptions & { month?: string }) => {
  requireNotificationJson(options);
  const month = validateYearMonth(options.month ?? currentTokyoMonth());
  const store = repository();
  const report = store.rebuildMonthlySummaries(month);
  const exports = generateExports(store, exportDir, ["json", "csv"], "monthly_summaries");
  if (options.json) {
    const envelope = options.notifyDryRun
      ? createMonthlyReportEnvelope(report, `report:${month}`)
      : null;
    await outputWithNotification({ command: "report", ...report, exports }, options, envelope);
  }
  else console.log(renderMonthlyReport(report).trimEnd());
}));
notification(program.command("doctor")
  .option("--reconcile")
  .option("--contract <file>")
  .option("--contract-sha256 <hex>")
  .action(async (options: NotificationOptions & { reconcile?: boolean; contract?: string; contractSha256?: string }) => {
    requireNotificationJson(options);
    if (options.notifyDryRun && options.reconcile) {
      throw new Error("--notify-dry-run is only supported for normal doctor");
    }
    if (options.reconcile) {
      const result = options.contract && options.contractSha256
        ? runPilotReconciliation({
          databasePath: dbPath,
          rawRoot,
          contractPath: options.contract,
          contractSha256: options.contractSha256,
        })
        : missingReconciliationContract();
      if (options.json) output({ command: "doctor", ...result }, options);
      else console.log(renderReconciliation(result).trimEnd());
      if (result.status === "error") process.exitCode = 1;
      return;
    }
    const result = runDoctor(dbPath, rawRoot);
    if (options.json) {
      const envelope = options.notifyDryRun && result.issues.length
        ? createDoctorIssueEnvelope(result, `doctor:${currentTokyoDate()}`)
        : null;
      await outputWithNotification({ command: "doctor", ...result }, options, envelope);
    }
    else console.log(renderDoctor(result).trimEnd());
    if (result.status === "error") process.exitCode = 1;
  }));
json(program.command("backup").requiredOption("--output <file.age>").option("--recipient <age1-public-key>").action(async (options: Options & { output: string; recipient?: string }) => {
  try {
    const result = await createEncryptedBackup({
      databasePath: dbPath,
      outputPath: options.output,
      recipient: options.recipient ?? process.env.ALH_BACKUP_RECIPIENT ?? "",
      temporaryRoot: backupTemporaryRoot,
    });
    output({ command: "backup", ...result }, options);
  } catch {
    output({ command: "backup", status: "failed", error: "backup failed" }, options);
    process.exitCode = 1;
  }
}));
json(program.command("export").requiredOption("--format <json|csv>").option("--table <table>").action((options: Options & { format: string; table?: string }) => {
  if (options.format !== "json" && options.format !== "csv") throw new Error("--format must be json or csv");
  if (options.table !== undefined && !isExportTable(options.table)) throw new Error("unsupported table");
  const files = generateExports(readonlyRepository(), exportDir, [options.format as ExportFormat], options.table);
  output({ command: "export", format: options.format, files }, options);
}));
json(program.command("import <file>").requiredOption("--institution <id>").action((file: string, options: Options & { institution: string }) => {
  try {
    if (options.institution !== "mf-legacy") throw new Error("unsupported import institution");
    const store = repository();
    const importOptions = { rawRoot };
    const result = path.extname(file).toLowerCase() === ".db"
      ? importLegacyDatabase(file, store, importOptions)
      : importMfCsv(file, store, importOptions);
    try {
      const exports = generateExports(store, exportDir, ["json", "csv"]);
      output({ command: "import", status: "succeeded", ...result, exports }, options);
    } catch {
      output({ command: "import", status: "failed", ...result, exportError: "export generation failed" }, options);
      process.exitCode = 1;
    }
  } catch {
    output({ command: "import", status: "failed", error: "mf-legacy import failed" }, options);
    process.exitCode = 1;
  }
}));

program.parseAsync().catch((error: Error) => { console.error(JSON.stringify({ error: error.message })); process.exitCode = 1; });
