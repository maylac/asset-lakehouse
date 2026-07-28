import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { DoctorResult } from "../src/doctor.js";
import type { SyncBatchResult } from "../src/ingest/sync-all.js";
import {
  createDoctorIssueEnvelope,
  createMarketSyncFailedEnvelope,
  createMonthlyReportEnvelope,
  createSyncFailedEnvelope,
  deliverNotification,
  DISCORD_CONTENT_MAX_LENGTH,
  DryRunNotificationSink,
  MemoryDedupeNotificationSink,
  type MarketSyncFailureResult,
  type NotificationSink,
} from "../src/notifications.js";
import type { MonthlyReport } from "../src/store/repository.js";

const monthlyReport: MonthlyReport = {
  month: "2026-06",
  summaries: [
    { yearMonth: "2026-06", currency: "USD", totalIncome: 10_000, totalExpense: -2_500, balance: 7_500, savingsRate: 0.75, createdAt: "2026-07-01T00:00:00.000Z" },
    { yearMonth: "2026-06", currency: "JPY", totalIncome: 300_000, totalExpense: -100_000, balance: 200_000, savingsRate: 2 / 3, createdAt: null },
  ],
  categories: [
    { currency: "USD", category: "Food", amount: -2_500 },
    { currency: "JPY", category: "Rent", amount: -100_000 },
  ],
};

function doctorResult(issues: DoctorResult["issues"]): DoctorResult {
  return {
    status: issues.some((issue) => issue.severity === "error") ? "error" : "warning",
    database: { quickCheck: "ok", foreignKeyCheck: "ok", foreignKeyViolations: 0 },
    institutions: [{
      id: "sbi-securities", enabled: true, lastAttemptedAt: "credential=must-not-leak",
      lastSyncedAt: "/secret/path", state: "latest_attempt_failed", status: "error",
    }],
    rawReferences: { status: "error", referenced: 5, valid: 1, absolute: 1, escape: 1, outsideRoot: 1, missing: 1 },
    issues,
  };
}

test("monthly envelopes reuse the report renderer, preserve currencies, and canonicalize input order", () => {
  const first = createMonthlyReportEnvelope(monthlyReport, "monthly:2026-06");
  const reordered = createMonthlyReportEnvelope({
    ...monthlyReport,
    summaries: [...monthlyReport.summaries].reverse().map((summary) => ({
      createdAt: summary.createdAt,
      savingsRate: summary.savingsRate,
      balance: summary.balance,
      totalExpense: summary.totalExpense,
      totalIncome: summary.totalIncome,
      currency: summary.currency,
      yearMonth: summary.yearMonth,
    })),
    categories: [...monthlyReport.categories].reverse().map((category) => ({
      amount: category.amount,
      category: category.category,
      currency: category.currency,
    })),
  }, "monthly:2026-06");

  assert.deepEqual(first, reordered);
  assert.match(first.eventId, /^[a-f0-9]{64}$/);
  assert.deepEqual({ schemaVersion: first.schemaVersion, kind: first.kind, severity: first.severity }, {
    schemaVersion: 1, kind: "monthly_report", severity: "info",
  });
  assert.match(first.content, /^# 月次レポート 2026-06/);
  assert.match(first.content, /## JPY[\s\S]*JPY 300000[\s\S]*## USD[\s\S]*USD 100\.00/);
  assert.notEqual(createMonthlyReportEnvelope(monthlyReport, "monthly:retry-2").eventId, first.eventId);
});

test("sync failure envelopes ignore artifacts and exports, group order-independently, and do not mutate files", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-notifications-neutral-"));
  const files = ["raw/credential=raw", "store.db", "exports/token=export.json"].map((relative) => path.join(directory, relative));
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `secret:${file}\n`);
  }
  const before = files.map((file) => ({ bytes: fs.readFileSync(file), stat: fs.statSync(file) }));
  const result: SyncBatchResult = {
    status: "failed",
    results: [
      { connectorId: "sbi-securities", mode: "full", status: "failed", error: "connector sync failed" },
      { connectorId: "fixture-securities", mode: "parse-only", artifacts: [files[0]], records: 999, transferCandidates: 42, status: "completed" },
      { connectorId: "sbi-securities", mode: "full", status: "failed", error: "connector sync failed" },
    ],
    exports: [{ table: "transactions", format: "json", path: files[2], rows: 999 }],
    exportError: "export generation failed",
  };

  try {
    const first = createSyncFailedEnvelope(result, "sync:scheduled-1");
    const reordered = createSyncFailedEnvelope({ ...result, results: [...result.results].reverse() }, "sync:scheduled-1");
    assert.deepEqual(first, reordered);
    assert.equal(first.content, "sync_failed\nconnector_id=sbi-securities code=connector_sync_failed count=2\ncode=export_generation_failed count=1\n");
    assert.doesNotMatch(first.content, /credential|token|999|42|raw|store|export\.json/);
    for (const [index, file] of files.entries()) {
      const after = fs.statSync(file);
      assert.deepEqual(fs.readFileSync(file), before[index].bytes);
      assert.equal(after.size, before[index].stat.size);
      assert.equal(after.mtimeMs, before[index].stat.mtimeMs);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("market and doctor factories expose only safe IDs, fixed codes, and counts", () => {
  const poison = "credential=poison-must-not-leak";
  const previous = process.env.DISCORD_WEBHOOK_URL;
  process.env.DISCORD_WEBHOOK_URL = poison;
  try {
    const market = createMarketSyncFailedEnvelope({
      source: "jquants-v2", status: "failed", error: "market sync failed",
    }, "market:2026-07-10");
    assert.equal(market.content, "market_sync_failed\nsource_id=jquants-v2 code=market_sync_failed count=1\n");

    const doctor = createDoctorIssueEnvelope(doctorResult([
      { severity: "error", code: "raw_reference_missing", message: `/secret/path ${poison}`, count: 2 },
      { severity: "warning", code: "latest_attempt_failed", message: "stack=secret", institutionId: "sbi-securities" },
      { severity: "error", code: "raw_reference_missing", message: "raw body secret", count: 3 },
    ]), "doctor:scheduled-1");
    const reordered = createDoctorIssueEnvelope(doctorResult([
      { severity: "error", code: "raw_reference_missing", message: "raw body secret", count: 3 },
      { severity: "warning", code: "latest_attempt_failed", message: "stack=secret", institutionId: "sbi-securities" },
      { severity: "error", code: "raw_reference_missing", message: `/secret/path ${poison}`, count: 2 },
    ]), "doctor:scheduled-1");
    assert.deepEqual(doctor, reordered);
    assert.equal(doctor.content, "doctor_issue\ncode=raw_reference_missing count=5\ninstitution_id=sbi-securities code=latest_attempt_failed count=1\n");
    assert.equal(doctor.severity, "error");
    assert.doesNotMatch(JSON.stringify({ market, doctor }), /credential|secret|stack|2026-07-01T|\/secret\/path/);
  } finally {
    if (previous === undefined) delete process.env.DISCORD_WEBHOOK_URL;
    else process.env.DISCORD_WEBHOOK_URL = previous;
  }
});

test("unsafe identifiers, arbitrary doctor codes, and non-failure results fail closed", () => {
  assert.throws(() => createMonthlyReportEnvelope(monthlyReport, "../credential"), /invalid notification logical key/);
  assert.throws(() => createSyncFailedEnvelope({
    status: "failed",
    results: [{ connectorId: "credential=leak", mode: "full", status: "failed", error: "connector sync failed" }],
  }, "sync:safe"), /^Error: invalid notification input$/);
  assert.throws(() => createDoctorIssueEnvelope(doctorResult([
    { severity: "error", code: "credential=arbitrary", message: "secret" },
  ]), "doctor:safe"), /^Error: invalid notification input$/);
  assert.throws(() => createSyncFailedEnvelope({ status: "completed", results: [] }, "sync:safe"), /^Error: invalid notification input$/);
  assert.throws(() => createMarketSyncFailedEnvelope({
    source: "jquants-v2", status: "completed", error: "market sync failed",
  } as unknown as MarketSyncFailureResult, "market:safe"), /^Error: invalid notification input$/);
  assert.throws(() => createMonthlyReportEnvelope({
    ...monthlyReport, summaries: [monthlyReport.summaries[0], monthlyReport.summaries[0]],
  }, "monthly:duplicate"), /^Error: invalid notification input$/);
  assert.throws(() => createMonthlyReportEnvelope({
    ...monthlyReport,
    summaries: [{ ...monthlyReport.summaries[0], balance: 1 }, monthlyReport.summaries[1]],
  }, "monthly:balance"), /^Error: invalid notification input$/);
  assert.throws(() => createMonthlyReportEnvelope({
    ...monthlyReport,
    categories: [{ ...monthlyReport.categories[0], amount: 1 }, monthlyReport.categories[1]],
  }, "monthly:category"), /^Error: invalid notification input$/);
});

test("Discord budget overflow fails instead of truncating", () => {
  const oversized: MonthlyReport = {
    month: "2026-06",
    summaries: [{ yearMonth: "2026-06", currency: "JPY", totalIncome: 1, totalExpense: -1, balance: 0, savingsRate: 0, createdAt: null }],
    categories: [{ currency: "JPY", category: "x".repeat(DISCORD_CONTENT_MAX_LENGTH), amount: -1 }],
  };
  assert.throws(() => createMonthlyReportEnvelope(oversized, "monthly:oversized"), /^Error: notification content exceeds Discord budget$/);
});

test("memory dedupe and dry-run delivery are local-only and sink failures are fixed", async () => {
  const envelope = createMonthlyReportEnvelope(monthlyReport, "monthly:delivery");
  const dryRun = new DryRunNotificationSink();
  const sink = new MemoryDedupeNotificationSink(dryRun);
  assert.equal(await deliverNotification(envelope, sink), "accepted");
  assert.equal(await deliverNotification(envelope, sink), "duplicate");
  assert.deepEqual(dryRun.deliveries, [envelope]);

  const failing: NotificationSink = { async deliver() { throw new Error("credential=downstream stack"); } };
  await assert.rejects(deliverNotification(envelope, failing), /^Error: notification delivery failed$/);
  const invalid = { async deliver() { return "invalid"; } } as unknown as NotificationSink;
  await assert.rejects(deliverNotification(envelope, invalid), /^Error: notification delivery failed$/);

  const source = fs.readFileSync(path.resolve(import.meta.dirname, "../src/notifications.ts"), "utf8");
  assert.doesNotMatch(source, /process\.env|DISCORD_WEBHOOK|node:https|node:http|\bfetch\s*\(/);
});
