import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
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
const cli = path.join(root, "src", "cli.ts");
const recipient = `age1${"q".repeat(58)}`;

type AgeMode = "success" | "failure" | "wait" | "gate" | "publish-gate";

function installFakeAge(
  directory: string,
  mode: AgeMode,
  observation: string,
  release?: string,
  finished?: string,
): string {
  const bin = path.join(directory, "bin");
  fs.mkdirSync(bin);
  const executable = path.join(bin, "age");
  fs.writeFileSync(executable, `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const mode = ${JSON.stringify(mode)};
const observation = ${JSON.stringify(observation)};
const release = ${JSON.stringify(release ?? "")};
const finished = ${JSON.stringify(finished ?? "")};
const args = process.argv.slice(2);
const recipient = args[1];
const output = args[3];
const input = args[4];
fs.writeFileSync(observation, JSON.stringify({
  recipient,
  output,
  input,
  directoryMode: fs.statSync(path.dirname(input)).mode & 0o777,
  fileMode: fs.statSync(input).mode & 0o777,
  inheritedPassphrase: process.env.AGE_PASSPHRASE ?? null,
}));
if (mode === "failure") {
  fs.writeFileSync(output, "partial encrypted output");
  process.stderr.write("unsafe recipient=" + recipient + " password=must-not-leak\\n");
  process.exit(7);
}
if (mode === "wait") setInterval(() => {}, 1000);
if (mode === "gate" || mode === "publish-gate") {
  const timer = setInterval(() => {
    if (!fs.existsSync(release)) return;
    clearInterval(timer);
    fs.copyFileSync(input, output);
    if (mode === "publish-gate") {
      fs.truncateSync(output, 32 * 1024 * 1024);
      fs.writeFileSync(finished, "ready");
    }
  }, 5);
  if (mode === "gate") {
    const exitTimer = setInterval(() => {
      if (!fs.existsSync(output)) return;
      clearInterval(exitTimer);
      process.exit(0);
    }, 5);
  } else {
    const exitTimer = setInterval(() => {
      if (!fs.existsSync(finished)) return;
      clearInterval(exitTimer);
      process.exit(0);
    }, 5);
  }
}
if (mode === "success") fs.copyFileSync(input, output);
`, { mode: 0o700 });
  return bin;
}

function invoke(
  args: string[],
  environment: { databasePath: string; temporaryRoot: string; bin: string; recipient?: string },
) {
  return spawnSync(tsx, [cli, "backup", ...args], {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${environment.bin}:${process.env.PATH}`,
      ALH_DB: environment.databasePath,
      ALH_BACKUP_TMP_DIR: environment.temporaryRoot,
      ALH_BACKUP_RECIPIENT: environment.recipient ?? "",
      AGE_PASSPHRASE: "must-not-reach-age",
    },
    encoding: "utf8",
  });
}

function invokeAsync(
  args: string[],
  environment: { databasePath: string; temporaryRoot: string; bin: string; recipient?: string },
): { child: ChildProcessWithoutNullStreams; result: Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }> } {
  const child = spawn(process.execPath, ["--import", "tsx", cli, "backup", ...args], {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${environment.bin}:${process.env.PATH}`,
      ALH_DB: environment.databasePath,
      ALH_BACKUP_TMP_DIR: environment.temporaryRoot,
      ALH_BACKUP_RECIPIENT: environment.recipient ?? "",
      AGE_PASSPHRASE: "must-not-reach-age",
    },
    stdio: "pipe",
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const result = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve) => {
    child.once("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return { child, result };
}

function seedDatabase(databasePath: string): void {
  const db = openDatabase(databasePath);
  const repository = new Repository(db);
  repository.upsertInstitution("backup-fixture", "Backup Fixture", "manual-import");
  repository.upsertAccount("backup:account", "backup-fixture", "Backup Account", "bank", "JPY");
  repository.upsertBalance({
    accountId: "backup:account", date: "2026-07-13", amount: 100,
    sourceConnector: "backup-fixture", fetchedAt: "2026-07-13T00:00:00.000Z", rawRef: "fixture",
  });
  db.close();
}

function sha256(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function metadata(file: string): { hash: string; size: bigint; mtimeNs: bigint } {
  const stat = fs.statSync(file, { bigint: true });
  return { hash: sha256(file), size: stat.size, mtimeNs: stat.mtimeNs };
}

function assertFixedFailure(result: ReturnType<typeof invoke>, forbidden?: RegExp): void {
  assert.notEqual(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    command: "backup", status: "failed", error: "backup failed",
  });
  if (forbidden) assert.doesNotMatch(result.stdout, forbidden);
}

async function waitForFile(file: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!fs.existsSync(file)) {
    if (Date.now() > deadline) throw new Error("timed out waiting for synthetic age");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("backup snapshots committed WAL rows, excludes uncommitted rows, and leaves the source unchanged", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-backup-success-"));
  const databasePath = path.join(directory, "store.db");
  const temporaryRoot = path.join(directory, "plaintext-tmp");
  const outputDirectory = path.join(directory, "encrypted");
  const outputPath = path.join(outputDirectory, "store.db.age");
  const observation = path.join(directory, "age-observation.json");
  fs.mkdirSync(temporaryRoot, { mode: 0o700 });
  fs.mkdirSync(outputDirectory);
  const bin = installFakeAge(directory, "success", observation);
  seedDatabase(databasePath);

  const writer = new Database(databasePath);
  writer.pragma("journal_mode = WAL");
  writer.pragma("wal_checkpoint(TRUNCATE)");
  writer.prepare(`INSERT INTO balance_snapshots
    (account_id,date,amount,source_connector,fetched_at,raw_ref)
    VALUES ('backup:account','2026-07-14',200,'backup-fixture','2026-07-14T00:00:00.000Z','fixture')`).run();
  const pending = new Database(databasePath);
  pending.exec("BEGIN IMMEDIATE");
  pending.prepare(`INSERT INTO balance_snapshots
    (account_id,date,amount,source_connector,fetched_at,raw_ref)
    VALUES ('backup:account','2026-07-15',300,'backup-fixture','2026-07-15T00:00:00.000Z','fixture')`).run();
  const sourceBefore = metadata(databasePath);
  const rowsBefore = writer.prepare("SELECT date, amount FROM balance_snapshots ORDER BY date").all();

  try {
    const result = invoke(["--output", outputPath, "--json"], {
      databasePath, temporaryRoot, bin, recipient,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const payload = JSON.parse(result.stdout);
    assert.deepEqual(payload, {
      command: "backup",
      status: "completed",
      path: outputPath,
      bytes: fs.statSync(outputPath).size,
      sha256: sha256(outputPath),
      quickCheck: "ok",
    });
    assert.doesNotMatch(result.stdout, new RegExp(recipient));

    const snapshot = new Database(outputPath, { readonly: true, fileMustExist: true });
    assert.deepEqual(snapshot.pragma("quick_check"), [{ quick_check: "ok" }]);
    assert.deepEqual(snapshot.prepare("SELECT date, amount FROM balance_snapshots ORDER BY date").all(), [
      { date: "2026-07-13", amount: 100 },
      { date: "2026-07-14", amount: 200 },
    ]);
    snapshot.close();
    assert.deepEqual(metadata(databasePath), sourceBefore);
    assert.deepEqual(writer.prepare("SELECT date, amount FROM balance_snapshots ORDER BY date").all(), rowsBefore);

    const observed = JSON.parse(fs.readFileSync(observation, "utf8"));
    assert.equal(observed.directoryMode, 0o700);
    assert.equal(observed.fileMode, 0o600);
    assert.equal(observed.inheritedPassphrase, null);
    assert.equal(path.dirname(observed.output), outputDirectory);
    assert.match(path.basename(observed.output), /^\.store\.db\.age\.[0-9a-f-]+\.tmp$/);
    assert.equal(observed.input.startsWith(`${temporaryRoot}${path.sep}`), true);
    assert.equal(fs.existsSync(observed.input), false);
    assert.deepEqual(fs.readdirSync(temporaryRoot), []);
    assert.deepEqual(fs.readdirSync(outputDirectory), ["store.db.age"]);
    assert.equal(fs.statSync(outputPath).mode & 0o777, 0o600);
  } finally {
    pending.exec("ROLLBACK");
    pending.close();
    writer.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("backup failures are fixed, secret-free, no-clobbering, and clean temporary files", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-backup-failures-"));
  const databasePath = path.join(directory, "store.db");
  const temporaryRoot = path.join(directory, "plaintext-tmp");
  const outputDirectory = path.join(directory, "encrypted");
  fs.mkdirSync(temporaryRoot, { mode: 0o700 });
  fs.mkdirSync(outputDirectory);
  seedDatabase(databasePath);

  try {
    const cases = path.join(directory, "cases");
    fs.mkdirSync(cases);

    const invalidCase = path.join(cases, "invalid");
    fs.mkdirSync(invalidCase);
    const invalidObservation = path.join(invalidCase, "observation");
    const invalidBin = installFakeAge(invalidCase, "success", invalidObservation);
    const invalid = invoke(["--output", path.join(outputDirectory, "invalid.age"), "--recipient", "age1not-valid!", "--json"], {
      databasePath, temporaryRoot, bin: invalidBin,
    });
    assertFixedFailure(invalid, /age1not-valid/);
    assert.equal(fs.existsSync(invalidObservation), false);

    const ageCase = path.join(cases, "age-failure");
    fs.mkdirSync(ageCase);
    const ageObservation = path.join(ageCase, "observation");
    const ageBin = installFakeAge(ageCase, "failure", ageObservation);
    const ageFailure = invoke(["--output", path.join(outputDirectory, "age-failure.age"), "--recipient", recipient, "--json"], {
      databasePath, temporaryRoot, bin: ageBin,
    });
    assertFixedFailure(ageFailure, /recipient|password|must-not-leak/);

    const existing = path.join(outputDirectory, "existing.age");
    fs.writeFileSync(existing, "original encrypted bytes");
    const existingFailure = invoke(["--output", existing, "--recipient", recipient, "--json"], {
      databasePath, temporaryRoot, bin: ageBin,
    });
    assertFixedFailure(existingFailure);
    assert.equal(fs.readFileSync(existing, "utf8"), "original encrypted bytes");

    const corrupt = path.join(directory, "credential=corrupt.db");
    fs.writeFileSync(corrupt, "not sqlite password=hidden");
    const corruptFailure = invoke(["--output", path.join(outputDirectory, "corrupt.age"), "--recipient", recipient, "--json"], {
      databasePath: corrupt, temporaryRoot, bin: ageBin,
    });
    assertFixedFailure(corruptFailure, /credential|password|corrupt/);

    const missing = path.join(directory, "missing.db");
    const missingFailure = invoke(["--output", path.join(outputDirectory, "missing.age"), "--recipient", recipient, "--json"], {
      databasePath: missing, temporaryRoot, bin: ageBin,
    });
    assertFixedFailure(missingFailure);
    assert.equal(fs.existsSync(missing), false);

    const unwritable = path.join(directory, "unwritable");
    fs.mkdirSync(unwritable, { mode: 0o500 });
    const unwritableFailure = invoke(["--output", path.join(unwritable, "backup.age"), "--recipient", recipient, "--json"], {
      databasePath, temporaryRoot, bin: ageBin,
    });
    assertFixedFailure(unwritableFailure);
    fs.chmodSync(unwritable, 0o700);

    assert.deepEqual(fs.readdirSync(temporaryRoot), []);
    assert.deepEqual(fs.readdirSync(outputDirectory), ["existing.age"]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("atomic publication refuses a target created after encryption without changing it", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-backup-race-"));
  const databasePath = path.join(directory, "store.db");
  const temporaryRoot = path.join(directory, "plaintext-tmp");
  const outputDirectory = path.join(directory, "encrypted");
  const outputPath = path.join(outputDirectory, "race.age");
  const observation = path.join(directory, "observation");
  const release = path.join(directory, "release");
  fs.mkdirSync(temporaryRoot, { mode: 0o700 });
  fs.mkdirSync(outputDirectory);
  seedDatabase(databasePath);
  const bin = installFakeAge(directory, "gate", observation, release);
  try {
    const invocation = invokeAsync(["--output", outputPath, "--recipient", recipient, "--json"], {
      databasePath, temporaryRoot, bin,
    });
    await waitForFile(observation);
    fs.writeFileSync(outputPath, "racer wins");
    fs.writeFileSync(release, "go");
    const result = await invocation.result;
    assert.equal(result.code, 1);
    assert.equal(result.signal, null);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), {
      command: "backup", status: "failed", error: "backup failed",
    });
    assert.equal(fs.readFileSync(outputPath, "utf8"), "racer wins");
    assert.deepEqual(fs.readdirSync(temporaryRoot), []);
    assert.deepEqual(fs.readdirSync(outputDirectory), ["race.age"]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("SIGTERM during age and immediately before publication returns non-zero and cleans plaintext and encrypted temp", async () => {
  for (const mode of ["wait", "publish-gate"] as const) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), `alh-backup-sigterm-${mode}-`));
    const databasePath = path.join(directory, "store.db");
    const temporaryRoot = path.join(directory, "plaintext-tmp");
    const outputDirectory = path.join(directory, "encrypted");
    const outputPath = path.join(outputDirectory, `${mode}.age`);
    const observation = path.join(directory, "observation");
    const release = path.join(directory, "release");
    const finished = path.join(directory, "finished");
    fs.mkdirSync(temporaryRoot, { mode: 0o700 });
    fs.mkdirSync(outputDirectory);
    seedDatabase(databasePath);
    const bin = installFakeAge(directory, mode, observation, release, finished);
    try {
      const invocation = invokeAsync(["--output", outputPath, "--recipient", recipient, "--json"], {
        databasePath, temporaryRoot, bin,
      });
      await waitForFile(observation);
      if (mode === "publish-gate") {
        fs.writeFileSync(release, "go");
        await waitForFile(finished);
      }
      assert.equal(invocation.child.kill("SIGTERM"), true);
      const result = await invocation.result;
      assert.equal(result.code, 1, `${mode}: ${result.stderr}`);
      assert.equal(result.signal, null);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), {
        command: "backup", status: "failed", error: "backup failed",
      });
      const observed = JSON.parse(fs.readFileSync(observation, "utf8"));
      assert.equal(fs.existsSync(observed.input), false);
      assert.equal(fs.existsSync(observed.output), false);
      assert.equal(fs.existsSync(outputPath), false);
      assert.deepEqual(fs.readdirSync(temporaryRoot), []);
      assert.deepEqual(fs.readdirSync(outputDirectory), []);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});
