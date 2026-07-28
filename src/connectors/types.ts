export interface CredentialProvider {
  get(reference: string): Promise<string>;
}

export type Logger = Pick<Console, "info" | "warn" | "error">;

export interface ConnectorContext {
  credentials: CredentialProvider;
  rawDir: string;
  logger: Logger;
  page?: unknown;
}

export interface RawArtifact {
  path: string;
  kind: "html" | "csv" | "json" | "screenshot";
  fetchedAt: string;
}

export interface Connector {
  id: string;
  type: "direct-api" | "scraper" | "aggregation-api" | "manual-import";
  strictAccountIdentity?: boolean;
  fetch(ctx: ConnectorContext): Promise<RawArtifact[]>;
  parse(artifacts: RawArtifact[]): Promise<NormalizedRecord[]>;
}

export type NormalizedRecord = (
  | { kind: "balance"; accountId: string; date: string; amount: number; currency: string }
  | { kind: "transaction"; accountId: string; date: string; amount: number;
      content: string; currency: string; category?: string }
  | { kind: "position"; accountId: string; date: string; symbol: string; name: string;
      quantity: number; acquisitionPrice: number; currency: string; currentPrice?: number }
  | { kind: "positionSnapshot"; accountId: string; date: string; currency: string;
      sections: string[] }
  | { kind: "price"; symbol: string; date: string; price: number; currency: string;
      priceScale?: number; dividendPerShare?: number }
) & { sourceArtifact?: string; dedupeKey?: string };
