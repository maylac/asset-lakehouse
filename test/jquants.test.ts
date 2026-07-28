import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { syncJQuants, type JQuantsTransport } from "../src/market/jquants.js";
import { runMarketSyncCommand } from "../src/market/command.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const provenance = { sourceConnector: "sbi-securities", fetchedAt: "2026-07-13T00:00:00Z", rawRef: "sbi.csv" };

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-jquants-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  const db = openDatabase(databasePath);
  const repository = new Repository(db);
  repository.upsertInstitution("sbi-securities", "SBI", "manual-import");
  repository.upsertAccount("sbi", "sbi-securities", "SBI", "securities", "JPY");
  repository.upsertAccount("sbi-usd", "sbi-securities", "SBI USD", "securities", "USD");
  repository.upsertPosition({ accountId: "sbi", date: "2026-07-10", symbol: "7203.T", name: "Toyota", quantity: 2, acquisitionPrice: 1800, currency: "JPY", ...provenance });
  repository.upsertPosition({ accountId: "sbi", date: "2026-07-10", symbol: "130A.T", name: "Growth", quantity: 1, acquisitionPrice: 900, currency: "JPY", ...provenance });
  repository.upsertPosition({ accountId: "sbi", date: "2026-07-10", symbol: "9432.T", name: "Sold", quantity: 0, acquisitionPrice: 100, currency: "JPY", ...provenance });
  repository.upsertPosition({ accountId: "sbi", date: "2026-07-10", symbol: "4502.T", name: "Not returned", quantity: 1, acquisitionPrice: 100, currency: "JPY", ...provenance });
  repository.upsertPosition({ accountId: "sbi", date: "2026-07-10", symbol: "CASH", name: "Cash", quantity: 1, acquisitionPrice: 1, currency: "JPY", ...provenance });
  repository.upsertPosition({ accountId: "sbi", date: "2026-07-10", symbol: "fund:abc", name: "Fund", quantity: 1, acquisitionPrice: 1, currency: "JPY", ...provenance });
  repository.upsertPosition({ accountId: "sbi-usd", date: "2026-07-10", symbol: "AAPL", name: "Apple", quantity: 1, acquisitionPrice: 100, currency: "USD", ...provenance });
  return { directory, databasePath, rawRoot, db, repository };
}

function transport(requests: Array<Record<string, unknown>>): JQuantsTransport {
  return {
    async fetchDailyQuotes(request) {
      requests.push(request);
      if (request.paginationKey === undefined) {
        return Buffer.from(JSON.stringify({
          data: [
            { Date: request.date, Code: "72030", C: "1977.5" },
            { Date: request.date, Code: "99840", C: "500" },
          ],
          pagination_key: "page-2",
        }));
      }
      assert.equal(request.paginationKey, "page-2");
      return Buffer.from(JSON.stringify({
        data: [
          { Date: request.date, Code: "130A0", C: null },
          { Date: request.date, Code: "94320", C: "1000" },
        ],
      }));
    },
  };
}

test("J-Quants date-only pagination archives full-market raw and stores only current holdings", async () => {
  const state = fixture();
  const requests: Array<Record<string, unknown>> = [];
  try {
    const result = await syncJQuants({
      repository: state.repository,
      rawRoot: state.rawRoot,
      date: "2026-07-10",
      transport: transport(requests),
      scheduled: true,
      now: () => new Date("2026-07-13T01:00:00Z"),
    });
    assert.deepEqual(requests, [
      { date: "2026-07-10" },
      { date: "2026-07-10", paginationKey: "page-2" },
    ]);
    assert.equal(requests.some((request) => "code" in request), false);
    assert.deepEqual({ status: result.status, matched: result.matched, inserted: result.inserted, missingClose: result.missingClose, notReturned: result.notReturned }, {
      status: "completed", matched: 2, inserted: 1, missingClose: 1, notReturned: 1,
    });
    assert.deepEqual(result.unsupported, { us: 1, fund: 1, other: 1 });
    assert.equal(result.artifacts.length, 3);
    assert.deepEqual(state.db.prepare(`
      SELECT instrument_id instrumentId, symbol, price, price_scale priceScale, source_connector source,
        fetched_at fetchedAt, raw_ref rawRef FROM prices ORDER BY instrument_id
    `).all(), [{
      instrumentId: "jp-sicc:72030", symbol: "7203.T", price: 19775, priceScale: 1,
      source: "jquants-v2", fetchedAt: "2026-07-13T01:00:00.000Z",
      rawRef: result.artifacts.find((value) => !value.includes("manifest-") && value.endsWith(".json")),
    }]);
    assert.equal((state.db.prepare("SELECT COUNT(*) count FROM prices WHERE instrument_id IN ('jp-sicc:99840','jp-sicc:94320')").get() as { count: number }).count, 0);

    const skipped = await syncJQuants({
      repository: state.repository, rawRoot: state.rawRoot, date: "2026-07-10",
      transport: transport([]), scheduled: true, now: () => new Date("2026-07-13T02:00:00Z"),
    });
    assert.deepEqual({ status: skipped.status, reason: skipped.skipReason }, { status: "skipped", reason: "already-attempted-today" });
    const manual = await syncJQuants({
      repository: state.repository, rawRoot: state.rawRoot, date: "2026-07-10",
      transport: transport([]), now: () => new Date("2026-07-13T03:00:00Z"),
    });
    assert.equal(manual.status, "completed");
    assert.equal((state.db.prepare("SELECT COUNT(*) count FROM prices").get() as { count: number }).count, 1);
  } finally {
    state.db.close();
    fs.rmSync(state.directory, { recursive: true, force: true });
  }
});

test("J-Quants fetch-only and parse-only are separated and tampering cannot write prices", async () => {
  const state = fixture();
  try {
    const fetched = await syncJQuants({
      repository: state.repository, rawRoot: state.rawRoot, date: "2026-07-10",
      fetchOnly: true, transport: transport([]), now: () => new Date("2026-07-13T01:00:00Z"),
    });
    assert.equal((state.db.prepare("SELECT COUNT(*) count FROM prices").get() as { count: number }).count, 0);
    const before = state.db.prepare("SELECT last_attempted_at attempted,last_synced_at synced FROM price_sources WHERE id='jquants-v2'").get();
    const parsed = await syncJQuants({ repository: state.repository, rawRoot: state.rawRoot, date: "2026-07-10", parseOnly: true });
    assert.equal(parsed.inserted, 1);
    assert.deepEqual(state.db.prepare("SELECT last_attempted_at attempted,last_synced_at synced FROM price_sources WHERE id='jquants-v2'").get(), before);

    state.db.prepare("DELETE FROM prices WHERE source_connector='jquants-v2'").run();
    const pageRef = parsed.artifacts.find((value) => !value.includes("manifest-"))!;
    fs.appendFileSync(path.join(state.rawRoot, pageRef), "tampered");
    await assert.rejects(
      syncJQuants({ repository: state.repository, rawRoot: state.rawRoot, date: "2026-07-10", parseOnly: true }),
      /invalid jquants page hash/,
    );
    assert.equal((state.db.prepare("SELECT COUNT(*) count FROM prices WHERE source_connector='jquants-v2'").get() as { count: number }).count, 0);
    assert.equal(fetched.mode, "fetch-only");
  } finally {
    state.db.close();
    fs.rmSync(state.directory, { recursive: true, force: true });
  }
});

test("market CLI parse-only regenerates nine-table exports while full mode fails safely without transport", async () => {
  const state = fixture();
  const exportRoot = path.join(state.directory, "exports");
  try {
    await syncJQuants({
      repository: state.repository, rawRoot: state.rawRoot, date: "2026-07-10",
      fetchOnly: true, transport: transport([]), now: () => new Date("2026-07-13T01:00:00Z"),
    });
    state.db.close();
    const environment = { ...process.env, ALH_DB: state.databasePath, ALH_RAW_DIR: state.rawRoot, ALH_EXPORT_DIR: exportRoot };
    const parsed = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "market", "sync", "--source", "jquants", "--date", "2026-07-10", "--parse-only", "--json"], {
      cwd: path.resolve(import.meta.dirname, ".."), env: environment, encoding: "utf8",
    });
    assert.equal(parsed.status, 0, parsed.stderr);
    const payload = JSON.parse(parsed.stdout);
    assert.equal(payload.inserted, 1);
    assert.equal(payload.exports.length, 18);
    assert.equal(fs.readdirSync(exportRoot).length, 18);

    fs.rmSync(exportRoot, { recursive: true });
    const failed = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "market", "sync", "--source", "jquants", "--date", "2026-07-11", "--json"], {
      cwd: path.resolve(import.meta.dirname, ".."), env: environment, encoding: "utf8",
    });
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stderr, "");
    assert.deepEqual(JSON.parse(failed.stdout), { command: "market sync", status: "failed", error: "market sync failed" });
    assert.equal(fs.existsSync(exportRoot), false);
  } finally {
    if (state.db.open) state.db.close();
    fs.rmSync(state.directory, { recursive: true, force: true });
  }
});

test("parse-only selects the newest valid same-day manifest with a deterministic hash tie-break", async () => {
  const state = fixture();
  try {
    const single = (close: string): JQuantsTransport => ({
      async fetchDailyQuotes(request) {
        return Buffer.from(JSON.stringify({ data: [{ Date: request.date, Code: "72030", C: close }] }));
      },
    });
    await syncJQuants({ repository: state.repository, rawRoot: state.rawRoot, date: "2026-07-10", fetchOnly: true, transport: single("100"), now: () => new Date("2026-07-13T01:00:00Z") });
    await syncJQuants({ repository: state.repository, rawRoot: state.rawRoot, date: "2026-07-10", fetchOnly: true, transport: single("200"), now: () => new Date("2026-07-13T02:00:00Z") });
    const parsed = await syncJQuants({ repository: state.repository, rawRoot: state.rawRoot, date: "2026-07-10", parseOnly: true });
    assert.equal(parsed.inserted, 1);
    assert.deepEqual(state.db.prepare("SELECT price,price_scale priceScale FROM prices WHERE instrument_id='jp-sicc:72030'").get(), { price: 200, priceScale: 0 });
  } finally {
    state.db.close();
    fs.rmSync(state.directory, { recursive: true, force: true });
  }
});

test("raw publication rejects a partial final file and pagination is bounded before Store writes", async () => {
  const state = fixture();
  try {
    const first = Buffer.from(JSON.stringify({ data: [{ Date: "2026-07-10", Code: "72030", C: "100" }] }));
    const digest = crypto.createHash("sha256").update(first).digest("hex");
    const runDir = path.join(state.rawRoot, "jquants-v2", "2026-07-10");
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, `${digest}.json`), "partial");
    await assert.rejects(syncJQuants({
      repository: state.repository,
      rawRoot: state.rawRoot,
      date: "2026-07-10",
      transport: { async fetchDailyQuotes() { return first; } },
    }), /content-addressed raw collision/);
    assert.equal(fs.readdirSync(runDir).some((file) => file.endsWith(".tmp")), false);
    assert.equal((state.db.prepare("SELECT COUNT(*) count FROM prices").get() as { count: number }).count, 0);

    fs.rmSync(runDir, { recursive: true });
    let page = 0;
    await assert.rejects(syncJQuants({
      repository: state.repository,
      rawRoot: state.rawRoot,
      date: "2026-07-10",
      transport: {
        async fetchDailyQuotes(request) {
          page += 1;
          return Buffer.from(JSON.stringify({ data: [], pagination_key: `${request.paginationKey ?? "start"}-${page}` }));
        },
      },
    }), /jquants pagination limit exceeded/);
    assert.equal(page, 100);
    assert.equal((state.db.prepare("SELECT COUNT(*) count FROM prices").get() as { count: number }).count, 0);
    assert.equal(fs.readdirSync(runDir).some((file) => file.startsWith("manifest-")), false);
  } finally {
    state.db.close();
    fs.rmSync(state.directory, { recursive: true, force: true });
  }
});

test("market command redacts injected transport failures and retains Store success on fixed export failure", async () => {
  const state = fixture();
  try {
    const secret = "api_key=secret password=hunter2";
    const transportFailure = await runMarketSyncCommand(
      { source: "jquants", date: "2026-07-10" },
      {
        repository: state.repository,
        rawRoot: state.rawRoot,
        exportDir: path.join(state.directory, "exports"),
        transport: { async fetchDailyQuotes() { throw new Error(secret); } },
      },
    );
    assert.deepEqual(transportFailure, {
      exitCode: 1,
      payload: { command: "market sync", status: "failed", error: "market sync failed" },
    });
    assert.equal(JSON.stringify(transportFailure).includes(secret), false);

    const exportFile = path.join(state.directory, "exports-file");
    fs.writeFileSync(exportFile, "not a directory");
    const exportFailure = await runMarketSyncCommand(
      { source: "jquants", date: "2026-07-10" },
      { repository: state.repository, rawRoot: state.rawRoot, exportDir: exportFile, transport: transport([]) },
    );
    assert.equal(exportFailure.exitCode, 1);
    assert.deepEqual({ status: exportFailure.payload.status, error: exportFailure.payload.error, inserted: exportFailure.payload.inserted }, {
      status: "failed", error: "export generation failed", inserted: 1,
    });
    assert.equal((state.db.prepare("SELECT COUNT(*) count FROM prices WHERE source_connector='jquants-v2'").get() as { count: number }).count, 1);
  } finally {
    state.db.close();
    fs.rmSync(state.directory, { recursive: true, force: true });
  }
});
