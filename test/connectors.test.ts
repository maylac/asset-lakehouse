import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fixtureSecuritiesConnector, parseFixtureSecuritiesJson } from "../src/connectors/fixture-securities/index.js";
import type { Connector } from "../src/connectors/types.js";
import { syncConnector } from "../src/ingest/sync.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const fixture = path.join(root, "src", "connectors", "fixture-securities", "fixtures", "snapshot.json");

function cli(args: string[], db: string, rawRoot: string) {
  return spawnSync("npx", ["tsx", "src/cli.ts", ...args], {
    cwd: root,
    env: { ...process.env, ALH_DB: db, ALH_RAW_DIR: rawRoot, ALH_EXPORT_DIR: path.join(path.dirname(rawRoot), "exports") },
    encoding: "utf8",
  });
}

test("fixture securities parser is deterministic and offline", async () => {
  const source = fs.readFileSync(fixture, "utf8");
  const first = parseFixtureSecuritiesJson(source);
  assert.deepEqual(parseFixtureSecuritiesJson(source), first);
  assert.deepEqual(await fixtureSecuritiesConnector.parse([{ path: fixture, kind: "json", fetchedAt: "2026-07-12T00:00:00Z" }]), first);
  assert.deepEqual(first.map((record) => record.kind), ["balance", "position", "price"]);
});

test("alh sync copies fixture raw, persists records, and makes balance observable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alh-connector-"));
  const db = path.join(dir, "store.db");
  const rawRoot = path.join(dir, "raw");
  try {
    const sync = cli(["sync", "fixture-securities", "--json"], db, rawRoot);
    assert.equal(sync.status, 0, sync.stderr);
    const result = JSON.parse(sync.stdout) as { results: Array<{ artifacts: string[]; records: number }> };
    assert.equal(result.results[0].records, 3);
    const copiedRaw = path.join(rawRoot, result.results[0].artifacts[0]);
    assert.equal(fs.existsSync(copiedRaw), true);
    assert.equal(fs.readFileSync(copiedRaw, "utf8"), fs.readFileSync(fixture, "utf8"));

    const balance = cli(["balance", "--json"], db, rawRoot);
    assert.equal(balance.status, 0, balance.stderr);
    assert.deepEqual(JSON.parse(balance.stdout), {
      balances: [{ accountId: "fixture-securities:brokerage", name: "fixture-securities:brokerage", date: "2026-07-12", amount: 1250000, currency: "JPY" }],
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("alh sync without an institution does not run fixture connectors", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alh-no-default-fixture-"));
  const db = path.join(dir, "store.db");
  const rawRoot = path.join(dir, "raw");
  openDatabase(db).close();
  try {
    const sync = cli(["sync", "--json"], db, rawRoot);
    assert.notEqual(sync.status, 0);
    assert.match(sync.stderr, /no default sync connectors configured/);

    const inspected = openDatabase(db, true);
    try {
      assert.equal((inspected.prepare("SELECT COUNT(*) count FROM balance_snapshots").get() as { count: number }).count, 0);
      assert.equal((inspected.prepare("SELECT COUNT(*) count FROM institutions").get() as { count: number }).count, 0);
    } finally {
      inspected.close();
    }
    assert.equal(fs.existsSync(rawRoot), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fetch-only and parse-only keep raw capture separate from store writes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alh-sync-modes-"));
  const db = openDatabase();
  const repository = new Repository(db);
  try {
    const fetched = await syncConnector(fixtureSecuritiesConnector, { repository, rawRoot: dir, fetchOnly: true });
    assert.equal(fetched.mode, "fetch-only");
    assert.equal(fetched.records, 0);
    assert.deepEqual(repository.balances(), []);

    const parsed = await syncConnector(fixtureSecuritiesConnector, { repository, rawRoot: dir, parseOnly: true });
    assert.equal(parsed.mode, "parse-only");
    assert.equal(parsed.records, 3);
    assert.equal(repository.balances()[0].amount, 1250000);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("failed connector fetch is attempted exactly once", async () => {
  let attempts = 0;
  const connector: Connector = {
    id: "failing-fixture",
    type: "scraper",
    async fetch() {
      attempts += 1;
      throw new Error("fixture login failed");
    },
    async parse() { return []; },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alh-no-retry-"));
  const db = openDatabase();
  try {
    await assert.rejects(syncConnector(connector, { repository: new Repository(db), rawRoot: dir }), /fixture login failed/);
    assert.equal(attempts, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sync rejects conflicting currencies for one account before financial Store writes", async () => {
  const connector: Connector = {
    id: "currency-conflict-fixture",
    type: "manual-import",
    async fetch(ctx) {
      await fs.promises.mkdir(ctx.rawDir, { recursive: true });
      await fs.promises.writeFile(path.join(ctx.rawDir, "snapshot.json"), "{}\n");
      return [{ path: "snapshot.json", kind: "json", fetchedAt: "2026-07-13T00:00:00Z" }];
    },
    async parse() {
      return [
        { kind: "balance", accountId: "conflict:account", date: "2026-07-13", amount: 1000, currency: "JPY" },
        { kind: "transaction", accountId: "conflict:account", date: "2026-07-13", amount: -10, content: "USD row", currency: "USD" },
      ];
    },
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-currency-conflict-"));
  const db = openDatabase(); const repository = new Repository(db);
  try {
    await assert.rejects(syncConnector(connector, { repository, rawRoot: directory }), /currency mismatch for account conflict:account: JPY != USD/);
    for (const table of ["accounts", "balance_snapshots", "transactions", "positions", "prices"]) {
      assert.equal((db.prepare(`SELECT COUNT(*) count FROM ${table}`).get() as { count: number }).count, 0, table);
    }
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("scheduled sync claims one attempt per Tokyo day and allows the next day", async () => {
  let attempts = 0;
  const connector: Connector = {
    id: "scheduled-fixture",
    type: "manual-import",
    async fetch(ctx) {
      attempts += 1;
      await fs.promises.mkdir(ctx.rawDir, { recursive: true });
      await fs.promises.writeFile(path.join(ctx.rawDir, "snapshot.json"), "{}\n");
      return [{ path: "snapshot.json", kind: "json", fetchedAt: "2026-07-13T14:59:59Z" }];
    },
    async parse() { return []; },
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-scheduled-day-"));
  const db = openDatabase(); const repository = new Repository(db);

  try {
    const first = await syncConnector(connector, {
      repository, rawRoot: directory, scheduled: true,
      now: () => new Date("2026-07-13T14:59:59Z"),
    });
    assert.equal(first.status, "completed");
    assert.equal(attempts, 1);

    const duplicate = await syncConnector(connector, {
      repository, rawRoot: directory, scheduled: true,
      now: () => new Date("2026-07-13T14:59:59Z"),
    });
    assert.deepEqual(duplicate, {
      connectorId: "scheduled-fixture",
      mode: "full",
      artifacts: [],
      records: 0,
      transferCandidates: 0,
      status: "skipped",
      skipReason: "already-attempted-today",
    });
    assert.equal(attempts, 1);

    const nextTokyoDay = await syncConnector(connector, {
      repository, rawRoot: directory, scheduled: true,
      now: () => new Date("2026-07-13T15:00:00Z"),
    });
    assert.equal(nextTokyoDay.status, "completed");
    assert.equal(attempts, 2);
    assert.deepEqual(db.prepare("SELECT last_attempted_at attempted, last_synced_at synced FROM institutions WHERE id = ?").get(connector.id), {
      attempted: "2026-07-13T15:00:00.000Z",
      synced: "2026-07-13T15:00:00.000Z",
    });
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("failed scheduled fetch is not retried automatically, while manual sync remains allowed", async () => {
  let attempts = 0;
  const connector: Connector = {
    id: "scheduled-failure-fixture",
    type: "scraper",
    async fetch(ctx) {
      attempts += 1;
      if (attempts === 1) throw new Error("fixture login failed");
      await fs.promises.mkdir(ctx.rawDir, { recursive: true });
      await fs.promises.writeFile(path.join(ctx.rawDir, "snapshot.json"), "{}\n");
      return [{ path: "snapshot.json", kind: "json", fetchedAt: "2026-07-13T01:00:00Z" }];
    },
    async parse() { return []; },
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-scheduled-failure-"));
  const db = openDatabase(); const repository = new Repository(db);
  const clock = () => new Date("2026-07-13T01:00:00Z");

  try {
    await assert.rejects(syncConnector(connector, { repository, rawRoot: directory, scheduled: true, now: clock }), /fixture login failed/);
    assert.equal(attempts, 1);
    assert.deepEqual(db.prepare("SELECT last_attempted_at attempted, last_synced_at synced FROM institutions WHERE id = ?").get(connector.id), {
      attempted: "2026-07-13T01:00:00.000Z",
      synced: null,
    });

    const skipped = await syncConnector(connector, { repository, rawRoot: directory, scheduled: true, now: clock });
    assert.equal(skipped.status, "skipped");
    assert.equal(attempts, 1);

    const manual = await syncConnector(connector, { repository, rawRoot: directory, now: clock });
    assert.equal(manual.status, "completed");
    assert.equal(attempts, 2);
    const afterManual = await syncConnector(connector, { repository, rawRoot: directory, scheduled: true, now: clock });
    assert.equal(afterManual.status, "skipped");
    assert.equal(attempts, 2);
    assert.equal((db.prepare("SELECT last_synced_at synced FROM institutions WHERE id = ?").get(connector.id) as { synced: string | null }).synced, "2026-07-13T01:00:00.000Z");
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("scheduled fetch-only is gated and parse-only leaves sync timestamps unchanged", async () => {
  let attempts = 0;
  const connector: Connector = {
    id: "scheduled-modes-fixture",
    type: "manual-import",
    async fetch(ctx) {
      attempts += 1;
      await fs.promises.mkdir(ctx.rawDir, { recursive: true });
      await fs.promises.writeFile(path.join(ctx.rawDir, "snapshot.json"), "{}\n");
      return [{ path: "snapshot.json", kind: "json", fetchedAt: "2026-07-13T02:00:00Z" }];
    },
    async parse() { return []; },
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-scheduled-modes-"));
  const db = openDatabase(); const repository = new Repository(db);

  try {
    const fetched = await syncConnector(connector, {
      repository, rawRoot: directory, fetchOnly: true, scheduled: true,
      now: () => new Date("2026-07-13T02:00:00Z"),
    });
    assert.equal(fetched.status, "completed");
    const duplicate = await syncConnector(connector, {
      repository, rawRoot: directory, fetchOnly: true, scheduled: true,
      now: () => new Date("2026-07-13T03:00:00Z"),
    });
    assert.equal(duplicate.status, "skipped");
    assert.equal(attempts, 1);
    const beforeParse = db.prepare("SELECT last_attempted_at attempted, last_synced_at synced FROM institutions WHERE id = ?").get(connector.id);
    assert.deepEqual(beforeParse, { attempted: "2026-07-13T02:00:00.000Z", synced: null });

    const parsed = await syncConnector(connector, {
      repository, rawRoot: directory, parseOnly: true, scheduled: true,
      now: () => new Date("2026-07-14T02:00:00Z"),
    });
    assert.equal(parsed.status, "completed");
    assert.deepEqual(db.prepare("SELECT last_attempted_at attempted, last_synced_at synced FROM institutions WHERE id = ?").get(connector.id), beforeParse);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("alh sync --scheduled emits a structured skip and manual sync bypasses the gate", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-scheduled-cli-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  try {
    const first = cli(["sync", "fixture-securities", "--scheduled", "--json"], databasePath, rawRoot);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(JSON.parse(first.stdout).results[0].status, "completed");

    const repeated = cli(["sync", "fixture-securities", "--scheduled", "--json"], databasePath, rawRoot);
    assert.equal(repeated.status, 0, repeated.stderr);
    assert.deepEqual(JSON.parse(repeated.stdout).results[0], {
      connectorId: "fixture-securities",
      mode: "full",
      artifacts: [],
      records: 0,
      transferCandidates: 0,
      status: "skipped",
      skipReason: "already-attempted-today",
    });

    const manual = cli(["sync", "fixture-securities", "--json"], databasePath, rawRoot);
    assert.equal(manual.status, 0, manual.stderr);
    assert.equal(JSON.parse(manual.stdout).results[0].status, "completed");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
