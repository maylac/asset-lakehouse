import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { planRawRetention, RawRetentionFailure } from "../src/raw-retention.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const tsx = path.join(root, "node_modules", ".bin", "tsx");
const hashes = "abcdef0123456789".split("").map((character) => character.repeat(64));
const fetchedAt = "2026-07-13T01:00:00.000Z";

type Fixture = { directory: string; databasePath: string; rawRoot: string; exportDir: string };
type ReferenceKind = "balance" | "transaction" | "position" | "price";

function fixture(): Fixture {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-raw-retention-"));
  const databasePath = path.join(directory, "store.db");
  openDatabase(databasePath).close();
  return {
    directory,
    databasePath,
    rawRoot: path.join(directory, "raw"),
    exportDir: path.join(directory, "exports"),
  };
}

function writeDay(rawRoot: string, namespace: string, date: string, files?: Record<string, string>): string[] {
  const defaults: Record<string, Record<string, string>> = {
    "fixture-securities": { "snapshot.json": `fixture-${date}` },
    "sbi-securities": {
      [`executions-${hashes[0]}.csv`]: "executions",
      [`portfolio-${hashes[1]}.csv`]: "portfolio",
      [`manifest-${hashes[2]}.json`]: "manifest",
    },
    "jquants-v2": {
      [`${hashes[3]}.json`]: "page",
      [`manifest-${hashes[4]}.json`]: "manifest",
    },
    "mf-legacy": { [`${hashes[5]}.db`]: "database" },
    "mf-reconcile": { [`${hashes[6]}.db`]: "reference" },
  };
  const selected = files ?? defaults[namespace];
  const directory = path.join(rawRoot, namespace, date);
  fs.mkdirSync(directory, { recursive: true });
  for (const [name, content] of Object.entries(selected)) fs.writeFileSync(path.join(directory, name), content);
  return Object.keys(selected).map((name) => path.posix.join(namespace, date, name));
}

function seedReferences(databasePath: string, values: Array<{ kind: ReferenceKind; rawRef: string }>): void {
  const db = openDatabase(databasePath);
  const repository = new Repository(db);
  repository.upsertInstitution("retention-fixture", "Retention Fixture", "manual-import");
  repository.upsertAccount("retention:account", "retention-fixture", "Retention", "securities", "JPY");
  for (const [index, value] of values.entries()) {
    const date = `2026-01-${String(index + 1).padStart(2, "0")}`;
    const provenance = { sourceConnector: "retention-fixture", fetchedAt, rawRef: value.rawRef };
    if (value.kind === "balance") {
      repository.upsertBalance({ accountId: "retention:account", date, amount: index + 1, ...provenance });
    } else if (value.kind === "transaction") {
      repository.upsertTransaction({
        accountId: "retention:account", date, content: `row-${index}`, amount: -(index + 1),
        currency: "JPY", ...provenance,
      });
    } else if (value.kind === "position") {
      repository.upsertPosition({
        accountId: "retention:account", date, symbol: `RET${index}`, name: `Retention ${index}`,
        quantity: 1, acquisitionPrice: index + 1, currency: "JPY", ...provenance,
      });
    } else {
      repository.upsertPrice({
        symbol: `PRC${index}`, date, price: index + 1, currency: "JPY", ...provenance,
      });
    }
  }
  db.close();
}

function invoke(args: string[], target: Fixture, poison = "credential=retention-must-not-leak") {
  return spawnSync(tsx, [path.join(root, "src", "cli.ts"), "raw", "retention", ...args], {
    cwd: root,
    env: {
      ...process.env,
      ALH_DB: target.databasePath,
      ALH_RAW_DIR: target.rawRoot,
      ALH_EXPORT_DIR: target.exportDir,
      SBI_EXECUTIONS_CSV: `/tmp/${poison}`,
      JQUANTS_API_KEY: poison,
      DISCORD_WEBHOOK_URL: `https://example.invalid/${poison}`,
    },
    encoding: "utf8",
  });
}

function assertFails(target: Fixture, asOf = "2026-07-13"): void {
  assert.throws(
    () => planRawRetention({ databasePath: target.databasePath, rawRoot: target.rawRoot, asOf }),
    (error: unknown) => error instanceof RawRetentionFailure && error.message === "raw retention planning failed",
  );
}

function digest(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function snapshot(paths: string[]): Array<Record<string, string>> {
  const rows: Array<Record<string, string>> = [];
  const visit = (entry: string, base: string): void => {
    const stat = fs.lstatSync(entry, { bigint: true });
    const relative = path.relative(base, entry) || ".";
    rows.push({
      path: relative,
      kind: stat.isDirectory() ? "directory" : stat.isFile() ? "file" : "other",
      size: String(stat.size),
      mtimeNs: String(stat.mtimeNs),
      ...(stat.isFile() ? { sha256: digest(entry) } : {}),
    });
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(entry).sort()) visit(path.join(entry, child), base);
    }
  };
  for (const target of paths) if (fs.existsSync(target)) visit(target, path.dirname(target));
  return rows;
}

test("retention keeps the as-of month plus 12 prior calendar months and the oldest older day", () => {
  const target = fixture();
  try {
    for (const date of [
      "2024-02-28", "2024-02-29", "2024-12-31", "2025-06-01", "2025-06-30", "2025-07-01", "2026-07-13",
    ]) writeDay(target.rawRoot, "fixture-securities", date);

    const first = planRawRetention({ databasePath: target.databasePath, rawRoot: target.rawRoot, asOf: "2026-07-13" });
    const second = planRawRetention({ databasePath: target.databasePath, rawRoot: target.rawRoot, asOf: "2026-07-13" });
    assert.equal(first.schemaVersion, 1);
    assert.deepEqual(first.days, { total: 7, kept: 5, candidates: 2 });
    assert.deepEqual(first.files, { total: 7, kept: 5, candidates: 2 });
    assert.deepEqual(first.keepReasons, {
      recent: { days: 2, files: 2 },
      monthlyRepresentative: { days: 3, files: 3 },
      referenced: { days: 0, files: 0 },
      pinned: { days: 0, files: 0 },
    });
    assert.equal(first.planSha256, second.planSha256);
    assert.match(first.planSha256, /^[0-9a-f]{64}$/);

    const changedAsOf = planRawRetention({ databasePath: target.databasePath, rawRoot: target.rawRoot, asOf: "2026-07-14" });
    assert.notEqual(changedAsOf.planSha256, first.planSha256);
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});

test("same-byte file pathname replacement changes the plan digest", () => {
  const target = fixture();
  try {
    const rawRef = writeDay(target.rawRoot, "fixture-securities", "2026-07-13")[0];
    const file = path.join(target.rawRoot, ...rawRef.split("/"));
    const first = planRawRetention({ databasePath: target.databasePath, rawRoot: target.rawRoot, asOf: "2026-07-13" });
    const original = fs.lstatSync(file, { bigint: true });
    const replacement = path.join(target.directory, "same-bytes.json");
    fs.copyFileSync(file, replacement);
    fs.renameSync(replacement, file);
    const replaced = fs.lstatSync(file, { bigint: true });
    assert.notEqual(replaced.ino, original.ino);
    assert.equal(digest(file), crypto.createHash("sha256").update(`fixture-2026-07-13`).digest("hex"));

    const second = planRawRetention({ databasePath: target.databasePath, rawRoot: target.rawRoot, asOf: "2026-07-13" });
    assert.notEqual(second.planSha256, first.planSha256);
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});

test("all four Store raw_ref tables retain whole SBI, J-Quants, mf-legacy, and fixture date bundles", () => {
  const target = fixture();
  try {
    const sbiRepresentative = writeDay(target.rawRoot, "sbi-securities", "2024-03-01");
    const sbiReferenced = writeDay(target.rawRoot, "sbi-securities", "2024-03-20");
    const jquantsRepresentative = writeDay(target.rawRoot, "jquants-v2", "2024-04-01");
    const jquantsReferenced = writeDay(target.rawRoot, "jquants-v2", "2024-04-20");
    const mfRepresentative = writeDay(target.rawRoot, "mf-legacy", "2024-05-01");
    const mfReferenced = writeDay(target.rawRoot, "mf-legacy", "2024-05-20", {
      [`${hashes[5]}.db`]: "database",
      [`${hashes[7]}.csv`]: "csv",
    });
    const fixtureRepresentative = writeDay(target.rawRoot, "fixture-securities", "2024-06-01");
    const fixtureReferenced = writeDay(target.rawRoot, "fixture-securities", "2024-06-20");
    writeDay(target.rawRoot, "mf-reconcile", "2020-01-01");
    writeDay(target.rawRoot, "mf-reconcile", "2020-01-02");
    assert.equal(sbiRepresentative.length + jquantsRepresentative.length + mfRepresentative.length + fixtureRepresentative.length, 7);
    seedReferences(target.databasePath, [
      { kind: "balance", rawRef: sbiReferenced[0] },
      { kind: "transaction", rawRef: jquantsReferenced[0] },
      { kind: "position", rawRef: mfReferenced[0] },
      { kind: "price", rawRef: fixtureReferenced[0] },
    ]);

    const plan = planRawRetention({ databasePath: target.databasePath, rawRoot: target.rawRoot, asOf: "2026-07-13" });
    assert.deepEqual(plan.days, { total: 10, kept: 10, candidates: 0 });
    assert.deepEqual(plan.files, { total: 17, kept: 17, candidates: 0 });
    assert.deepEqual(plan.keepReasons, {
      recent: { days: 0, files: 0 },
      monthlyRepresentative: { days: 4, files: 7 },
      referenced: { days: 4, files: 8 },
      pinned: { days: 2, files: 2 },
    });
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});

test("unsafe namespace, layout, date, file type, root, and raw references fail closed", async (context) => {
  const cases: Array<{ name: string; mutate: (target: Fixture) => void }> = [
    { name: "future date", mutate: (target) => { writeDay(target.rawRoot, "fixture-securities", "2026-07-14"); } },
    { name: "invalid date", mutate: (target) => { writeDay(target.rawRoot, "fixture-securities", "2025-02-29"); } },
    { name: "unknown namespace", mutate: (target) => { writeDay(target.rawRoot, "unknown-secret", "2024-01-01", { "snapshot.json": "x" }); } },
    { name: "unknown layout", mutate: (target) => { writeDay(target.rawRoot, "fixture-securities", "2024-01-01", { "secret.txt": "x" }); } },
    { name: "symlink file", mutate: (target) => {
      const outside = path.join(target.directory, "outside.json");
      fs.writeFileSync(outside, "outside");
      const directory = path.join(target.rawRoot, "fixture-securities", "2024-01-01");
      fs.mkdirSync(directory, { recursive: true });
      fs.symlinkSync(outside, path.join(directory, "snapshot.json"));
    } },
    { name: "nonregular file", mutate: (target) => {
      fs.mkdirSync(path.join(target.rawRoot, "fixture-securities", "2024-01-01", "snapshot.json"), { recursive: true });
    } },
    { name: "missing reference", mutate: (target) => { seedReferences(target.databasePath, [{ kind: "balance", rawRef: "fixture-securities/2024-01-01/snapshot.json" }]); } },
    { name: "absolute reference", mutate: (target) => { seedReferences(target.databasePath, [{ kind: "balance", rawRef: "/credential=absolute/raw.json" }]); } },
    { name: "escaping reference", mutate: (target) => { seedReferences(target.databasePath, [{ kind: "balance", rawRef: "../token=escape.json" }]); } },
    { name: "symlink raw root", mutate: (target) => {
      const actual = `${target.rawRoot}-actual`;
      fs.mkdirSync(actual);
      fs.symlinkSync(actual, target.rawRoot);
    } },
  ];

  for (const entry of cases) await context.test(entry.name, () => {
    const target = fixture();
    try {
      entry.mutate(target);
      assertFails(target);
    } finally {
      fs.rmSync(target.directory, { recursive: true, force: true });
    }
  });
});

test("planner reads a WAL Store without changing raw, database, WAL, or export bytes and mtimes", () => {
  const target = fixture();
  const referenced = writeDay(target.rawRoot, "fixture-securities", "2026-07-13")[0];
  fs.mkdirSync(target.exportDir);
  fs.writeFileSync(path.join(target.exportDir, "private-export.json"), "credential=unchanged\n");
  const db = openDatabase(target.databasePath);
  const repository = new Repository(db);
  repository.upsertInstitution("retention-fixture", "Retention Fixture", "manual-import");
  repository.upsertAccount("retention:account", "retention-fixture", "Retention", "bank", "JPY");
  repository.upsertBalance({
    accountId: "retention:account", date: "2026-07-13", amount: 1,
    sourceConnector: "retention-fixture", fetchedAt, rawRef: referenced,
  });
  const wal = `${target.databasePath}-wal`;
  assert.equal(fs.existsSync(wal), true);
  const before = snapshot([target.rawRoot, target.databasePath, wal, target.exportDir]);
  try {
    const plan = planRawRetention({ databasePath: target.databasePath, rawRoot: target.rawRoot, asOf: "2026-07-13" });
    assert.equal(plan.status, "ready");
    assert.deepEqual(snapshot([target.rawRoot, target.databasePath, wal, target.exportDir]), before);
  } finally {
    db.close();
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});

test("CLI emits only fixed safe metadata, has no apply option, and returns fixed nonzero failure", () => {
  const target = fixture();
  const poison = "credential=raw-retention-poison";
  try {
    writeDay(target.rawRoot, "fixture-securities", "2026-07-13", { "snapshot.json": poison });
    const json = invoke(["--as-of", "2026-07-13", "--json"], target, poison);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(json.stderr, "");
    const payload = JSON.parse(json.stdout);
    assert.deepEqual(Object.keys(payload), [
      "command", "schemaVersion", "status", "code", "asOf", "planSha256", "days", "files", "keepReasons",
    ]);
    assert.equal(payload.command, "raw retention");
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.status, "ready");
    assert.equal(payload.code, "raw_retention_plan_ready");
    assert.doesNotMatch(json.stdout, /fixture-securities|snapshot\.json|credential=|DISCORD|JQUANTS|SBI_/);

    const human = invoke(["--as-of", "2026-07-13"], target, poison);
    assert.equal(human.status, 0, human.stderr);
    assert.match(human.stdout, /^Raw retention: READY \(dry-run only\)$/m);
    assert.doesNotMatch(human.stdout, /fixture-securities|snapshot\.json|credential=/);

    const help = spawnSync(tsx, [path.join(root, "src", "cli.ts"), "raw", "retention", "--help"], { cwd: root, encoding: "utf8" });
    assert.equal(help.status, 0, help.stderr);
    assert.doesNotMatch(help.stdout, /--apply/);

    fs.mkdirSync(path.join(target.rawRoot, "credential=unsafe", "2026-01-01"), { recursive: true });
    const failed = invoke(["--as-of", "2026-07-13", "--json"], target, poison);
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stderr, "");
    assert.deepEqual(JSON.parse(failed.stdout), {
      command: "raw retention", status: "failed", code: "raw_retention_plan_failed",
    });
    assert.doesNotMatch(failed.stdout, /credential=|fixture-securities|snapshot\.json/);
  } finally {
    fs.rmSync(target.directory, { recursive: true, force: true });
  }
});
