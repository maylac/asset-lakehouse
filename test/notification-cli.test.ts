import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { syncJQuants } from "../src/market/jquants.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const tsx = path.join(root, "node_modules", ".bin", "tsx");

type State = {
  directory: string;
  databasePath: string;
  rawRoot: string;
  exportDir: string;
};

function state(prefix: string): State {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const result = {
    directory,
    databasePath: path.join(directory, "store.db"),
    rawRoot: path.join(directory, "raw"),
    exportDir: path.join(directory, "exports"),
  };
  openDatabase(result.databasePath).close();
  return result;
}

function invoke(args: string[], target: State, environment: NodeJS.ProcessEnv = {}) {
  return spawnSync(tsx, [path.join(root, "src", "cli.ts"), ...args], {
    cwd: root,
    env: {
      ...process.env,
      ALH_DB: target.databasePath,
      ALH_RAW_DIR: target.rawRoot,
      ALH_EXPORT_DIR: target.exportDir,
      ...environment,
    },
    encoding: "utf8",
  });
}

function digest(value: Buffer | string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function snapshotTree(directory: string): Record<string, string> {
  const files: Record<string, string> = {};
  const visit = (current: string): void => {
    if (!fs.existsSync(current)) return;
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const absolute = path.join(current, entry.name);
      const relative = path.relative(directory, absolute);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile()) files[relative] = digest(fs.readFileSync(absolute));
      else files[relative] = `other:${entry.isSymbolicLink() ? "symlink" : "unknown"}`;
    }
  };
  visit(directory);
  return files;
}

function financialSnapshot(databasePath: string): Record<string, unknown[]> {
  const db = openDatabase(databasePath, true);
  try {
    return Object.fromEntries([
      "institutions", "accounts", "instruments", "price_sources", "balance_snapshots",
      "transactions", "positions", "prices", "monthly_summaries",
    ].map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
  } finally {
    db.close();
  }
}

function nonDatabaseFiles(target: State): Record<string, string> {
  return Object.fromEntries(Object.entries(snapshotTree(target.directory))
    .filter(([file]) => !["store.db", "store.db-wal", "store.db-shm"].includes(file)));
}

function notification(payload: Record<string, unknown>): {
  delivery: string;
  envelope: { kind: string; logicalKey: string; eventId: string; content: string };
} {
  const value = payload.notification as ReturnType<typeof notification>;
  assert.equal(value.delivery, "accepted");
  assert.match(value.envelope.eventId, /^[a-f0-9]{64}$/);
  return value;
}

test("--notify-dry-run requires JSON before any report, sync, market, or doctor mutation", () => {
  const target = state("alh-notify-json-gate-");
  try {
    const before = snapshotTree(target.directory);
    for (const args of [
      ["report", "--month", "2026-06", "--notify-dry-run"],
      ["sync", "fixture-securities", "--notify-dry-run"],
      ["market", "sync", "--source", "jquants", "--date", "2026-07-10", "--notify-dry-run"],
      ["doctor", "--notify-dry-run"],
    ]) {
      const result = invoke(args, target);
      assert.notEqual(result.status, 0, args.join(" "));
      assert.equal(result.stdout, "");
      assert.deepEqual(JSON.parse(result.stderr), { error: "--notify-dry-run requires --json" });
      assert.deepEqual(snapshotTree(target.directory), before);
    }

    const reconcile = invoke(["doctor", "--reconcile", "--notify-dry-run", "--json"], target);
    assert.notEqual(reconcile.status, 0);
    assert.deepEqual(JSON.parse(reconcile.stderr), { error: "--notify-dry-run is only supported for normal doctor" });
    assert.deepEqual(snapshotTree(target.directory), before);
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});

test("no-flag report, market failure, and doctor outputs retain their existing byte contracts", () => {
  const target = state("alh-notify-compat-");
  const syncTarget = state("alh-notify-sync-compat-");
  try {
    const report = invoke(["report", "--month", "2030-01"], target);
    assert.equal(report.status, 0, report.stderr);
    assert.equal(report.stdout, "# 月次レポート 2030-01\n\nこの月に集計対象の取引はありません。\n");

    const market = invoke(["market", "sync", "--source", "jquants", "--date", "2026-07-10", "--json"], target);
    assert.notEqual(market.status, 0);
    assert.equal(market.stdout, '{"command":"market sync","status":"failed","error":"market sync failed"}\n');
    assert.equal(market.stderr, "");

    const doctor = invoke(["doctor", "--json"], target);
    assert.equal(doctor.status, 0, doctor.stderr);
    const doctorPayload = JSON.parse(doctor.stdout);
    assert.equal("notification" in doctorPayload, false);
    assert.equal(doctorPayload.status, "warning");

    const seeded = invoke(["sync", "fixture-securities", "--json"], syncTarget);
    assert.equal(seeded.status, 0, seeded.stderr);
    const firstSync = invoke(["sync", "fixture-securities", "--parse-only", "--json"], syncTarget);
    assert.equal(firstSync.status, 0, firstSync.stderr);
    assert.equal(firstSync.stderr, "");
    assert.equal("notification" in JSON.parse(firstSync.stdout), false);
    const syncFiles = snapshotTree(syncTarget.directory);
    const secondSync = invoke(["sync", "fixture-securities", "--parse-only", "--json"], syncTarget);
    assert.equal(secondSync.status, 0, secondSync.stderr);
    assert.equal(secondSync.stdout, firstSync.stdout);
    assert.equal(secondSync.stderr, firstSync.stderr);
    assert.deepEqual(snapshotTree(syncTarget.directory), syncFiles);
    assert.equal(Object.keys(syncFiles).some((file) => /notification/i.test(file)), false);
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
    fs.rmSync(syncTarget.directory, { recursive: true, force: true });
  }
});

test("report dry-run returns a stable accepted monthly envelope without additional files", () => {
  const target = state("alh-notify-report-");
  const db = openDatabase(target.databasePath); const repository = new Repository(db);
  repository.upsertInstitution("report-fixture", "Poison Account Name", "manual-import");
  repository.upsertAccount("report:JPY", "report-fixture", "Poison Account Name", "bank", "JPY");
  repository.upsertTransaction({
    accountId: "report:JPY", date: "2026-06-10", amount: -1234, content: "Food", currency: "JPY",
    sourceConnector: "report-fixture", fetchedAt: "2026-06-10T00:00:00.000Z", rawRef: "fixture/report.json",
  });
  db.close();
  try {
    const first = invoke(["report", "--month", "2026-06", "--notify-dry-run", "--json"], target);
    assert.equal(first.status, 0, first.stderr);
    const firstPayload = JSON.parse(first.stdout);
    const firstNotification = notification(firstPayload);
    assert.equal(firstNotification.envelope.kind, "monthly_report");
    assert.equal(firstNotification.envelope.logicalKey, "report:2026-06");
    assert.doesNotMatch(JSON.stringify(firstNotification), /Poison Account Name|fixture\/report\.json/);
    const dataAfterFirst = financialSnapshot(target.databasePath);
    const filesAfterFirst = nonDatabaseFiles(target);

    const second = invoke(["report", "--month", "2026-06", "--notify-dry-run", "--json"], target);
    assert.equal(second.status, 0, second.stderr);
    const secondNotification = notification(JSON.parse(second.stdout));
    assert.equal(secondNotification.envelope.eventId, firstNotification.envelope.eventId);
    assert.deepEqual(financialSnapshot(target.databasePath), dataAfterFirst);
    assert.deepEqual(nonDatabaseFiles(target), filesAfterFirst);
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});

test("sync dry-run emits only failed events, keeps exit codes, and adds no notification artifacts", () => {
  const success = state("alh-notify-sync-success-");
  const failure = state("alh-notify-sync-failure-");
  const poison = "credential=sync-secret /private/account/path";
  try {
    const completed = invoke(["sync", "fixture-securities", "--notify-dry-run", "--json"], success, {
      DISCORD_WEBHOOK_URL: poison,
    });
    assert.equal(completed.status, 0, completed.stderr);
    assert.equal(JSON.parse(completed.stdout).notification, null);
    assert.equal(fs.readdirSync(success.exportDir).length, 18);
    assert.equal(Object.keys(snapshotTree(success.directory)).some((file) => /notification/i.test(file)), false);

    const environment = {
      DISCORD_WEBHOOK_URL: poison,
      SBI_EXECUTIONS_CSV: "/credential=executions-must-not-leak.csv",
      SBI_PORTFOLIO_CSV: "/credential=portfolio-must-not-leak.csv",
    };
    const first = invoke(["sync", "sbi-securities", "--parse-only", "--notify-dry-run", "--json"], failure, environment);
    assert.notEqual(first.status, 0);
    assert.equal(first.stderr, "");
    const firstPayload = JSON.parse(first.stdout);
    const firstNotification = notification(firstPayload);
    assert.equal(firstNotification.envelope.kind, "sync_failed");
    assert.match(firstNotification.envelope.logicalKey, /^sync:\d{4}-\d{2}-\d{2}:parse-only:[a-f0-9]{64}$/);
    assert.equal(firstNotification.envelope.content, "sync_failed\nconnector_id=sbi-securities code=connector_sync_failed count=1\n");
    assert.doesNotMatch(JSON.stringify(firstNotification), /credential|private|executions|portfolio|account|path|Discord/i);
    const afterFirst = snapshotTree(failure.directory);

    const second = invoke(["sync", "sbi-securities", "--parse-only", "--notify-dry-run", "--json"], failure, environment);
    assert.notEqual(second.status, 0);
    const secondNotification = notification(JSON.parse(second.stdout));
    assert.equal(secondNotification.envelope.eventId, firstNotification.envelope.eventId);
    assert.deepEqual(snapshotTree(failure.directory), afterFirst);
  } finally {
    fs.rmSync(success.directory, { recursive: true, force: true });
    fs.rmSync(failure.directory, { recursive: true, force: true });
  }
});

test("market dry-run returns null on success and a stable failure envelope on the requested date", async () => {
  const target = state("alh-notify-market-");
  const db = openDatabase(target.databasePath); const repository = new Repository(db);
  await syncJQuants({
    repository,
    rawRoot: target.rawRoot,
    date: "2026-07-10",
    fetchOnly: true,
    now: () => new Date("2026-07-13T01:00:00.000Z"),
    transport: { async fetchDailyQuotes() { return Buffer.from(JSON.stringify({ data: [] })); } },
  });
  db.close();
  try {
    const completed = invoke([
      "market", "sync", "--source", "jquants", "--date", "2026-07-10", "--parse-only",
      "--notify-dry-run", "--json",
    ], target);
    assert.equal(completed.status, 0, completed.stderr);
    assert.equal(JSON.parse(completed.stdout).notification, null);

    const first = invoke([
      "market", "sync", "--source", "jquants", "--date", "2026-07-11", "--notify-dry-run", "--json",
    ], target, { DISCORD_WEBHOOK_URL: "credential=market-must-not-leak" });
    assert.notEqual(first.status, 0);
    const firstNotification = notification(JSON.parse(first.stdout));
    assert.equal(firstNotification.envelope.kind, "market_sync_failed");
    assert.equal(firstNotification.envelope.logicalKey, "market:2026-07-11:jquants");
    assert.equal(firstNotification.envelope.content, "market_sync_failed\nsource_id=jquants code=market_sync_failed count=1\n");
    assert.doesNotMatch(JSON.stringify(firstNotification), /credential/);

    const second = invoke([
      "market", "sync", "--source", "jquants", "--date", "2026-07-11", "--notify-dry-run", "--json",
    ], target);
    assert.notEqual(second.status, 0);
    assert.equal(notification(JSON.parse(second.stdout)).envelope.eventId, firstNotification.envelope.eventId);
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});

test("unsafe market source identifiers stay redacted and never fabricate notification events", () => {
  const target = state("alh-notify-market-unsafe-");
  const unsafe = "credential=secret/../../private/account";
  try {
    const withoutFlag = invoke([
      "market", "sync", "--source", unsafe, "--date", "2026-07-11", "--json",
    ], target);
    assert.notEqual(withoutFlag.status, 0);
    assert.equal(withoutFlag.stderr, "");
    assert.equal(withoutFlag.stdout, '{"command":"market sync","status":"failed","error":"market sync failed"}\n');
    assert.doesNotMatch(withoutFlag.stdout, /credential|secret|private|account/);

    const withFlag = invoke([
      "market", "sync", "--source", unsafe, "--date", "2026-07-11", "--notify-dry-run", "--json",
    ], target);
    assert.notEqual(withFlag.status, 0);
    assert.equal(withFlag.stderr, "");
    const payload = JSON.parse(withFlag.stdout);
    assert.deepEqual(payload, {
      command: "market sync", status: "failed", error: "market sync failed", notification: null,
    });
    assert.doesNotMatch(withFlag.stdout, /credential|secret|private|account/);
    assert.equal(fs.existsSync(target.rawRoot), false);
    assert.equal(fs.existsSync(target.exportDir), false);
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});

test("doctor dry-run returns null when healthy and a stable redacted envelope when issues exist", () => {
  const target = state("alh-notify-doctor-");
  const db = openDatabase(target.databasePath);
  db.prepare(`
    INSERT INTO institutions (id, name, connector_type, enabled, last_attempted_at, last_synced_at)
    VALUES ('doctor-fixture', 'Account name must not leak', 'manual-import', 1, ?, ?)
  `).run("2026-07-13T01:00:00.000Z", "2026-07-13T01:00:00.000Z");
  db.close();
  try {
    const healthy = invoke(["doctor", "--notify-dry-run", "--json"], target);
    assert.equal(healthy.status, 0, healthy.stderr);
    assert.equal(JSON.parse(healthy.stdout).notification, null);

    const update = openDatabase(target.databasePath);
    update.prepare("UPDATE institutions SET last_attempted_at = ? WHERE id = 'doctor-fixture'")
      .run("credential=arbitrary-error-must-not-leak");
    update.close();
    const before = digest(fs.readFileSync(target.databasePath));
    const first = invoke(["doctor", "--notify-dry-run", "--json"], target, {
      DISCORD_WEBHOOK_URL: "credential=doctor-webhook-must-not-leak",
    });
    assert.notEqual(first.status, 0);
    const firstNotification = notification(JSON.parse(first.stdout));
    assert.equal(firstNotification.envelope.kind, "doctor_issue");
    assert.match(firstNotification.envelope.logicalKey, /^doctor:\d{4}-\d{2}-\d{2}$/);
    assert.equal(firstNotification.envelope.content, "doctor_issue\ninstitution_id=doctor-fixture code=invalid_timestamp count=1\n");
    assert.doesNotMatch(JSON.stringify(firstNotification), /credential|arbitrary|webhook|Account name/);
    assert.equal(digest(fs.readFileSync(target.databasePath)), before);
    assert.equal(fs.existsSync(target.rawRoot), false);
    assert.equal(fs.existsSync(target.exportDir), false);

    const second = invoke(["doctor", "--notify-dry-run", "--json"], target);
    assert.notEqual(second.status, 0);
    assert.equal(notification(JSON.parse(second.stdout)).envelope.eventId, firstNotification.envelope.eventId);
    assert.equal(digest(fs.readFileSync(target.databasePath)), before);
    assert.equal(fs.existsSync(target.rawRoot), false);
    assert.equal(fs.existsSync(target.exportDir), false);
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});

test("notification CLI dry-runs never call fetch, HTTP, or HTTPS under poisoned transports", () => {
  const target = state("alh-notify-network-");
  const sentinel = path.join(target.directory, "network-called");
  const preload = path.join(target.directory, "poison-network.mjs");
  fs.writeFileSync(preload, `
    import fs from "node:fs";
    import http from "node:http";
    import https from "node:https";
    const fail = () => { fs.writeFileSync(process.env.NETWORK_SENTINEL, "called"); throw new Error("network poison"); };
    globalThis.fetch = fail;
    http.request = fail;
    http.get = fail;
    https.request = fail;
    https.get = fail;
  `);
  try {
    const result = invoke(["report", "--month", "2030-01", "--notify-dry-run", "--json"], target, {
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${preload}`.trim(),
      NETWORK_SENTINEL: sentinel,
      DISCORD_WEBHOOK_URL: "credential=webhook-poison",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(notification(JSON.parse(result.stdout)).envelope.kind, "monthly_report");
    assert.equal(fs.existsSync(sentinel), false);
    assert.doesNotMatch(result.stdout, /credential|webhook-poison/);

    const source = fs.readFileSync(path.join(root, "src", "cli.ts"), "utf8");
    assert.doesNotMatch(source, /DISCORD_WEBHOOK|node:http|node:https|\bfetch\s*\(/);
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});
