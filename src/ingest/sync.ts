import fs from "node:fs/promises";
import path from "node:path";
import type { Connector, CredentialProvider, Logger, NormalizedRecord, RawArtifact } from "../connectors/types.js";
import { transactionId, type Repository } from "../store/repository.js";
import { instrumentIdentity } from "../store/instruments.js";
import { detectTransferCandidates } from "./transfers.js";

export type SyncOptions = {
  repository: Repository;
  rawRoot: string;
  fetchOnly?: boolean;
  parseOnly?: boolean;
  scheduled?: boolean;
  credentials?: CredentialProvider;
  logger?: Logger;
  now?: () => Date;
};

export type SyncResult = {
  connectorId: string;
  mode: "full" | "fetch-only" | "parse-only";
  artifacts: string[];
  records: number;
  transferCandidates: number;
  status: "completed" | "skipped";
  skipReason?: "already-attempted-today";
};

const unavailableCredentials: CredentialProvider = {
  async get(reference) {
    throw new Error(`credentials unavailable for ${reference}`);
  },
};

export async function syncConnector(connector: Connector, options: SyncOptions): Promise<SyncResult> {
  if (options.fetchOnly && options.parseOnly) throw new Error("--fetch-only and --parse-only are mutually exclusive");

  const mode = options.fetchOnly ? "fetch-only" : options.parseOnly ? "parse-only" : "full";
  const now = options.now ?? (() => new Date());
  const attemptedAt = options.parseOnly ? undefined : now().toISOString();
  if (attemptedAt && !options.repository.claimSyncAttempt(connector.id, connector.id, connector.type, attemptedAt, options.scheduled === true)) {
    return {
      connectorId: connector.id,
      mode,
      artifacts: [],
      records: 0,
      transferCandidates: 0,
      status: "skipped",
      skipReason: "already-attempted-today",
    };
  }

  const runDir = path.join(options.rawRoot, connector.id, (attemptedAt ?? now().toISOString()).slice(0, 10));
  const artifacts = options.parseOnly
    ? await latestArtifacts(options.rawRoot, connector.id)
    : await connector.fetch({
        credentials: options.credentials ?? unavailableCredentials,
        rawDir: runDir,
        logger: options.logger ?? console,
      });
  const resolved = artifacts.map((artifact) => resolveArtifact(artifact, runDir));
  const rawRefs = resolved.map((artifact) => path.relative(options.rawRoot, artifact.path));

  if (options.fetchOnly) {
    return { connectorId: connector.id, mode, artifacts: rawRefs, records: 0, transferCandidates: 0, status: "completed" };
  }
  if (!resolved.length) throw new Error(`no raw artifacts for connector: ${connector.id}`);

  const records = await connector.parse(resolved);
  validateRecords(connector, records, resolved, options.repository);
  const affectedMonths = new Set<string>();
  const completedAt = now();
  const { result: transferCandidates } = options.repository.transactionWithMonthlySummaryRebuild(affectedMonths, () => {
    for (const record of records) {
      if (record.kind !== "transaction") continue;
      affectedMonths.add(record.date.slice(0, 7));
      const existing = options.repository.transactionIdentity(transactionId(record));
      if (existing) affectedMonths.add(existing.date.slice(0, 7));
    }
    persistRecords(connector, records, resolved, rawRefs, options.repository);
    const detected = detectTransferCandidates(options.repository);
    if (mode === "full") options.repository.markSyncSuccess(connector.id, completedAt.toISOString());
    return detected;
  }, completedAt);
  return { connectorId: connector.id, mode, artifacts: rawRefs, records: records.length, transferCandidates, status: "completed" };
}

function resolveArtifact(artifact: RawArtifact, runDir: string): RawArtifact {
  return { ...artifact, path: path.isAbsolute(artifact.path) ? artifact.path : path.join(runDir, artifact.path) };
}

async function latestArtifacts(rawRoot: string, connectorId: string): Promise<RawArtifact[]> {
  const connectorDir = path.join(rawRoot, connectorId);
  let entries;
  try {
    entries = await fs.readdir(connectorDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const latest = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().at(-1);
  if (!latest) return [];

  const latestDir = path.join(connectorDir, latest);
  const files = (await fs.readdir(latestDir, { withFileTypes: true })).filter((entry) => entry.isFile()).sort((left, right) => left.name.localeCompare(right.name));
  return Promise.all(files.map(async (entry) => {
    const artifactPath = path.join(latestDir, entry.name);
    const stat = await fs.stat(artifactPath);
    return { path: artifactPath, kind: artifactKind(entry.name), fetchedAt: stat.mtime.toISOString() };
  }));
}

function artifactKind(file: string): RawArtifact["kind"] {
  if (file.endsWith(".html")) return "html";
  if (file.endsWith(".csv")) return "csv";
  if (file.endsWith(".png") || file.endsWith(".jpg") || file.endsWith(".jpeg")) return "screenshot";
  return "json";
}

function persistRecords(connector: Connector, records: NormalizedRecord[], artifacts: RawArtifact[], rawRefs: string[], repository: Repository): void {
  const snapshots = records.filter((record): record is Extract<NormalizedRecord, { kind: "positionSnapshot" }> => record.kind === "positionSnapshot");
  for (const snapshot of snapshots) {
    const latestBalanceDate = repository.latestBalanceDate(snapshot.accountId);
    if (latestBalanceDate !== undefined && latestBalanceDate > snapshot.date) {
      throw new Error(`stale position snapshot: ${snapshot.accountId}/${snapshot.date} < ${latestBalanceDate}`);
    }
  }
  repository.upsertInstitution(connector.id, connector.id, connector.type);
  const accounts = new Set<string>();

  for (const record of records) {
    const artifactIndex = record.sourceArtifact === undefined ? 0 : artifacts.findIndex((artifact) => path.resolve(artifact.path) === path.resolve(record.sourceArtifact!));
    const provenance = { sourceConnector: connector.id, fetchedAt: artifacts[artifactIndex].fetchedAt, rawRef: rawRefs[artifactIndex] };
    if ("accountId" in record && !accounts.has(record.accountId)) {
      repository.upsertAccount(record.accountId, connector.id, record.accountId, "securities", record.currency);
      accounts.add(record.accountId);
    }
    switch (record.kind) {
      case "balance":
        repository.upsertBalance({ accountId: record.accountId, date: record.date, amount: record.amount, ...provenance });
        break;
      case "transaction":
        repository.upsertTransaction({ accountId: record.accountId, date: record.date, amount: record.amount, content: record.content, currency: record.currency, dedupeKey: record.dedupeKey, categoryLarge: record.category, ...provenance });
        break;
      case "position":
        repository.upsertPosition({ accountId: record.accountId, date: record.date, symbol: record.symbol, name: record.name, quantity: record.quantity, acquisitionPrice: record.acquisitionPrice, currency: record.currency, ...provenance });
        break;
      case "positionSnapshot":
        break;
      case "price":
        repository.upsertPrice({
          ...record,
          priceScale: record.priceScale ?? (record.currency === "USD" ? 2 : 0),
          ...provenance,
        });
        break;
    }
  }
  for (const snapshot of snapshots) {
    const currentInstrumentIds = new Set(records
      .filter((record): record is Extract<NormalizedRecord, { kind: "position" }> =>
        record.kind === "position" && record.accountId === snapshot.accountId && record.date === snapshot.date)
      .map((record) => instrumentIdentity(record.symbol, record.currency).id));
    const artifactIndex = snapshot.sourceArtifact === undefined ? 0 : artifacts.findIndex((artifact) => path.resolve(artifact.path) === path.resolve(snapshot.sourceArtifact!));
    const provenance = { sourceConnector: connector.id, fetchedAt: artifacts[artifactIndex].fetchedAt, rawRef: rawRefs[artifactIndex] };
    for (const previous of repository.latestOpenPositions(snapshot.accountId, snapshot.date)) {
      if (currentInstrumentIds.has(previous.instrumentId)) continue;
      if (previous.currency !== snapshot.currency) throw new Error(`snapshot currency mismatch for ${snapshot.accountId}/${previous.instrumentId}`);
      repository.upsertPositionTombstone({
        accountId: snapshot.accountId,
        date: snapshot.date,
        instrumentId: previous.instrumentId,
        symbol: previous.symbol,
        name: previous.name,
        acquisitionPrice: previous.acquisitionPrice,
        currency: previous.currency,
        ...provenance,
      });
    }
  }
}

function validateRecords(connector: Connector, records: NormalizedRecord[], artifacts: RawArtifact[], repository: Repository): void {
  const currencies = new Map<string, string>();
  const artifactPaths = new Set(artifacts.map((artifact) => path.resolve(artifact.path)));
  for (const record of records) {
    if (record.sourceArtifact === undefined) {
      if (artifacts.length !== 1) throw new Error("ambiguous record provenance: sourceArtifact is required for multiple artifacts");
    } else if (!artifactPaths.has(path.resolve(record.sourceArtifact))) {
      throw new Error(`record sourceArtifact is not a resolved artifact: ${record.sourceArtifact}`);
    }
    if (!("accountId" in record)) continue;
    const existing = currencies.get(record.accountId);
    if (existing !== undefined && existing !== record.currency) {
      throw new Error(`currency mismatch for account ${record.accountId}: ${existing} != ${record.currency}`);
    }
    currencies.set(record.accountId, record.currency);
    if (connector.strictAccountIdentity) {
      const stored = repository.accountIdentity(record.accountId);
      if (stored && (stored.institutionId !== connector.id || stored.currency !== record.currency)) {
        throw new Error(`account identity mismatch for ${record.accountId}: ${stored.institutionId}/${stored.currency} != ${connector.id}/${record.currency}`);
      }
    }
  }
  validatePositionSnapshots(records);
}

function validatePositionSnapshots(records: NormalizedRecord[]): void {
  const snapshots = new Map<string, Extract<NormalizedRecord, { kind: "positionSnapshot" }>>();
  const balances = new Map<string, Array<Extract<NormalizedRecord, { kind: "balance" }>>>();
  const positions = new Map<string, Array<Extract<NormalizedRecord, { kind: "position" }>>>();
  const keyOf = (record: { accountId: string; date: string }) => `${record.accountId}\u0000${record.date}`;

  for (const record of records) {
    if (record.kind === "positionSnapshot") {
      const key = keyOf(record);
      if (!record.sections.length || record.sections.some((section) => !section.trim()) || new Set(record.sections).size !== record.sections.length) {
        throw new Error(`invalid position snapshot sections for ${record.accountId}/${record.date}`);
      }
      if (snapshots.has(key)) throw new Error(`duplicate position snapshot marker: ${record.accountId}/${record.date}`);
      snapshots.set(key, record);
    } else if (record.kind === "balance") {
      const key = keyOf(record);
      balances.set(key, [...(balances.get(key) ?? []), record]);
    } else if (record.kind === "position") {
      const key = keyOf(record);
      positions.set(key, [...(positions.get(key) ?? []), record]);
    }
  }

  if (!snapshots.size) return;
  for (const [key, snapshot] of snapshots) {
    const matchingBalances = balances.get(key) ?? [];
    if (matchingBalances.length !== 1) throw new Error(`position snapshot requires one same-date balance: ${snapshot.accountId}/${snapshot.date}`);
    const snapshotArtifact = snapshot.sourceArtifact === undefined ? undefined : path.resolve(snapshot.sourceArtifact);
    const related = [...matchingBalances, ...(positions.get(key) ?? [])];
    if (related.some((record) => record.currency !== snapshot.currency ||
      (record.sourceArtifact === undefined ? undefined : path.resolve(record.sourceArtifact)) !== snapshotArtifact)) {
      throw new Error(`position snapshot record mismatch: ${snapshot.accountId}/${snapshot.date}`);
    }
  }
  for (const key of [...balances.keys(), ...positions.keys()]) {
    if (!snapshots.has(key)) throw new Error(`financial record lacks position snapshot marker: ${key.replace("\u0000", "/")}`);
  }
}
