import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Repository } from "../store/repository.js";
import { scaledDecimal } from "../store/instruments.js";

export const JQUANTS_SOURCE = "jquants-v2";
const SOURCE_PRIORITY = 20;
const MAX_PAGES = 100;
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const MAX_PAGINATION_KEY_LENGTH = 2048;

export interface JQuantsTransport {
  fetchDailyQuotes(request: { date: string; paginationKey?: string }): Promise<Buffer>;
}

export type MarketSyncOptions = {
  repository: Repository;
  rawRoot: string;
  date: string;
  fetchOnly?: boolean;
  parseOnly?: boolean;
  scheduled?: boolean;
  transport?: JQuantsTransport;
  now?: () => Date;
};

export type MarketSyncResult = {
  source: typeof JQUANTS_SOURCE;
  date: string;
  mode: "full" | "fetch-only" | "parse-only";
  status: "completed" | "skipped";
  skipReason?: "already-attempted-today";
  artifacts: string[];
  matched: number;
  inserted: number;
  missingClose: number;
  notReturned: number;
  unsupported: { us: number; fund: number; other: number };
};

type Manifest = {
  schemaVersion: 1;
  source: typeof JQUANTS_SOURCE;
  date: string;
  fetchedAt: string;
  pages: Array<{ file: string; sha256: string; requestPaginationKey: string | null }>;
};

type Page = { data: Array<{ Date: unknown; Code: unknown; C: unknown }>; pagination_key?: unknown };

export async function syncJQuants(options: MarketSyncOptions): Promise<MarketSyncResult> {
  validateDate(options.date);
  if (options.fetchOnly && options.parseOnly) throw new Error("--fetch-only and --parse-only are mutually exclusive");
  const mode = options.fetchOnly ? "fetch-only" : options.parseOnly ? "parse-only" : "full";
  const now = options.now ?? (() => new Date());
  const attemptedAt = now().toISOString();
  if (!options.parseOnly && !options.repository.claimPriceSyncAttempt(JQUANTS_SOURCE, SOURCE_PRIORITY, attemptedAt, options.scheduled === true)) {
    return emptyResult(options.date, mode, "skipped", "already-attempted-today");
  }

  const runDir = path.join(options.rawRoot, JQUANTS_SOURCE, options.date);
  const manifestPath = options.parseOnly
    ? await findManifest(runDir, options.date)
    : await fetchAndArchive(runDir, options.date, attemptedAt, options.transport);
  const manifestRef = path.relative(options.rawRoot, manifestPath);
  if (options.fetchOnly) return { ...emptyResult(options.date, mode, "completed"), artifacts: [manifestRef] };

  const parsed = await parseManifest(manifestPath, options.rawRoot, options.date, options.repository);
  options.repository.transaction(() => {
    for (const quote of parsed.quotes) {
      options.repository.upsertPrice({
        instrumentId: quote.instrumentId,
        symbol: quote.symbol,
        date: options.date,
        price: quote.price,
        priceScale: quote.priceScale,
        currency: "JPY",
        sourceConnector: JQUANTS_SOURCE,
        fetchedAt: parsed.fetchedAt,
        rawRef: quote.rawRef,
      });
    }
    if (mode === "full") options.repository.markPriceSyncSuccess(JQUANTS_SOURCE, now().toISOString());
  });
  return {
    source: JQUANTS_SOURCE,
    date: options.date,
    mode,
    status: "completed",
    artifacts: [manifestRef, ...parsed.pageRefs],
    matched: parsed.matched,
    inserted: parsed.quotes.length,
    missingClose: parsed.missingClose,
    notReturned: parsed.notReturned,
    unsupported: options.repository.unsupportedHoldingCoverage(options.date),
  };
}

async function fetchAndArchive(runDir: string, date: string, fetchedAt: string, transport?: JQuantsTransport): Promise<string> {
  if (!transport) throw new Error("jquants transport unavailable");
  await fs.mkdir(runDir, { recursive: true });
  const pages: Manifest["pages"] = [];
  let paginationKey: string | undefined;
  const seen = new Set<string>();
  do {
    const requested = paginationKey;
    const body = await transport.fetchDailyQuotes({ date, ...(requested === undefined ? {} : { paginationKey: requested }) });
    if (body.length > MAX_RESPONSE_BYTES) throw new Error("jquants response limit exceeded");
    const parsed = parsePage(body);
    const digest = sha256(body);
    const file = `${digest}.json`;
    await writeContentAddressed(path.join(runDir, file), body);
    pages.push({ file, sha256: digest, requestPaginationKey: requested ?? null });
    paginationKey = pageKey(parsed);
    if (paginationKey !== undefined && !seen.add(paginationKey)) throw new Error("invalid jquants pagination");
    if (paginationKey !== undefined && pages.length >= MAX_PAGES) throw new Error("jquants pagination limit exceeded");
  } while (paginationKey !== undefined);

  const manifest: Manifest = { schemaVersion: 1, source: JQUANTS_SOURCE, date, fetchedAt, pages };
  const bytes = Buffer.from(`${JSON.stringify(manifest)}\n`);
  const target = path.join(runDir, `manifest-${sha256(bytes)}.json`);
  await writeContentAddressed(target, bytes);
  return target;
}

async function parseManifest(manifestPath: string, rawRoot: string, date: string, repository: Repository) {
  const manifestBytes = await fs.readFile(manifestPath);
  const expectedManifestHash = /^manifest-([a-f0-9]{64})\.json$/.exec(path.basename(manifestPath))?.[1];
  if (!expectedManifestHash || sha256(manifestBytes) !== expectedManifestHash) throw new Error("invalid jquants manifest hash");
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as Manifest;
  if (manifest.schemaVersion !== 1 || manifest.source !== JQUANTS_SOURCE || manifest.date !== date ||
      !validTimestamp(manifest.fetchedAt) || !Array.isArray(manifest.pages) || !manifest.pages.length || manifest.pages.length > MAX_PAGES) {
    throw new Error("invalid jquants manifest");
  }
  const held = new Map(repository.heldDomesticInstruments(date).map((row) => [row.code, row]));
  const seenCodes = new Set<string>();
  const quotes: Array<{ instrumentId: string; symbol: string; price: number; priceScale: number; rawRef: string }> = [];
  const matchedCodes = new Set<string>();
  const missingCodes = new Set<string>();
  const pageRefs: string[] = [];
  let expectedRequest: string | null = null;

  for (let index = 0; index < manifest.pages.length; index += 1) {
    const descriptor = manifest.pages[index];
    if (descriptor.requestPaginationKey !== expectedRequest || descriptor.file !== `${descriptor.sha256}.json` || !/^[a-f0-9]{64}$/.test(descriptor.sha256)) {
      throw new Error("invalid jquants pagination manifest");
    }
    const pagePath = path.join(path.dirname(manifestPath), descriptor.file);
    const body = await fs.readFile(pagePath);
    if (sha256(body) !== descriptor.sha256) throw new Error("invalid jquants page hash");
    const page = parsePage(body);
    expectedRequest = pageKey(page) ?? null;
    if (index === manifest.pages.length - 1 && expectedRequest !== null) throw new Error("incomplete jquants pagination");
    pageRefs.push(path.relative(rawRoot, pagePath));
    for (const row of page.data) {
      if (row.Date !== date || typeof row.Code !== "string" || !/^(?:\d{4}|\d{3}[A-Z])[0-9A-Z]$/.test(row.Code)) {
        throw new Error("invalid jquants quote row");
      }
      if (!seenCodes.add(row.Code)) throw new Error("duplicate jquants quote code");
      const instrument = held.get(row.Code);
      if (!instrument) continue;
      matchedCodes.add(row.Code);
      if (row.C === null) {
        missingCodes.add(row.Code);
        continue;
      }
      if (typeof row.C !== "string" && typeof row.C !== "number") throw new Error("invalid jquants close price");
      const exact = scaledDecimal(String(row.C));
      quotes.push({ ...instrument, ...exact, rawRef: path.relative(rawRoot, pagePath) });
    }
  }
  return {
    quotes,
    matched: matchedCodes.size,
    missingClose: missingCodes.size,
    notReturned: held.size - matchedCodes.size,
    pageRefs,
    fetchedAt: manifest.fetchedAt,
  };
}

function parsePage(body: Buffer): Page {
  let value: unknown;
  try { value = JSON.parse(body.toString("utf8")); } catch { throw new Error("invalid jquants response"); }
  if (!value || typeof value !== "object" || !Array.isArray((value as Page).data)) throw new Error("invalid jquants response");
  return value as Page;
}

function pageKey(page: Page): string | undefined {
  if (page.pagination_key === undefined || page.pagination_key === null) return undefined;
  if (typeof page.pagination_key !== "string" || page.pagination_key === "" || page.pagination_key.length > MAX_PAGINATION_KEY_LENGTH) {
    throw new Error("invalid jquants pagination key");
  }
  return page.pagination_key;
}

async function findManifest(runDir: string, date: string): Promise<string> {
  let entries: string[];
  try { entries = await fs.readdir(runDir); } catch { throw new Error("jquants raw manifest unavailable"); }
  const manifests = entries.filter((entry) => /^manifest-[a-f0-9]{64}\.json$/.test(entry)).sort();
  if (!manifests.length) throw new Error("jquants raw manifest unavailable");
  const candidates: Array<{ path: string; fetchedAt: string; hash: string }> = [];
  for (const file of manifests) {
    const manifestPath = path.join(runDir, file);
    const bytes = await fs.readFile(manifestPath);
    const hash = file.slice("manifest-".length, -".json".length);
    if (sha256(bytes) !== hash) continue;
    try {
      const manifest = JSON.parse(bytes.toString("utf8")) as Manifest;
      if (manifest.source === JQUANTS_SOURCE && manifest.date === date && validTimestamp(manifest.fetchedAt)) {
        candidates.push({ path: manifestPath, fetchedAt: manifest.fetchedAt, hash });
      }
    } catch { /* ignore invalid candidates */ }
  }
  candidates.sort((left, right) => right.fetchedAt.localeCompare(left.fetchedAt) || right.hash.localeCompare(left.hash));
  if (!candidates.length) throw new Error("jquants raw manifest unavailable");
  return candidates[0].path;
}

async function writeContentAddressed(target: string, bytes: Buffer): Promise<void> {
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  try {
    const handle = await fs.open(temporary, "wx");
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.link(temporary, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    let existing: Buffer;
    try { existing = await fs.readFile(target); } catch { throw new Error("content-addressed raw collision"); }
    if (!existing.equals(bytes)) throw new Error("content-addressed raw collision");
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function sha256(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function validateDate(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    throw new Error("date must be YYYY-MM-DD");
  }
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function emptyResult(
  date: string,
  mode: MarketSyncResult["mode"],
  status: MarketSyncResult["status"],
  skipReason?: MarketSyncResult["skipReason"],
): MarketSyncResult {
  return {
    source: JQUANTS_SOURCE, date, mode, status, ...(skipReason ? { skipReason } : {}),
    artifacts: [], matched: 0, inserted: 0, missingClose: 0, notReturned: 0,
    unsupported: { us: 0, fund: 0, other: 0 },
  };
}
