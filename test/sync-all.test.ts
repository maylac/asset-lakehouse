import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Connector } from "../src/connectors/types.js";
import { syncAll } from "../src/ingest/sync-all.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const tsx = path.join(root, "node_modules", ".bin", "tsx");

function fakeConnector(id: string, fail = false): Connector {
  return {
    id,
    type: "manual-import",
    async fetch(ctx) {
      if (fail) throw new Error("token=fixture-secret\nsynthetic stack line");
      await fs.promises.mkdir(ctx.rawDir, { recursive: true });
      await fs.promises.writeFile(path.join(ctx.rawDir, "snapshot.json"), "{}\n");
      return [{ path: "snapshot.json", kind: "json", fetchedAt: "2026-07-13T01:00:00.000Z" }];
    },
    async parse() { return []; },
  };
}

function invokeSync(args: string[], databasePath: string, rawRoot: string, exportDir: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, ALH_DB: databasePath, ALH_RAW_DIR: rawRoot, ALH_EXPORT_DIR: exportDir };
  for (const key of [
    "SBI_EXECUTIONS_CSV", "SBI_PORTFOLIO_CSV", "SBI_ACCOUNT_ID", "SBI_ACCOUNT_CURRENCY",
    "SBI_AS_OF_DATE", "SBI_EXPECTED_SECTIONS",
  ]) delete env[key];
  return spawnSync(tsx, [path.join(root, "src", "cli.ts"), "sync", ...args, "--json"], {
    cwd: root,
    env,
    encoding: "utf8",
  });
}

test("syncAll isolates fail-first, runs succeed-second, exports once, and preserves the scheduler gate", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sync-all-partial-"));
  const db = openDatabase(); const repository = new Repository(db);
  const failing = fakeConnector("fail-first", true);
  const succeeding = fakeConnector("succeed-second");
  let exports = 0;
  try {
    const options = {
      repository, rawRoot: directory, scheduled: true,
      now: () => new Date("2026-07-13T01:00:00.000Z"),
    };
    const first = await syncAll([failing, succeeding], options, () => { exports += 1; return []; });
    assert.equal(first.status, "failed");
    assert.deepEqual(first.results[0], {
      connectorId: "fail-first", mode: "full", status: "failed", error: "connector sync failed",
    });
    assert.equal(first.results[1].status, "completed");
    assert.equal(exports, 1);
    assert.doesNotMatch(JSON.stringify(first), /fixture-secret|synthetic stack|token=/);
    assert.deepEqual(db.prepare(`
      SELECT id, last_attempted_at attempted, last_synced_at synced
      FROM institutions ORDER BY id
    `).all(), [
      { id: "fail-first", attempted: "2026-07-13T01:00:00.000Z", synced: null },
      { id: "succeed-second", attempted: "2026-07-13T01:00:00.000Z", synced: "2026-07-13T01:00:00.000Z" },
    ]);

    const repeated = await syncAll([failing, succeeding], options, () => { exports += 1; return []; });
    assert.equal(repeated.status, "completed");
    assert.deepEqual(repeated.results.map((result) => result.status), ["skipped", "skipped"]);
    assert.equal(exports, 1);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("syncAll does not export all-failed or fetch-only runs and exports mixed parse-only success once", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sync-all-modes-"));
  const db = openDatabase(); const repository = new Repository(db);
  const firstFailure = fakeConnector("all-failed-a", true);
  const secondFailure = fakeConnector("all-failed-b", true);
  const parseSuccess = fakeConnector("parse-success");
  let exports = 0;
  const generate = () => { exports += 1; return []; };
  try {
    const allFailed = await syncAll([firstFailure, secondFailure], { repository, rawRoot: directory }, generate);
    assert.equal(allFailed.status, "failed");
    assert.deepEqual(allFailed.results.map((result) => result.status), ["failed", "failed"]);
    assert.equal(exports, 0);

    const fetched = await syncAll([parseSuccess], { repository, rawRoot: directory, fetchOnly: true }, generate);
    assert.equal(fetched.status, "completed");
    assert.equal(fetched.results[0].mode, "fetch-only");
    assert.equal(exports, 0);

    const parsed = await syncAll(
      [fakeConnector("missing-parse-raw"), parseSuccess],
      { repository, rawRoot: directory, parseOnly: true },
      generate,
    );
    assert.equal(parsed.status, "failed");
    assert.deepEqual(parsed.results.map((result) => result.status), ["failed", "completed"]);
    assert.equal(parsed.results[1].mode, "parse-only");
    assert.equal(exports, 1);

    const skipMixed = fakeConnector("skip-mixed");
    const mixed = await syncAll(
      [skipMixed, skipMixed],
      {
        repository, rawRoot: directory, scheduled: true,
        now: () => new Date("2026-07-13T01:00:00.000Z"),
      },
      generate,
    );
    assert.equal(mixed.status, "completed");
    assert.deepEqual(mixed.results.map((result) => result.status), ["completed", "skipped"]);
    assert.equal(exports, 2);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("syncAll retains successful results and exposes only a fixed message when export fails", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sync-all-export-failure-"));
  const db = openDatabase(); const repository = new Repository(db);
  try {
    const result = await syncAll([fakeConnector("export-success")], { repository, rawRoot: directory }, () => {
      throw new Error("credential=fixture-secret\nsynthetic export stack");
    });
    assert.equal(result.status, "failed");
    assert.equal(result.results[0].status, "completed");
    assert.equal(result.exportError, "export generation failed");
    assert.doesNotMatch(JSON.stringify(result), /fixture-secret|synthetic export stack|credential=/);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("alh sync exits non-zero but keeps fail-first and succeed-second results plus partial exports on stdout", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sync-cli-partial-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  const exportDir = path.join(directory, "exports");
  try {
    const result = invokeSync(["sbi-securities", "fixture-securities"], databasePath, rawRoot, exportDir);
    assert.notEqual(result.status, 0);
    assert.equal(result.stderr, "");
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.status, "failed");
    assert.deepEqual(payload.results.map((entry: Record<string, unknown>) => [entry.connectorId, entry.status]), [
      ["sbi-securities", "failed"],
      ["fixture-securities", "completed"],
    ]);
    assert.equal(payload.results[0].error, "connector sync failed");
    assert.equal(payload.exports.length, 18);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("alh sync export failure exits non-zero while retaining completed connector JSON", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sync-cli-export-failure-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  const exportDir = path.join(directory, "exports");
  fs.mkdirSync(path.join(exportDir, "institutions.json"), { recursive: true });
  try {
    const result = invokeSync(["fixture-securities"], databasePath, rawRoot, exportDir);
    assert.notEqual(result.status, 0);
    assert.equal(result.stderr, "");
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.status, "failed");
    assert.equal(payload.results[0].status, "completed");
    assert.equal(payload.exportError, "export generation failed");
    assert.equal("exports" in payload, false);
    assert.deepEqual(fs.readdirSync(exportDir).filter((file) => file.endsWith(".tmp")), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
