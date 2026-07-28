import fs from "node:fs/promises";
import path from "node:path";
import type { Connector, NormalizedRecord } from "../types.js";

type FixturePosition = {
  symbol: string;
  name: string;
  quantity: number;
  acquisitionPrice: number;
  currentPrice?: number;
};

type FixtureAccount = {
  id: string;
  currency: string;
  balance: number;
  positions: FixturePosition[];
};

type FixtureSnapshot = {
  asOf: string;
  accounts: FixtureAccount[];
};

const fixturePath = path.join(import.meta.dirname, "fixtures", "snapshot.json");

export function parseFixtureSecuritiesJson(source: string): NormalizedRecord[] {
  const snapshot = JSON.parse(source) as FixtureSnapshot;
  if (typeof snapshot.asOf !== "string" || !Array.isArray(snapshot.accounts)) {
    throw new Error("invalid fixture securities snapshot");
  }

  const records: NormalizedRecord[] = [];
  for (const account of snapshot.accounts) {
    if (typeof account.id !== "string" || typeof account.currency !== "string" ||
        typeof account.balance !== "number" || !Array.isArray(account.positions)) {
      throw new Error("invalid fixture securities account");
    }
    records.push({
      kind: "balance",
      accountId: account.id,
      date: snapshot.asOf,
      amount: account.balance,
      currency: account.currency,
    });
    for (const position of account.positions) {
      if (typeof position.symbol !== "string" || typeof position.name !== "string" ||
          typeof position.quantity !== "number" || typeof position.acquisitionPrice !== "number") {
        throw new Error("invalid fixture securities position");
      }
      records.push({
        kind: "position",
        accountId: account.id,
        date: snapshot.asOf,
        symbol: position.symbol,
        name: position.name,
        quantity: position.quantity,
        acquisitionPrice: position.acquisitionPrice,
        currency: account.currency,
        currentPrice: position.currentPrice,
      });
      if (typeof position.currentPrice === "number") {
        records.push({
          kind: "price",
          symbol: position.symbol,
          date: snapshot.asOf,
          price: position.currentPrice,
          currency: account.currency,
        });
      }
    }
  }
  return records;
}

export const fixtureSecuritiesConnector: Connector = {
  id: "fixture-securities",
  type: "manual-import",
  async fetch(ctx) {
    await fs.mkdir(ctx.rawDir, { recursive: true });
    const target = path.join(ctx.rawDir, "snapshot.json");
    await fs.copyFile(fixturePath, target);
    return [{ path: "snapshot.json", kind: "json", fetchedAt: new Date().toISOString() }];
  },
  async parse(artifacts) {
    const records: NormalizedRecord[] = [];
    for (const artifact of artifacts) {
      if (artifact.kind !== "json") throw new Error(`unsupported fixture artifact: ${artifact.kind}`);
      records.push(...parseFixtureSecuritiesJson(await fs.readFile(artifact.path, "utf8")));
    }
    return records;
  },
};
