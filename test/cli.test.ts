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
function cli(args: string[], db: string, env: NodeJS.ProcessEnv = {}) {
  return spawnSync("npx", ["tsx", "src/cli.ts", ...args], {
    cwd: root, env: { ...process.env, ALH_DB: db, ...env }, encoding: "utf8",
  });
}

function fileHash(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

test("CLI lists design commands, emits JSON, and fails with non-zero exit", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-cli-"));
  const db = path.join(directory, "store.db");
  openDatabase(db).close();
  try {
    const help = cli(["--help"], db); assert.equal(help.status, 0); for (const command of ["sync", "balance", "networth", "tx", "transfers", "report", "backup", "export", "import", "doctor"]) assert.match(help.stdout, new RegExp(command));
    const balance = cli(["balance", "--json"], db); assert.equal(balance.status, 0); assert.deepEqual(JSON.parse(balance.stdout), { balances: [] });
    const failure = cli(["export", "--format", "bad", "--json"], db); assert.notEqual(failure.status, 0);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("query and explicit export commands require an existing Store and never migrate it", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-cli-readonly-"));
  const commands = [
    ["balance", "--json"],
    ["networth", "--json"],
    ["tx", "--json"],
    ["export", "--format", "json", "--json"],
  ];
  try {
    for (const [index, args] of commands.entries()) {
      const parent = path.join(directory, `missing-${index}`);
      const databasePath = path.join(parent, "typo.db");
      const exportDir = path.join(directory, `missing-exports-${index}`);
      const result = cli(args, databasePath, { ALH_EXPORT_DIR: exportDir });
      assert.notEqual(result.status, 0, args.join(" "));
      assert.equal(fs.existsSync(parent), false, args.join(" "));
      assert.equal(fs.existsSync(databasePath), false, args.join(" "));
      assert.equal(fs.existsSync(exportDir), false, args.join(" "));
    }

    const legacyPath = path.join(directory, "legacy.db");
    const legacy = new Database(legacyPath);
    legacy.exec("CREATE TABLE sentinel (id INTEGER PRIMARY KEY, value TEXT NOT NULL); INSERT INTO sentinel (value) VALUES ('unchanged')");
    legacy.close();
    const legacyBefore = { hash: fileHash(legacyPath), stat: fs.statSync(legacyPath, { bigint: true }) };
    for (const [index, args] of commands.entries()) {
      const result = cli(args, legacyPath, { ALH_EXPORT_DIR: path.join(directory, `legacy-exports-${index}`) });
      assert.notEqual(result.status, 0, args.join(" "));
    }
    const legacyAfter = fs.statSync(legacyPath, { bigint: true });
    assert.equal(fileHash(legacyPath), legacyBefore.hash);
    assert.equal(legacyAfter.size, legacyBefore.stat.size);
    assert.equal(legacyAfter.mtimeNs, legacyBefore.stat.mtimeNs);
    assert.equal(fs.existsSync(`${legacyPath}-wal`), false);
    assert.equal(fs.existsSync(`${legacyPath}-shm`), false);
    const inspected = new Database(legacyPath, { readonly: true, fileMustExist: true });
    assert.deepEqual(inspected.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck().all(), ["sentinel"]);
    assert.equal(inspected.prepare("SELECT value FROM sentinel").pluck().get(), "unchanged");
    inspected.close();

    const currentPath = path.join(directory, "current.db");
    openDatabase(currentPath).close();
    const currentBefore = { hash: fileHash(currentPath), stat: fs.statSync(currentPath, { bigint: true }) };
    for (const args of commands.slice(0, 3)) {
      const result = cli(args, currentPath);
      assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
    }
    const exportDir = path.join(directory, "current-exports");
    const exported = cli(["export", "--format", "json", "--json"], currentPath, { ALH_EXPORT_DIR: exportDir });
    assert.equal(exported.status, 0, exported.stderr);
    assert.equal(fs.readdirSync(exportDir).filter((file) => file.endsWith(".json")).length, 9);
    const currentAfter = fs.statSync(currentPath, { bigint: true });
    assert.equal(fileHash(currentPath), currentBefore.hash);
    assert.equal(currentAfter.size, currentBefore.stat.size);
    assert.equal(currentAfter.mtimeNs, currentBefore.stat.mtimeNs);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("networth CLI carries balances forward, filters inclusively, and rejects invalid ranges", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alh-networth-cli-"));
  const dbPath = path.join(dir, "store.db");
  const db = openDatabase(dbPath); const repository = new Repository(db);
  repository.upsertInstitution("fixture", "Fixture", "manual-import");
  repository.upsertAccount("fixture:a", "fixture", "Account A");
  repository.upsertAccount("fixture:b", "fixture", "Account B");
  repository.upsertAccount("fixture:usd", "fixture", "USD Account", "bank", "USD");
  const provenance = { sourceConnector: "fixture", fetchedAt: "2026-01-03T00:00:00Z", rawRef: "fixture" };
  repository.upsertBalance({ accountId: "fixture:a", date: "2026-01-01", amount: 100, ...provenance });
  repository.upsertBalance({ accountId: "fixture:b", date: "2026-01-01", amount: 1000, ...provenance });
  repository.upsertBalance({ accountId: "fixture:a", date: "2026-01-02", amount: 120, ...provenance });
  repository.upsertBalance({ accountId: "fixture:a", date: "2026-01-03", amount: 130, ...provenance });
  repository.upsertBalance({ accountId: "fixture:usd", date: "2026-01-01", amount: 100, ...provenance });
  repository.upsertTransaction({
    accountId: "fixture:usd", date: "2026-01-02", content: "USD transaction", amount: -10,
    currency: "USD", ...provenance,
  });
  db.close();

  try {
    const result = cli(["networth", "--from", "2026-01-02", "--to", "2026-01-03", "--json"], dbPath);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { networth: [
      { date: "2026-01-02", currency: "JPY", amount: 1120 },
      { date: "2026-01-02", currency: "USD", amount: 100 },
      { date: "2026-01-03", currency: "JPY", amount: 1130 },
      { date: "2026-01-03", currency: "USD", amount: 100 },
    ] });
    const transactions = cli(["tx", "--account", "fixture:usd", "--json"], dbPath);
    assert.equal(transactions.status, 0, transactions.stderr);
    assert.equal(JSON.parse(transactions.stdout).transactions[0].currency, "USD");

    for (const args of [
      ["networth", "--from", "2026-1-02", "--json"],
      ["networth", "--from", "2026-02-29", "--json"],
      ["networth", "--from", "2026-01-03", "--to", "2026-01-02", "--json"],
    ]) {
      const invalid = cli(args, dbPath);
      assert.notEqual(invalid.status, 0);
      assert.equal(typeof JSON.parse(invalid.stderr).error, "string");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
