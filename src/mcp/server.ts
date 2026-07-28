import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_ROWS, McpStore } from "./store.js";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const metadataOutput = z.object({
  storeHealth: z.object({
    status: z.enum(["healthy", "warning"]),
    syncWarnings: z.array(z.object({
      code: z.enum(["institution_sync_incomplete", "institution_sync_timestamp_invalid"]),
      institutionId: z.string(),
      state: z.enum(["never_succeeded", "latest_attempt_failed", "invalid_timestamp"]),
    })),
  }),
});

const networthOutput = z.object({
  date: z.string().nullable(),
  totals: z.array(z.object({ currency: z.string(), amount: z.number() })),
  byClass: z.array(z.object({ accountType: z.string(), currency: z.string(), amount: z.number() })),
  metadata: metadataOutput,
});
const balancesOutput = z.object({ balances: z.array(z.object({
  accountId: z.string(), institutionId: z.string(), name: z.string(), accountType: z.string(),
  currency: z.string(), date: z.string().nullable(), amount: z.number().nullable(),
})), metadata: metadataOutput });
const transactionsOutput = z.object({
  transactions: z.array(z.object({
    id: z.string(), accountId: z.string(), date: z.string(), content: z.string(), amount: z.number(),
    currency: z.string(), categoryLarge: z.string(), categoryMedium: z.string(), transferState: z.string(),
    transferPairId: z.string().nullable(), memo: z.string().nullable(),
  })),
  limit: z.number().int(), truncated: z.boolean(),
  metadata: metadataOutput,
});
const positionsOutput = z.object({ positions: z.array(z.object({
  accountId: z.string(), accountName: z.string(), date: z.string(), instrumentId: z.string(), symbol: z.string(), name: z.string(),
  quantity: z.number(), acquisitionPrice: z.number(), acquisitionCurrency: z.string(), priceDate: z.string().nullable(),
  currentPrice: z.number().nullable(), currentPriceMantissa: z.number().int().nullable(), currentPriceScale: z.number().int().nullable(),
  priceCurrency: z.string().nullable(), priceSource: z.string().nullable(), priceFetchedAt: z.string().nullable(),
  status: z.enum(["valued", "missing_price", "currency_mismatch"]), acquisitionAmount: z.number(),
  currentAmount: z.number().nullable(), unrealizedGain: z.number().nullable(),
})), metadata: metadataOutput });
const monthlySummaryOutput = z.object({ summaries: z.array(z.object({
  yearMonth: z.string(), currency: z.string(), totalIncome: z.number(), totalExpense: z.number(),
  savingsRate: z.number().nullable(), createdAt: z.string().nullable(),
})), metadata: metadataOutput });
const queryOutput = z.object({
  rows: z.array(z.record(z.string(), z.unknown())), limit: z.number().int(), truncated: z.boolean(),
  metadata: metadataOutput,
});
const transferCandidatesOutput = z.object({ candidates: z.array(z.object({
  id: z.string(), accountId: z.string(), date: z.string(), amount: z.number(), content: z.string(),
  pairId: z.string(), pairAccountId: z.string(), pairDate: z.string(), pairAmount: z.number(),
  pairContent: z.string(), currency: z.string(),
})), metadata: metadataOutput });

export function createMcpServer(options: { databasePath?: string } = {}) {
  const store = McpStore.open(options.databasePath);
  const server = new McpServer({ name: "asset-lakehouse", version: "0.1.0" });

  server.registerTool("get_networth", {
    description: "Get latest known net worth grouped by currency and account class.",
    inputSchema: z.object({ date: dateSchema.optional() }).strict(),
    outputSchema: networthOutput,
    annotations: readOnlyAnnotations,
  }, ({ date }) => result(store.getNetworth(date), store));

  server.registerTool("get_balances", {
    description: "Get latest balance for each account, including accounts with no balance yet.",
    inputSchema: z.object({ account_pattern: z.string().max(200).optional() }).strict(),
    outputSchema: balancesOutput,
    annotations: readOnlyAnnotations,
  }, ({ account_pattern }) => result(store.getBalances(account_pattern), store));

  server.registerTool("get_transactions", {
    description: `Get transactions with an enforced maximum of ${MAX_ROWS} rows.`,
    inputSchema: z.object({
      account: z.string().optional(), since: dateSchema.optional(), category: z.string().optional(),
      limit: z.number().int().min(1).max(MAX_ROWS).optional(),
    }).strict(),
    outputSchema: transactionsOutput,
    annotations: readOnlyAnnotations,
  }, (filters) => result(store.getTransactions(filters), store));

  server.registerTool("get_positions", {
    description: "Get latest positions and the latest available market price at or before the requested date.",
    inputSchema: z.object({ date: dateSchema.optional() }).strict(),
    outputSchema: positionsOutput,
    annotations: readOnlyAnnotations,
  }, ({ date }) => result(store.getPositions(date), store));

  server.registerTool("get_monthly_summary", {
    description: "Get stored monthly summaries by currency without FX conversion or cross-currency totals.",
    inputSchema: z.object({
      year_month: z.string().regex(/^\d{4}-\d{2}$/), currency: z.string().min(1).max(32).optional(),
    }).strict(),
    outputSchema: monthlySummaryOutput,
    annotations: readOnlyAnnotations,
  }, ({ year_month, currency }) => result(store.getMonthlySummary(year_month, currency), store));

  server.registerTool("query", {
    description: `Run one read-only SELECT or WITH query with an enforced maximum of ${MAX_ROWS} rows.`,
    inputSchema: z.object({ sql: z.string().min(1).max(20_000) }).strict(),
    outputSchema: queryOutput,
    annotations: readOnlyAnnotations,
  }, ({ sql }) => result(store.query(sql), store));

  server.registerTool("list_transfer_candidates", {
    description: "List transfer candidates. Confirmation and rejection are intentionally CLI-only.",
    inputSchema: z.object({}).strict(),
    outputSchema: transferCandidatesOutput,
    annotations: readOnlyAnnotations,
  }, () => result(store.listTransferCandidates(), store));

  let closed = false;
  return {
    server,
    async close() {
      if (closed) return;
      closed = true;
      try {
        if (server.isConnected()) await server.close();
      } finally {
        store.close();
      }
    },
  };
}

function result(data: Record<string, unknown>, store: McpStore) {
  const response = { ...data, metadata: store.healthMetadata() };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(response) }],
    structuredContent: response,
  };
}
