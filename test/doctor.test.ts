import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const tsx = path.join(root, "node_modules", ".bin", "tsx");
const provenance = { sourceConnector: "doctor-fixture", fetchedAt: "2026-07-13T01:00:00.000Z" };

function invoke(
  args: string[],
  options: { databasePath: string; rawRoot: string; exportDir: string },
) {
  return spawnSync(tsx, [path.join(root, "src", "cli.ts"), "doctor", ...args], {
    cwd: root,
    env: {
      ...process.env,
      ALH_DB: options.databasePath,
      ALH_RAW_DIR: options.rawRoot,
      ALH_EXPORT_DIR: options.exportDir,
      SBI_EXECUTIONS_CSV: "/credential=doctor-must-not-use",
    },
    encoding: "utf8",
  });
}

function fileHash(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function seedInstitution(
  db: Database.Database,
  id: string,
  attempted: string | null,
  synced: string | null,
  enabled = 1,
): void {
  db.prepare(`
    INSERT INTO institutions (id, name, connector_type, enabled, last_attempted_at, last_synced_at)
    VALUES (?, ?, 'manual-import', ?, ?, ?)
  `).run(id, id, enabled, attempted, synced);
}

test("alh doctor reports a deterministic healthy snapshot without reading raw bodies or changing the Store", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-doctor-healthy-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  const exportDir = path.join(directory, "exports");
  const rawRef = "doctor-fixture/2026-07-13/snapshot.json";
  const artifact = path.join(rawRoot, rawRef);
  fs.mkdirSync(path.dirname(artifact), { recursive: true });
  fs.writeFileSync(artifact, "credential=raw-body-must-not-be-read\n");
  const db = openDatabase(databasePath); const repository = new Repository(db);
  repository.upsertInstitution("doctor-fixture", "Doctor Fixture", "manual-import");
  repository.upsertAccount("doctor:account", "doctor-fixture", "Doctor Account", "bank", "JPY");
  repository.upsertBalance({ accountId: "doctor:account", date: "2026-07-13", amount: 100, rawRef, ...provenance });
  repository.upsertTransaction({
    accountId: "doctor:account", date: "2026-07-13", content: "Fixture", amount: -10,
    currency: "JPY", rawRef, ...provenance,
  });
  repository.upsertPosition({
    accountId: "doctor:account", date: "2026-07-13", symbol: "FIX", name: "Fixture",
    quantity: 1, acquisitionPrice: 90, currency: "JPY", rawRef, ...provenance,
  });
  db.prepare("UPDATE institutions SET last_attempted_at = ?, last_synced_at = ? WHERE id = ?")
    .run("2026-07-13T01:00:00.000Z", "2026-07-13T01:00:00.000Z", "doctor-fixture");
  db.close();
  fs.chmodSync(artifact, 0);
  const before = fileHash(databasePath);
  try {
    const first = invoke(["--json"], { databasePath, rawRoot, exportDir });
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stderr, "");
    const payload = JSON.parse(first.stdout);
    assert.equal(payload.status, "healthy");
    assert.deepEqual(payload.database, { quickCheck: "ok", foreignKeyCheck: "ok", foreignKeyViolations: 0 });
    assert.deepEqual(payload.institutions, [{
      id: "doctor-fixture", enabled: true,
      lastAttemptedAt: "2026-07-13T01:00:00.000Z", lastSyncedAt: "2026-07-13T01:00:00.000Z",
      state: "synced", status: "healthy",
    }]);
    assert.deepEqual(payload.rawReferences, {
      status: "ok", referenced: 1, valid: 1, absolute: 0, escape: 0, outsideRoot: 0, missing: 0,
    });
    assert.deepEqual(payload.issues, []);

    const second = invoke(["--json"], { databasePath, rawRoot, exportDir });
    assert.equal(second.stdout, first.stdout);
    assert.equal(fileHash(databasePath), before);
    assert.equal(fs.existsSync(exportDir), false);
  } finally {
    fs.chmodSync(artifact, 0o600);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("empty Store is a deterministic warning with successful JSON and human exits", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-doctor-empty-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw-not-created");
  const exportDir = path.join(directory, "exports-not-created");
  openDatabase(databasePath).close();
  try {
    const json = invoke(["--json"], { databasePath, rawRoot, exportDir });
    assert.equal(json.status, 0, json.stderr);
    const payload = JSON.parse(json.stdout);
    assert.equal(payload.status, "warning");
    assert.deepEqual(payload.institutions, []);
    assert.deepEqual(payload.issues, [{ severity: "warning", code: "no_institutions", message: "no institutions are configured" }]);

    const human = invoke([], { databasePath, rawRoot, exportDir });
    assert.equal(human.status, 0, human.stderr);
    assert.match(human.stdout, /^Doctor status: WARNING/m);
    assert.match(human.stdout, /Institutions:\n- none/);
    assert.match(human.stdout, /WARNING no_institutions/);
    assert.equal(fs.existsSync(rawRoot), false);
    assert.equal(fs.existsSync(exportDir), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("institution states are ordered and latest failed attempts make doctor non-zero without a stale threshold", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-doctor-institutions-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  const exportDir = path.join(directory, "exports");
  const db = openDatabase(databasePath);
  seedInstitution(db, "a-never-attempted", null, null);
  seedInstitution(db, "b-never-synced", "2026-07-13T01:00:00.000Z", null, 0);
  seedInstitution(db, "c-latest-failed", "2026-07-13T02:00:00.000Z", "2026-07-13T01:00:00.000Z");
  seedInstitution(db, "d-synced", "2026-07-13T01:00:00.000Z", "2026-07-13T01:00:00.000Z");
  seedInstitution(db, "e-disabled-latest-failed", "2026-07-13T02:00:00.000Z", "2026-07-13T01:00:00.000Z", 0);
  seedInstitution(db, "f-invalid-timestamp", "credential=not-a-timestamp", null);
  db.close();
  try {
    const result = invoke(["--json"], { databasePath, rawRoot, exportDir });
    assert.notEqual(result.status, 0);
    assert.equal(result.stderr, "");
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.status, "error");
    assert.deepEqual(payload.institutions.map((institution: Record<string, unknown>) => [
      institution.id, institution.enabled, institution.state, institution.status,
    ]), [
      ["a-never-attempted", true, "never_attempted", "warning"],
      ["b-never-synced", false, "never_synced", "warning"],
      ["c-latest-failed", true, "latest_attempt_failed", "error"],
      ["d-synced", true, "synced", "healthy"],
      ["e-disabled-latest-failed", false, "latest_attempt_failed", "warning"],
      ["f-invalid-timestamp", true, "invalid_timestamp", "error"],
    ]);
    assert.equal(JSON.stringify(payload).includes("stale"), false);
    assert.doesNotMatch(result.stdout, /credential=not-a-timestamp/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("raw reference audit counts absolute, escape, symlink-outside, and missing refs without disclosing paths", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-doctor-raw-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  const exportDir = path.join(directory, "exports");
  const outside = path.join(directory, "credential=outside");
  fs.mkdirSync(rawRoot, { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.json"), "secret\n");
  fs.symlinkSync(outside, path.join(rawRoot, "linked-outside"));
  const db = openDatabase(databasePath); const repository = new Repository(db);
  repository.upsertInstitution("doctor-fixture", "Doctor Fixture", "manual-import");
  repository.upsertAccount("doctor:account", "doctor-fixture", "Doctor Account", "bank", "JPY");
  repository.upsertBalance({
    accountId: "doctor:account", date: "2026-07-10", amount: 1,
    rawRef: "/password=absolute/secret.json", ...provenance,
  });
  repository.upsertBalance({
    accountId: "doctor:account", date: "2026-07-11", amount: 2,
    rawRef: "linked-outside/secret.json", ...provenance,
  });
  repository.upsertTransaction({
    accountId: "doctor:account", date: "2026-07-12", content: "Fixture", amount: -1,
    currency: "JPY", rawRef: "../token=escape.json", ...provenance,
  });
  repository.upsertPosition({
    accountId: "doctor:account", date: "2026-07-13", symbol: "FIX", name: "Fixture",
    quantity: 1, acquisitionPrice: 1, currency: "JPY", rawRef: "missing/session=missing.json", ...provenance,
  });
  fs.writeFileSync(path.join(rawRoot, "price.json"), "{}\n");
  repository.upsertPrice({ symbol: "FIX", date: "2026-07-13", price: 1, currency: "JPY", rawRef: "price.json", ...provenance });
  repository.upsertPrice({ symbol: "FIX", date: "2026-07-12", price: 1, currency: "JPY", rawRef: "price.json", ...provenance });
  db.prepare("UPDATE institutions SET last_attempted_at = last_synced_at = ? WHERE id = ?")
    .run("2026-07-13T01:00:00.000Z", "doctor-fixture");
  db.close();
  try {
    const result = invoke(["--json"], { databasePath, rawRoot, exportDir });
    assert.notEqual(result.status, 0);
    assert.equal(result.stderr, "");
    const payload = JSON.parse(result.stdout);
    assert.deepEqual(payload.rawReferences, {
      status: "error", referenced: 5, valid: 1, absolute: 1, escape: 1, outsideRoot: 1, missing: 1,
    });
    assert.deepEqual(payload.issues.filter((issue: Record<string, unknown>) => String(issue.code).startsWith("raw_reference_"))
      .map((issue: Record<string, unknown>) => [issue.code, issue.count]), [
      ["raw_reference_absolute", 1],
      ["raw_reference_escape", 1],
      ["raw_reference_outside_root", 1],
      ["raw_reference_missing", 1],
    ]);
    assert.doesNotMatch(result.stdout, /password=absolute|token=escape|credential=outside|session=missing|secret\.json/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("foreign key and corrupt database failures are safe, structured, read-only errors", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-doctor-database-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  const exportDir = path.join(directory, "exports");
  openDatabase(databasePath).close();
  const unsafe = new Database(databasePath);
  unsafe.pragma("foreign_keys = OFF");
  unsafe.prepare("INSERT INTO accounts (id, institution_id, name, account_type, currency) VALUES ('orphan', 'missing', 'Orphan', 'bank', 'JPY')").run();
  unsafe.close();
  const before = fileHash(databasePath);
  try {
    const foreignKey = invoke(["--json"], { databasePath, rawRoot, exportDir });
    assert.notEqual(foreignKey.status, 0);
    const payload = JSON.parse(foreignKey.stdout);
    assert.deepEqual(payload.database, { quickCheck: "ok", foreignKeyCheck: "error", foreignKeyViolations: 1 });
    assert.equal(fileHash(databasePath), before);

    const corruptPath = path.join(directory, "credential=corrupt-store.db");
    fs.writeFileSync(corruptPath, "not a sqlite database token=hidden\n");
    const corrupt = invoke(["--json"], { databasePath: corruptPath, rawRoot, exportDir });
    assert.notEqual(corrupt.status, 0);
    assert.equal(corrupt.stderr, "");
    const corruptPayload = JSON.parse(corrupt.stdout);
    assert.equal(corruptPayload.status, "error");
    assert.equal(corruptPayload.database.quickCheck, "error");
    assert.doesNotMatch(corrupt.stdout, /credential=corrupt|token=hidden|not a sqlite database/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("alh doctor --reconcile requires an external contract pin without creating a Store", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-doctor-reconcile-"));
  const databasePath = path.join(directory, "credential=must-not-open.db");
  const rawRoot = path.join(directory, "raw");
  const exportDir = path.join(directory, "exports");
  try {
    const result = invoke(["--reconcile", "--json"], { databasePath, rawRoot, exportDir });
    assert.notEqual(result.status, 0);
    assert.equal(result.stderr, "");
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.status, "error");
    assert.deepEqual(payload.issues, [{
      severity: "error", code: "reconciliation_contract_required", message: "a pinned reconciliation contract is required",
    }]);
    assert.doesNotMatch(result.stdout, /credential=must-not-open/);
    assert.equal(fs.existsSync(databasePath), false);
    assert.equal(fs.existsSync(rawRoot), false);
    assert.equal(fs.existsSync(exportDir), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
