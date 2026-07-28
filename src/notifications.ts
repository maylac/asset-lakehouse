import crypto from "node:crypto";
import type { DoctorResult } from "./doctor.js";
import type { SyncBatchResult } from "./ingest/sync-all.js";
import { renderMonthlyReport, validateYearMonth } from "./report.js";
import type { MonthlyReport } from "./store/repository.js";

export const DISCORD_CONTENT_MAX_LENGTH = 2_000;

export type NotificationKind = "monthly_report" | "sync_failed" | "market_sync_failed" | "doctor_issue";
export type NotificationSeverity = "info" | "warning" | "error";
export type NotificationEnvelope = Readonly<{
  schemaVersion: 1;
  kind: NotificationKind;
  severity: NotificationSeverity;
  logicalKey: string;
  eventId: string;
  content: string;
}>;

export type MarketSyncFailureResult = Readonly<{
  source: string;
  status: "failed";
  error: "market sync failed" | "export generation failed";
}>;

export type DeliveryResult = "accepted" | "duplicate";

export interface NotificationSink {
  deliver(envelope: NotificationEnvelope): Promise<DeliveryResult>;
}

const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SAFE_LOGICAL_KEY = /^[a-z0-9][a-z0-9._:-]{0,127}$/;
const SAFE_CURRENCY = /^[A-Z]{3}$/;
const DOCTOR_CODES = new Set([
  "database_unavailable",
  "database_quick_check_failed",
  "database_foreign_key_violation",
  "database_foreign_key_check_failed",
  "institution_check_failed",
  "no_institutions",
  "never_attempted",
  "never_synced",
  "latest_attempt_failed",
  "invalid_timestamp",
  "raw_reference_check_failed",
  "raw_reference_absolute",
  "raw_reference_escape",
  "raw_reference_outside_root",
  "raw_reference_missing",
]);

export function createMonthlyReportEnvelope(report: MonthlyReport, logicalKey: string): NotificationEnvelope {
  validateLogicalKey(logicalKey);
  validateMonthlyReport(report);
  const canonicalReport: MonthlyReport = {
    month: report.month,
    summaries: [...report.summaries].sort((left, right) => compareTuple(
      [left.currency, left.yearMonth, left.totalIncome, left.totalExpense, left.balance, left.savingsRate],
      [right.currency, right.yearMonth, right.totalIncome, right.totalExpense, right.balance, right.savingsRate],
    )),
    categories: [...report.categories].sort((left, right) => compareTuple(
      [left.currency, left.amount, left.category],
      [right.currency, right.amount, right.category],
    )),
  };
  return createEnvelope("monthly_report", "info", logicalKey, renderMonthlyReport(canonicalReport));
}

export function createSyncFailedEnvelope(result: SyncBatchResult, logicalKey: string): NotificationEnvelope {
  validateLogicalKey(logicalKey);
  if (result.status !== "failed") invalidInput();

  const failures = new Map<string, number>();
  for (const item of result.results) {
    if (item.status !== "failed") continue;
    validateSafeId(item.connectorId);
    failures.set(item.connectorId, checkedAdd(failures.get(item.connectorId) ?? 0, 1));
  }
  if (!failures.size && result.exportError === undefined) invalidInput();

  const lines = ["sync_failed"];
  for (const [connectorId, count] of [...failures].sort(([left], [right]) => left.localeCompare(right))) {
    lines.push(`connector_id=${connectorId} code=connector_sync_failed count=${count}`);
  }
  if (result.exportError !== undefined) lines.push("code=export_generation_failed count=1");
  return createEnvelope("sync_failed", "error", logicalKey, `${lines.join("\n")}\n`);
}

export function createMarketSyncFailedEnvelope(result: MarketSyncFailureResult, logicalKey: string): NotificationEnvelope {
  validateLogicalKey(logicalKey);
  if (result.status !== "failed") invalidInput();
  validateSafeId(result.source);
  const code = result.error === "market sync failed"
    ? "market_sync_failed"
    : result.error === "export generation failed" ? "export_generation_failed" : invalidInput();
  return createEnvelope(
    "market_sync_failed",
    "error",
    logicalKey,
    `market_sync_failed\nsource_id=${result.source} code=${code} count=1\n`,
  );
}

export function createDoctorIssueEnvelope(result: DoctorResult, logicalKey: string): NotificationEnvelope {
  validateLogicalKey(logicalKey);
  if (!result.issues.length) invalidInput();

  const grouped = new Map<string, { severity: "warning" | "error"; code: string; institutionId?: string; count: number }>();
  for (const issue of result.issues) {
    if (!DOCTOR_CODES.has(issue.code)) invalidInput();
    if (issue.institutionId !== undefined) validateSafeId(issue.institutionId);
    const count = issue.count ?? 1;
    if (!Number.isSafeInteger(count) || count <= 0) invalidInput();
    const key = `${issue.severity}\u0000${issue.code}\u0000${issue.institutionId ?? ""}`;
    const existing = grouped.get(key);
    if (existing) existing.count = checkedAdd(existing.count, count);
    else grouped.set(key, { severity: issue.severity, code: issue.code, ...(issue.institutionId ? { institutionId: issue.institutionId } : {}), count });
  }

  const issues = [...grouped.values()].sort((left, right) => compareTuple(
    [left.severity, left.code, left.institutionId ?? "", left.count],
    [right.severity, right.code, right.institutionId ?? "", right.count],
  ));
  const severity = issues.some((issue) => issue.severity === "error") ? "error" : "warning";
  const lines = ["doctor_issue"];
  for (const issue of issues) {
    lines.push(`${issue.institutionId ? `institution_id=${issue.institutionId} ` : ""}code=${issue.code} count=${issue.count}`);
  }
  return createEnvelope("doctor_issue", severity, logicalKey, `${lines.join("\n")}\n`);
}

export class DryRunNotificationSink implements NotificationSink {
  readonly deliveries: NotificationEnvelope[] = [];

  async deliver(envelope: NotificationEnvelope): Promise<DeliveryResult> {
    this.deliveries.push(envelope);
    return "accepted";
  }
}

export class MemoryDedupeNotificationSink implements NotificationSink {
  private readonly seen = new Set<string>();

  constructor(private readonly downstream: NotificationSink) {}

  async deliver(envelope: NotificationEnvelope): Promise<DeliveryResult> {
    if (this.seen.has(envelope.eventId)) return "duplicate";
    this.seen.add(envelope.eventId);
    try {
      const result = await this.downstream.deliver(envelope);
      if (result !== "accepted" && result !== "duplicate") throw new Error("invalid delivery result");
      return result;
    } catch (error) {
      this.seen.delete(envelope.eventId);
      throw error;
    }
  }
}

export async function deliverNotification(
  envelope: NotificationEnvelope,
  sink: NotificationSink,
): Promise<DeliveryResult> {
  try {
    const result = await sink.deliver(envelope);
    if (result !== "accepted" && result !== "duplicate") throw new Error("invalid delivery result");
    return result;
  } catch {
    throw new Error("notification delivery failed");
  }
}

function createEnvelope(
  kind: NotificationKind,
  severity: NotificationSeverity,
  logicalKey: string,
  content: string,
): NotificationEnvelope {
  if (content.length > DISCORD_CONTENT_MAX_LENGTH) throw new Error("notification content exceeds Discord budget");
  const identity = { schemaVersion: 1 as const, kind, severity, logicalKey, content };
  const eventId = crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return Object.freeze({ ...identity, eventId });
}

function validateLogicalKey(value: string): void {
  if (!SAFE_LOGICAL_KEY.test(value)) throw new Error("invalid notification logical key");
}

function validateSafeId(value: string): void {
  if (!SAFE_ID.test(value)) invalidInput();
}

function validateMonthlyReport(report: MonthlyReport): void {
  try {
    validateYearMonth(report.month);
  } catch {
    invalidInput();
  }
  const currencies = new Set<string>();
  for (const summary of report.summaries) {
    if (summary.yearMonth !== report.month || !SAFE_CURRENCY.test(summary.currency) ||
        !Number.isSafeInteger(summary.totalIncome) || !Number.isSafeInteger(summary.totalExpense) ||
        !Number.isSafeInteger(summary.balance) ||
        (summary.savingsRate !== null && !Number.isFinite(summary.savingsRate))) invalidInput();
    const computedBalance = summary.totalIncome + summary.totalExpense;
    if (summary.totalIncome < 0 || summary.totalExpense > 0 || !Number.isSafeInteger(computedBalance) ||
        summary.balance !== computedBalance || currencies.has(summary.currency)) invalidInput();
    currencies.add(summary.currency);
  }
  for (const category of report.categories) {
    if (!currencies.has(category.currency) || !Number.isSafeInteger(category.amount) || category.amount >= 0) invalidInput();
  }
}

function compareTuple(
  left: readonly (string | number | null)[],
  right: readonly (string | number | null)[],
): number {
  return JSON.stringify(left).localeCompare(JSON.stringify(right));
}

function checkedAdd(left: number, right: number): number {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) invalidInput();
  return sum;
}

function invalidInput(): never {
  throw new Error("invalid notification input");
}
