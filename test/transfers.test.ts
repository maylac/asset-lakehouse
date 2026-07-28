import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Connector } from "../src/connectors/types.js";
import { syncConnector } from "../src/ingest/sync.js";
import { detectTransferCandidates } from "../src/ingest/transfers.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const provenance = { sourceConnector: "fixture", fetchedAt: "2026-07-13T00:00:00Z", rawRef: "fixture.json" };

function createRepository(databasePath = ":memory:") {
  const db = openDatabase(databasePath);
  const repository = new Repository(db);
  repository.upsertInstitution("fixture", "Fixture", "manual-import");
  repository.upsertAccount("fixture:a", "fixture", "Account A", "bank", "JPY");
  repository.upsertAccount("fixture:b", "fixture", "Account B", "bank", "JPY");
  repository.upsertAccount("fixture:usd", "fixture", "USD Account", "bank", "USD");
  return { db, repository };
}

function addTransaction(repository: Repository, accountId: string, date: string, amount: number, content: string, currency = "JPY"): string {
  return repository.upsertTransaction({ accountId, date, amount, content, currency, ...provenance });
}

function states(db: ReturnType<typeof openDatabase>, ids: string[]) {
  return db.prepare(`SELECT id, transfer_state state, transfer_pair_id pairId FROM transactions WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id`).all(...ids) as Array<{ id: string; state: string; pairId: string | null }>;
}

function cli(args: string[], databasePath: string) {
  return spawnSync("npx", ["tsx", "src/cli.ts", ...args], {
    cwd: root,
    env: { ...process.env, ALH_DB: databasePath },
    encoding: "utf8",
  });
}

test("transfer detection is deterministic, one-to-one, currency-safe, and decisions are durable", () => {
  const { db, repository } = createRepository();
  try {
    const outgoing = addTransaction(repository, "fixture:a", "2026-01-10", -1000, "outgoing");
    addTransaction(repository, "fixture:a", "2026-01-11", 1000, "same account");
    const incoming = addTransaction(repository, "fixture:b", "2026-01-12", 1000, "incoming");
    addTransaction(repository, "fixture:a", "2026-01-01", -2000, "outside outgoing");
    addTransaction(repository, "fixture:b", "2026-01-05", 2000, "outside incoming");
    addTransaction(repository, "fixture:a", "2026-01-20", -3000, "same sign A");
    addTransaction(repository, "fixture:b", "2026-01-21", -3000, "same sign B");
    addTransaction(repository, "fixture:a", "2026-01-25", -4000, "JPY outgoing");
    addTransaction(repository, "fixture:usd", "2026-01-26", 4000, "USD incoming", "USD");

    assert.equal(detectTransferCandidates(repository), 1);
    assert.equal(detectTransferCandidates(repository), 0);
    assert.equal(repository.transferCandidates().length, 1);
    const candidateRows = new Map(states(db, [outgoing, incoming]).map((row) => [row.id, row]));
    assert.deepEqual(candidateRows.get(outgoing), { id: outgoing, state: "candidate", pairId: incoming });
    assert.deepEqual(candidateRows.get(incoming), { id: incoming, state: "candidate", pairId: outgoing });

    assert.deepEqual(repository.decideTransfer(outgoing, "confirmed"), { id: outgoing, pairId: incoming, state: "confirmed" });
    assert.equal(states(db, [outgoing, incoming]).every((row) => row.state === "confirmed"), true);
    assert.equal(detectTransferCandidates(repository), 0);

    const rejectedOutgoing = addTransaction(repository, "fixture:a", "2026-02-01", -500, "rejected outgoing");
    const rejectedIncoming = addTransaction(repository, "fixture:b", "2026-02-03", 500, "rejected incoming");
    assert.equal(detectTransferCandidates(repository), 1);
    assert.deepEqual(repository.decideTransfer(rejectedIncoming, "rejected"), {
      id: rejectedIncoming,
      pairId: rejectedOutgoing,
      state: "rejected",
    });
    assert.equal(states(db, [rejectedOutgoing, rejectedIncoming]).every((row) => row.state === "rejected"), true);
    assert.equal(detectTransferCandidates(repository), 0);
    assert.equal(repository.transferCandidates().length, 0);
    assert.throws(() => repository.decideTransfer("missing", "confirmed"), /unknown transaction/);
    assert.throws(() => repository.decideTransfer(rejectedOutgoing, "confirmed"), /not a transfer candidate/);
  } finally {
    db.close();
  }
});

test("ambiguous transfer candidates keep the same one-to-one pairs regardless of insert order", () => {
  const rows = [
    ["fixture:a", "2026-05-01", -1200, "outgoing first"],
    ["fixture:a", "2026-05-02", -1200, "outgoing second"],
    ["fixture:b", "2026-05-02", 1200, "incoming first"],
    ["fixture:b", "2026-05-03", 1200, "incoming second"],
  ] as const;

  const detect = (orderedRows: typeof rows | readonly (typeof rows)[number][]) => {
    const { db, repository } = createRepository();
    try {
      for (const [accountId, date, amount, content] of orderedRows) {
        addTransaction(repository, accountId, date, amount, content);
      }
      assert.equal(detectTransferCandidates(repository), 2);
      return repository.transferCandidates()
        .map(({ id, pairId }) => [id, pairId].sort().join(":"))
        .sort();
    } finally {
      db.close();
    }
  };

  assert.deepEqual(detect(rows), detect([...rows].reverse()));
});

test("transfer detection uses transaction currency snapshots instead of current account currency", () => {
  const { db, repository } = createRepository();
  try {
    addTransaction(repository, "fixture:a", "2026-06-01", -1000, "JPY outgoing", "JPY");
    addTransaction(repository, "fixture:b", "2026-06-02", 1000, "USD incoming", "USD");
    assert.equal(detectTransferCandidates(repository), 0);
    assert.deepEqual(repository.transferCandidates(), []);
  } finally {
    db.close();
  }
});

test("normal sync detects transfer candidates without external access", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-transfer-sync-"));
  const { db, repository } = createRepository();
  const connector: Connector = {
    id: "transfer-sync",
    type: "manual-import",
    async fetch(ctx) {
      fs.mkdirSync(ctx.rawDir, { recursive: true });
      fs.writeFileSync(path.join(ctx.rawDir, "transactions.json"), "{}\n");
      return [{ path: "transactions.json", kind: "json", fetchedAt: "2026-07-13T00:00:00Z" }];
    },
    async parse() {
      return [
        { kind: "transaction", accountId: "transfer-sync:a", date: "2026-07-10", amount: -2500, content: "sync outgoing", currency: "JPY" },
        { kind: "transaction", accountId: "transfer-sync:b", date: "2026-07-11", amount: 2500, content: "sync incoming", currency: "JPY" },
      ];
    },
  };

  try {
    const result = await syncConnector(connector, { repository, rawRoot: directory });
    assert.equal(result.transferCandidates, 1);
    assert.equal(repository.transferCandidates().length, 1);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("alh transfers lists candidates and applies confirm/reject with JSON failures", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-transfers-cli-"));
  const databasePath = path.join(directory, "store.db");
  const setup = createRepository(databasePath);
  addTransaction(setup.repository, "fixture:a", "2026-03-01", -700, "CLI confirm outgoing");
  addTransaction(setup.repository, "fixture:b", "2026-03-02", 700, "CLI confirm incoming");
  setup.db.close();

  try {
    const listed = cli(["transfers", "--json"], databasePath);
    assert.equal(listed.status, 0, listed.stderr);
    const listing = JSON.parse(listed.stdout) as { detected: number; candidates: Array<{ id: string; pairId: string }> };
    assert.equal(listing.detected, 1);
    assert.equal(listing.candidates.length, 1);

    const conflicting = cli(["transfers", "--confirm", listing.candidates[0].id, "--reject", listing.candidates[0].id, "--json"], databasePath);
    assert.notEqual(conflicting.status, 0);
    assert.match(JSON.parse(conflicting.stderr).error, /mutually exclusive/);
    const unknown = cli(["transfers", "--confirm", "missing", "--json"], databasePath);
    assert.notEqual(unknown.status, 0);
    assert.match(JSON.parse(unknown.stderr).error, /unknown transaction/);

    const confirmed = cli(["transfers", "--confirm", listing.candidates[0].pairId, "--json"], databasePath);
    assert.equal(confirmed.status, 0, confirmed.stderr);
    assert.equal(JSON.parse(confirmed.stdout).decision.state, "confirmed");

    const writer = openDatabase(databasePath);
    addTransaction(new Repository(writer), "fixture:a", "2026-04-01", -900, "CLI reject outgoing");
    addTransaction(new Repository(writer), "fixture:b", "2026-04-02", 900, "CLI reject incoming");
    writer.close();
    const secondListing = JSON.parse(cli(["transfers", "--json"], databasePath).stdout) as { candidates: Array<{ id: string }> };
    assert.equal(secondListing.candidates.length, 1);
    const rejected = cli(["transfers", "--reject", secondListing.candidates[0].id, "--json"], databasePath);
    assert.equal(rejected.status, 0, rejected.stderr);
    assert.equal(JSON.parse(rejected.stdout).decision.state, "rejected");
    const afterReject = JSON.parse(cli(["transfers", "--json"], databasePath).stdout) as { detected: number; candidates: unknown[] };
    assert.deepEqual(afterReject, { detected: 0, candidates: [] });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
