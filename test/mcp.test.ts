import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/mcp/server.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";
import { instrumentIdentity } from "../src/store/instruments.js";

const root = path.resolve(import.meta.dirname, "..");
const provenance = {
  sourceConnector: "fixture",
  fetchedAt: "2026-07-13T00:00:00Z",
  rawRef: "fixture.json",
};
const healthyMetadata = {
  storeHealth: { status: "healthy", syncWarnings: [] },
};

function createFixture(): { directory: string; databasePath: string; transactionCount: number } {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mcp-"));
  const databasePath = path.join(directory, "store.db");
  const db = openDatabase(databasePath);
  const repository = new Repository(db);
  repository.upsertInstitution("fixture", "Fixture", "manual-import");
  repository.upsertAccount("fixture:bank", "fixture", "Bank Account", "bank", "JPY");
  repository.upsertAccount("fixture:broker", "fixture", "Brokerage", "securities", "JPY");
  repository.upsertAccount("fixture:usd", "fixture", "USD Account", "bank", "USD");
  repository.upsertAccount("fixture:empty", "fixture", "Empty Account", "other", "USD");
  repository.upsertBalance({ accountId: "fixture:bank", date: "2026-01-31", amount: 1_000, ...provenance });
  repository.upsertBalance({ accountId: "fixture:bank", date: "2026-02-28", amount: 1_200, ...provenance });
  repository.upsertBalance({ accountId: "fixture:broker", date: "2026-02-26", amount: 5_000, ...provenance });
  repository.upsertBalance({ accountId: "fixture:usd", date: "2026-02-27", amount: 100, ...provenance });
  repository.upsertPosition({
    accountId: "fixture:broker", date: "2026-02-26", symbol: "FUND", name: "Fixture Fund",
    quantity: 10, acquisitionPrice: 100, currency: "JPY", ...provenance,
  });
  repository.upsertPosition({
    accountId: "fixture:broker", date: "2026-02-26", symbol: "NO_PRICE", name: "Unpriced Asset",
    quantity: 2, acquisitionPrice: 500, currency: "JPY", ...provenance,
  });
  repository.upsertPosition({
    accountId: "fixture:broker", date: "2026-02-26", symbol: "MISMATCH", name: "Mismatched Asset",
    quantity: 3, acquisitionPrice: 200, currency: "JPY", ...provenance,
  });
  repository.upsertPosition({
    accountId: "fixture:broker", date: "2026-02-26", symbol: "7203.T", name: "Domestic Equity",
    quantity: 2, acquisitionPrice: 1800, currency: "JPY", ...provenance,
  });
  repository.upsertPosition({
    accountId: "fixture:usd", date: "2026-02-26", symbol: "AAPL", name: "US Equity",
    quantity: 3, acquisitionPrice: 1000, currency: "USD", ...provenance,
  });
  repository.upsertPosition({
    accountId: "fixture:broker", date: "2026-02-26", symbol: "AAPL", name: "Same Display Different Instrument",
    quantity: 1, acquisitionPrice: 100, currency: "JPY", ...provenance,
  });
  repository.upsertPosition({
    accountId: "fixture:broker", date: "2026-02-25", symbol: "SOLD", name: "Sold Position",
    quantity: 4, acquisitionPrice: 75, currency: "JPY", ...provenance,
  });
  repository.upsertPosition({
    accountId: "fixture:broker", date: "2026-02-26", symbol: "SOLD", name: "Sold Position",
    quantity: 0, acquisitionPrice: 75, currency: "JPY", ...provenance,
  });
  repository.upsertPrice({ symbol: "FUND", date: "2026-02-27", price: 120, currency: "JPY" });
  repository.upsertPrice({ symbol: "7203.T", date: "2026-02-26", price: 1900, currency: "JPY", ...provenance, sourceConnector: "sbi-securities" });
  repository.upsertPrice({ symbol: "7203.T", date: "2026-02-26", price: 19775, priceScale: 1, currency: "JPY", ...provenance, sourceConnector: "jquants-v2" });
  repository.upsertPrice({ symbol: "7203.T", date: "2026-02-27", price: 2000, currency: "JPY", ...provenance, sourceConnector: "sbi-securities" });
  repository.upsertPrice({ symbol: "AAPL", date: "2026-02-27", price: 1234, priceScale: 2, currency: "USD", ...provenance, sourceConnector: "sbi-securities" });
  const mismatchInstrument = (db.prepare("SELECT instrument_id instrumentId FROM positions WHERE symbol='MISMATCH'").get() as { instrumentId: string }).instrumentId;
  db.prepare(`INSERT INTO prices
    (instrument_id,symbol,date,price,price_scale,currency,source_connector,fetched_at,raw_ref)
    VALUES (?,?,?,250,0,'USD','sbi-securities',?,?)`).run(mismatchInstrument, "MISMATCH", "2026-02-27", provenance.fetchedAt, provenance.rawRef);

  const transferOut = repository.upsertTransaction({
    accountId: "fixture:bank", date: "2026-02-20", content: "Transfer out", amount: -300,
    currency: "JPY", categoryLarge: "Transfer", categoryMedium: "Internal", ...provenance,
  });
  const transferIn = repository.upsertTransaction({
    accountId: "fixture:broker", date: "2026-02-21", content: "Transfer in", amount: 300,
    currency: "JPY", categoryLarge: "Transfer", categoryMedium: "Internal", ...provenance,
  });
  repository.markTransferCandidate(transferOut, transferIn);
  for (let index = 0; index < 203; index += 1) {
    repository.upsertTransaction({
      accountId: "fixture:bank",
      date: `2026-01-${String((index % 28) + 1).padStart(2, "0")}`,
      content: `Fixture transaction ${index}`,
      amount: -(index + 1),
      currency: "JPY",
      categoryLarge: "Living",
      categoryMedium: "Fixture",
      ...provenance,
    });
  }
  db.prepare(`
    INSERT INTO monthly_summaries (year_month, currency, total_income, total_expense, savings_rate, created_at)
    VALUES ('2026-02', 'JPY', 10000, -4000, 0.6, '2026-03-01T00:00:00Z'),
           ('2026-02', 'USD', 100, -40, 0.6, '2026-03-01T00:00:00Z')
  `).run();
  db.prepare("UPDATE institutions SET last_attempted_at = ?, last_synced_at = ? WHERE id = 'fixture'")
    .run("2026-03-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z");
  const transactionCount = (db.prepare("SELECT COUNT(*) count FROM transactions").get() as { count: number }).count;
  db.close();
  return { directory, databasePath, transactionCount };
}

async function withClient<T>(databasePath: string, run: (client: Client) => Promise<T>): Promise<T> {
  const instance = createMcpServer({ databasePath });
  const client = new Client({ name: "asset-lakehouse-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await instance.server.connect(serverTransport);
    await client.connect(clientTransport);
    return await run(client);
  } finally {
    await client.close();
    await instance.close();
  }
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const response = await client.callTool({ name, arguments: args });
  assert.notEqual(response.isError, true, JSON.stringify(response.content));
  assert.ok(response.structuredContent, `${name} did not return structured content`);
  const structured = response.structuredContent as Record<string, unknown>;
  const content = response.content as Array<{ type: string; text?: string }>;
  const text = content.find((item) => item.type === "text");
  assert.ok(text?.text, `${name} did not return text content`);
  assert.deepEqual(JSON.parse(text.text), structured);
  return structured;
}

function fileHash(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

async function waitForProcessExit(pid: number): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`MCP subprocess ${pid} did not exit cleanly`);
}

test("MCP protocol lists only the seven read-only tools and calls every tool", async () => {
  const fixture = createFixture();
  try {
    await withClient(fixture.databasePath, async (client) => {
      const listed = await client.listTools();
      const expectedNames = [
        "get_balances", "get_monthly_summary", "get_networth", "get_positions",
        "get_transactions", "list_transfer_candidates", "query",
      ];
      assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), expectedNames);
      for (const tool of listed.tools) {
        assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
        assert.equal(tool.annotations?.destructiveHint, false, tool.name);
        assert.ok(tool.inputSchema, `${tool.name} has no input schema`);
        assert.ok(tool.outputSchema, `${tool.name} has no output schema`);
      }
      assert.equal(listed.tools.some((tool) => tool.name === "trigger_sync"), false);

      const networth = await call(client, "get_networth", { date: "2026-02-28" });
      assert.deepEqual(networth.metadata, healthyMetadata);
      assert.deepEqual(networth.totals, [
        { currency: "JPY", amount: 6_200 },
        { currency: "USD", amount: 100 },
      ]);
      assert.deepEqual(networth.byClass, [
        { accountType: "bank", currency: "JPY", amount: 1_200 },
        { accountType: "bank", currency: "USD", amount: 100 },
        { accountType: "securities", currency: "JPY", amount: 5_000 },
      ]);

      const balances = await call(client, "get_balances");
      assert.deepEqual(balances.metadata, healthyMetadata);
      assert.equal((balances.balances as unknown[]).length, 4);
      const emptyBalance = (balances.balances as Array<Record<string, unknown>>).find((row) => row.accountId === "fixture:empty");
      assert.deepEqual(emptyBalance, {
        accountId: "fixture:empty", institutionId: "fixture", name: "Empty Account",
        accountType: "other", currency: "USD", date: null, amount: null,
      });
      const filteredBalances = await call(client, "get_balances", { account_pattern: "Broker" });
      assert.equal((filteredBalances.balances as unknown[]).length, 1);

      const transactions = await call(client, "get_transactions", { category: "Living", limit: 2 });
      assert.deepEqual(transactions.metadata, healthyMetadata);
      assert.equal((transactions.transactions as unknown[]).length, 2);
      assert.equal((transactions.transactions as Array<Record<string, unknown>>).every((row) => row.currency === "JPY"), true);
      assert.equal(transactions.limit, 2);
      assert.equal(transactions.truncated, true);

      const positions = await call(client, "get_positions", { date: "2026-02-28" });
      assert.deepEqual(positions.metadata, healthyMetadata);
      const positionRows = positions.positions as Array<Record<string, unknown>>;
      assert.equal(positionRows.length, 6);
      assert.equal(positionRows.some((row) => row.symbol === "SOLD"), false);
      assert.deepEqual(positionRows.find((row) => row.symbol === "FUND"), {
        accountId: "fixture:broker", accountName: "Brokerage", date: "2026-02-26", instrumentId: instrumentIdentity("FUND", "JPY").id,
        symbol: "FUND", name: "Fixture Fund", quantity: 10, acquisitionPrice: 100,
        acquisitionCurrency: "JPY", priceDate: "2026-02-27", currentPrice: 120,
        currentPriceMantissa: 120, currentPriceScale: 0, priceCurrency: "JPY",
        priceSource: "legacy-unattributed", priceFetchedAt: null, status: "valued",
        acquisitionAmount: 1_000, currentAmount: 1_200, unrealizedGain: 200,
      });
      assert.deepEqual(positionRows.find((row) => row.symbol === "NO_PRICE"), {
        accountId: "fixture:broker", accountName: "Brokerage", date: "2026-02-26", instrumentId: instrumentIdentity("NO_PRICE", "JPY").id,
        symbol: "NO_PRICE", name: "Unpriced Asset", quantity: 2, acquisitionPrice: 500,
        acquisitionCurrency: "JPY", priceDate: null, currentPrice: null,
        currentPriceMantissa: null, currentPriceScale: null, priceCurrency: null,
        priceSource: null, priceFetchedAt: null, status: "missing_price",
        acquisitionAmount: 1_000, currentAmount: null, unrealizedGain: null,
      });
      assert.deepEqual(positionRows.find((row) => row.symbol === "MISMATCH"), {
        accountId: "fixture:broker", accountName: "Brokerage", date: "2026-02-26", instrumentId: instrumentIdentity("MISMATCH", "JPY").id,
        symbol: "MISMATCH", name: "Mismatched Asset", quantity: 3, acquisitionPrice: 200,
        acquisitionCurrency: "JPY", priceDate: "2026-02-27", currentPrice: 25000,
        currentPriceMantissa: 250, currentPriceScale: 0, priceCurrency: "USD",
        priceSource: "sbi-securities", priceFetchedAt: provenance.fetchedAt, status: "currency_mismatch",
        acquisitionAmount: 600, currentAmount: null, unrealizedGain: null,
      });

      const domestic = positionRows.find((row) => row.symbol === "7203.T")!;
      assert.deepEqual({ currentPrice: domestic.currentPrice, source: domestic.priceSource, date: domestic.priceDate, currentAmount: domestic.currentAmount, gain: domestic.unrealizedGain }, {
        currentPrice: 2000, source: "sbi-securities", date: "2026-02-27", currentAmount: 4000, gain: 400,
      });
      const usd = positionRows.find((row) => row.accountId === "fixture:usd" && row.symbol === "AAPL")!;
      assert.deepEqual({ currentPrice: usd.currentPrice, mantissa: usd.currentPriceMantissa, scale: usd.currentPriceScale, currentAmount: usd.currentAmount, gain: usd.unrealizedGain }, {
        currentPrice: 1234, mantissa: 1234, scale: 2, currentAmount: 3702, gain: 702,
      });
      const sameDisplayJpy = positionRows.find((row) => row.accountId === "fixture:broker" && row.symbol === "AAPL")!;
      assert.equal(sameDisplayJpy.status, "missing_price");

      const sameDay = await call(client, "get_positions", { date: "2026-02-26" });
      const sameDayDomestic = (sameDay.positions as Array<Record<string, unknown>>).find((row) => row.symbol === "7203.T")!;
      assert.deepEqual({ currentPrice: sameDayDomestic.currentPrice, source: sameDayDomestic.priceSource, date: sameDayDomestic.priceDate, currentAmount: sameDayDomestic.currentAmount, gain: sameDayDomestic.unrealizedGain }, {
        currentPrice: 1977.5, source: "jquants-v2", date: "2026-02-26", currentAmount: 3955, gain: 355,
      });
      const historical = await call(client, "get_positions", { date: "2026-02-25" });
      assert.deepEqual((historical.positions as Array<Record<string, unknown>>).find((row) => row.symbol === "SOLD"), {
        accountId: "fixture:broker", accountName: "Brokerage", date: "2026-02-25",
        instrumentId: instrumentIdentity("SOLD", "JPY").id, symbol: "SOLD", name: "Sold Position",
        quantity: 4, acquisitionPrice: 75, acquisitionCurrency: "JPY", priceDate: null,
        currentPrice: null, currentPriceMantissa: null, currentPriceScale: null, priceCurrency: null,
        priceSource: null, priceFetchedAt: null, status: "missing_price",
        acquisitionAmount: 300, currentAmount: null, unrealizedGain: null,
      });

      const monthly = await call(client, "get_monthly_summary", { year_month: "2026-02" });
      assert.deepEqual(monthly.metadata, healthyMetadata);
      assert.deepEqual(monthly.summaries, [
        { yearMonth: "2026-02", currency: "JPY", totalIncome: 10_000, totalExpense: -4_000, savingsRate: 0.6, createdAt: "2026-03-01T00:00:00Z" },
        { yearMonth: "2026-02", currency: "USD", totalIncome: 100, totalExpense: -40, savingsRate: 0.6, createdAt: "2026-03-01T00:00:00Z" },
      ]);
      const usdMonthly = await call(client, "get_monthly_summary", { year_month: "2026-02", currency: "USD" });
      assert.deepEqual(usdMonthly.summaries, [
        { yearMonth: "2026-02", currency: "USD", totalIncome: 100, totalExpense: -40, savingsRate: 0.6, createdAt: "2026-03-01T00:00:00Z" },
      ]);

      const candidates = await call(client, "list_transfer_candidates");
      assert.deepEqual(candidates.metadata, healthyMetadata);
      assert.equal((candidates.candidates as unknown[]).length, 1);

      const query = await call(client, "query", { sql: "WITH ordered AS (SELECT id FROM transactions ORDER BY id) SELECT id FROM ordered" });
      assert.deepEqual(query.metadata, healthyMetadata);
      assert.equal((query.rows as unknown[]).length, 200);
      assert.equal(query.limit, 200);
      assert.equal(query.truncated, true);
    });
  } finally {
    fs.rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test("all seven MCP tools return deterministic safe warnings without blocking reads", async () => {
  const fixture = createFixture();
  const db = openDatabase(fixture.databasePath);
  db.prepare("UPDATE institutions SET last_attempted_at = ?, last_synced_at = ? WHERE id = 'fixture'")
    .run("2026-03-02T00:00:00.000Z", "2026-03-01T00:00:00.000Z");
  db.prepare(`
    INSERT INTO institutions (id,name,connector_type,last_attempted_at,last_synced_at)
    VALUES ('a-invalid-attempt','Invalid attempt','manual-import','credential=/tmp/attempt.db','2026-03-01T00:00:00.000Z'),
           ('a-never-succeeded','credential=must-not-leak','manual-import','2026-03-02T00:00:00.000Z',NULL),
           ('b-invalid-success','Invalid success','manual-import','2026-03-02T00:00:00.000Z','raw_ref=/tmp/success.db'),
           ('z-never-attempted','Never attempted','manual-import',NULL,NULL)
  `).run();
  db.close();
  const expected = {
    storeHealth: {
      status: "warning",
      syncWarnings: [
        { code: "institution_sync_timestamp_invalid", institutionId: "a-invalid-attempt", state: "invalid_timestamp" },
        { code: "institution_sync_incomplete", institutionId: "a-never-succeeded", state: "never_succeeded" },
        { code: "institution_sync_timestamp_invalid", institutionId: "b-invalid-success", state: "invalid_timestamp" },
        { code: "institution_sync_incomplete", institutionId: "fixture", state: "latest_attempt_failed" },
      ],
    },
  };
  try {
    await withClient(fixture.databasePath, async (client) => {
      const calls: Array<[string, Record<string, unknown>]> = [
        ["get_networth", {}],
        ["get_balances", {}],
        ["get_transactions", { limit: 1 }],
        ["get_positions", {}],
        ["get_monthly_summary", { year_month: "2026-02" }],
        ["query", { sql: "SELECT 1 value" }],
        ["list_transfer_candidates", {}],
      ];
      for (const [name, args] of calls) {
        const response = await call(client, name, args);
        assert.deepEqual(response.metadata, expected, name);
        const serialized = JSON.stringify(response.metadata);
        assert.doesNotMatch(serialized, /credential=|must-not-leak|raw_ref|\.db|\/tmp\//);
      }
    });
  } finally {
    fs.rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test("real SDK stdio client observes warnings, rejects writes, preserves Store, and shuts down cleanly", async () => {
  const fixture = createFixture();
  const db = openDatabase(fixture.databasePath);
  db.prepare("UPDATE institutions SET last_attempted_at = ?, last_synced_at = ? WHERE id = 'fixture'")
    .run("2026-03-02T00:00:00.000Z", "2026-03-01T00:00:00.000Z");
  db.prepare(`
    INSERT INTO institutions (id,name,connector_type,last_attempted_at,last_synced_at)
    VALUES ('a-invalid-stdio','Invalid stdio','manual-import','credential=stdio-must-not-leak','2026-03-01T00:00:00.000Z')
  `).run();
  db.close();
  const before = fileHash(fixture.databasePath);
  const transport = new StdioClientTransport({
    command: path.join(root, "node_modules", ".bin", "tsx"),
    args: [path.join(root, "src", "mcp", "stdio.ts")],
    cwd: root,
    env: {
      ASSET_LAKEHOUSE_DB_PATH: fixture.databasePath,
      MCP_TEST_CREDENTIAL: "credential=stdio-must-not-leak",
    },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => { stderr += String(chunk); });
  const client = new Client({ name: "asset-lakehouse-stdio-test", version: "1.0.0" });
  let pid: number | null = null;
  try {
    await client.connect(transport);
    pid = transport.pid;
    assert.ok(pid);
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 7);
    assert.equal(listed.tools.some((tool) => tool.name === "trigger_sync"), false);
    const balances = await call(client, "get_balances");
    assert.deepEqual(balances.metadata, {
      storeHealth: {
        status: "warning",
        syncWarnings: [
          { code: "institution_sync_timestamp_invalid", institutionId: "a-invalid-stdio", state: "invalid_timestamp" },
          { code: "institution_sync_incomplete", institutionId: "fixture", state: "latest_attempt_failed" },
        ],
      },
    });
    assert.doesNotMatch(JSON.stringify(balances.metadata), /credential=|stdio-must-not-leak|raw_ref|\.db|\/tmp\//);
    const rejected = await client.callTool({ name: "query", arguments: { sql: "DELETE FROM accounts" } });
    assert.equal(rejected.isError, true);
  } finally {
    await client.close();
    if (pid !== null) await waitForProcessExit(pid);
  }
  assert.equal(stderr, "");
  assert.equal(fileHash(fixture.databasePath), before);
  fs.rmSync(fixture.directory, { recursive: true, force: true });
});

test("MCP query and tool schemas reject writes, multiple statements, and excessive limits", async () => {
  const fixture = createFixture();
  try {
    await withClient(fixture.databasePath, async (client) => {
      const rejectedQueries = [
        "PRAGMA query_only",
        "ATTACH DATABASE ':memory:' AS other",
        "UPDATE accounts SET name = 'changed'",
        "DELETE FROM transactions",
        "SELECT 1; SELECT 2",
        "WITH target AS (SELECT id FROM accounts) DELETE FROM accounts WHERE id IN (SELECT id FROM target)",
      ];
      for (const sql of rejectedQueries) {
        const response = await client.callTool({ name: "query", arguments: { sql } });
        assert.equal(response.isError, true, sql);
      }
      const excessiveLimit = await client.callTool({ name: "get_transactions", arguments: { limit: 201 } });
      assert.equal(excessiveLimit.isError, true);
      const unknownArgument = await client.callTool({ name: "get_networth", arguments: { unexpected: true } });
      assert.equal(unknownArgument.isError, true);
    });

    const db = openDatabase(fixture.databasePath, true);
    try {
      assert.equal((db.prepare("SELECT name FROM accounts WHERE id = 'fixture:bank'").get() as { name: string }).name, "Bank Account");
      assert.equal((db.prepare("SELECT COUNT(*) count FROM transactions").get() as { count: number }).count, fixture.transactionCount);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test("MCP startup requires an existing compatible Store path", async () => {
  const previous = process.env.ASSET_LAKEHOUSE_DB_PATH;
  delete process.env.ASSET_LAKEHOUSE_DB_PATH;
  try {
    assert.throws(() => createMcpServer(), /ASSET_LAKEHOUSE_DB_PATH is required/);
  } finally {
    if (previous === undefined) delete process.env.ASSET_LAKEHOUSE_DB_PATH;
    else process.env.ASSET_LAKEHOUSE_DB_PATH = previous;
  }

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-mcp-invalid-"));
  const emptyDatabase = path.join(directory, "empty.db");
  const corruptDatabase = path.join(directory, "corrupt.db");
  fs.writeFileSync(corruptDatabase, "not a sqlite database credential=must-not-leak");
  openDatabase(emptyDatabase).close();
  try {
    assert.throws(() => createMcpServer({ databasePath: path.join(directory, "missing.db") }));
    const corruptBefore = fs.readFileSync(corruptDatabase);
    assert.throws(() => createMcpServer({ databasePath: corruptDatabase }));
    assert.deepEqual(fs.readFileSync(corruptDatabase), corruptBefore);
    const oldSchema = openDatabase(emptyDatabase);
    oldSchema.exec("DROP TABLE instruments");
    oldSchema.close();
    const beforeReadonlyFailure = fs.readFileSync(emptyDatabase);
    assert.throws(() => createMcpServer({ databasePath: emptyDatabase }), /schema is missing: instruments/);
    assert.deepEqual(fs.readFileSync(emptyDatabase), beforeReadonlyFailure);

    openDatabase(emptyDatabase).close();
    const legacySchema = openDatabase(emptyDatabase);
    legacySchema.exec("ALTER TABLE transactions DROP COLUMN currency");
    legacySchema.close();
    assert.throws(() => createMcpServer({ databasePath: emptyDatabase }), /schema is missing: transactions.currency/);

    openDatabase(emptyDatabase).close();
    const migrated = createMcpServer({ databasePath: emptyDatabase });
    await migrated.close();
    const rawDb = openDatabase(emptyDatabase);
    rawDb.exec("DROP TABLE monthly_summaries");
    rawDb.close();
    assert.throws(() => createMcpServer({ databasePath: emptyDatabase }), /schema is missing: monthly_summaries/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
