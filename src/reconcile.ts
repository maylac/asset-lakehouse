import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { inspectDoctor, type DoctorResult } from "./doctor.js";
import { openDatabase } from "./store/db.js";

const DIGEST = /^[0-9a-f]{64}$/;
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
const REFERENCE_REF = /^mf-reconcile\/(\d{4}-\d{2}-\d{2})\/([0-9a-f]{64})\.db$/;
const MAX_CONTRACT_BYTES = 1024 * 1024;

type FailureCode =
  | "reconciliation_contract_required"
  | "reconciliation_contract_invalid"
  | "reconciliation_contract_hash_mismatch"
  | "reconciliation_reference_invalid"
  | "reconciliation_reference_hash_mismatch"
  | "reconciliation_reference_sidecar"
  | "reconciliation_reference_changed"
  | "reconciliation_target_unavailable"
  | "reconciliation_target_unhealthy"
  | "reconciliation_mapping_invalid"
  | "reconciliation_data_invalid"
  | "reconciliation_global_unsupported"
  | "reconciliation_incomplete"
  | "reconciliation_mismatch";

const failureMessages: Record<FailureCode, string> = {
  reconciliation_contract_required: "a pinned reconciliation contract is required",
  reconciliation_contract_invalid: "the reconciliation contract is invalid",
  reconciliation_contract_hash_mismatch: "the reconciliation contract digest does not match",
  reconciliation_reference_invalid: "the reconciliation reference is invalid",
  reconciliation_reference_hash_mismatch: "the reconciliation reference digest does not match",
  reconciliation_reference_sidecar: "the reconciliation reference has a forbidden sidecar",
  reconciliation_reference_changed: "the reconciliation reference changed during inspection",
  reconciliation_target_unavailable: "the target database could not be inspected",
  reconciliation_target_unhealthy: "target health errors block reconciliation",
  reconciliation_mapping_invalid: "the reconciliation mapping is not exhaustive and disjoint",
  reconciliation_data_invalid: "reconciliation data is invalid",
  reconciliation_global_unsupported: "global reconciliation is unsupported",
  reconciliation_incomplete: "the pilot scope does not have complete daily coverage",
  reconciliation_mismatch: "the pilot scope contains mismatched business dates",
};

type PublicIssue = { severity: "error"; code: FailureCode; message: string; count?: number };
type ReferenceAsset = { assetType: string; name: string; key: string };
type GroupContract = {
  id: string;
  targetAccountIds: string[];
  referenceAssets: ReferenceAsset[];
};
type PilotContract = {
  schemaVersion: 1;
  scopeKind: "pilot";
  scopeId: string;
  targetInstitutionId: "sbi-securities";
  window: { from: string; to: string; holidays: string[] };
  reference: { rawRef: string; sha256: string; captureDate: string };
  contractSha256: string;
  excludedReferenceAssets: ReferenceAsset[];
  groups: GroupContract[];
};

export type CaptureMfResult = {
  status: "completed";
  captureDate: string;
  sha256: string;
  rows: number;
  minDate: string;
  maxDate: string;
  quickCheck: "ok";
};

type ReconciliationTestHooks = {
  afterReferencePinned?: () => void;
  afterPublicationPinned?: () => void;
};

export type ReconciliationResult = {
  status: "healthy" | "error";
  verdict: "pilot_scope_pass" | "insufficient" | "mismatch" | "invalid";
  phase4Eligible: false;
  scopeId?: string;
  targetInstitutionId?: string;
  window?: { from: string; to: string; businessDates: number };
  referenceSha256?: string;
  contractSha256?: string;
  excludedReferenceAssetCount?: number;
  coverage: {
    expectedDates: number;
    completeDates: number;
    zeroDates: number;
    mismatchDates: number;
    insufficientDates: number;
    terminalZeroStreak: number;
  };
  dates: Array<{ date: string; status: "zero" | "mismatch" | "insufficient" }>;
  doctor: ReconciliationDoctorSummary | null;
  issues: PublicIssue[];
};

type ReconciliationDoctorSummary = {
  status: DoctorResult["status"];
  database: DoctorResult["database"];
  rawReferences: DoctorResult["rawReferences"];
  institutionCount: number;
  issues: Array<{ severity: "warning" | "error"; code: string; message: string; count?: number }>;
};

class ReconcileFailure extends Error {
  constructor(readonly code: FailureCode, readonly count?: number) {
    super(code);
  }
}

export function captureMfReference(
  inputPath: string,
  rawRoot: string,
  now = new Date(),
  testHooks?: ReconciliationTestHooks,
): CaptureMfResult {
  const input = requireRegularFile(inputPath, "reconciliation_reference_invalid");
  const captureDate = tokyoDate(now);
  const directory = captureDirectory(rawRoot, captureDate);
  const temporary = path.join(directory, `.snapshot-${process.pid}-${crypto.randomUUID()}.db`);
  try {
    const source = new Database(input, { readonly: true, fileMustExist: true });
    try {
      source.prepare("VACUUM INTO ?").run(temporary);
    } finally {
      source.close();
    }
    fs.chmodSync(temporary, 0o600);
    fsyncFile(temporary);
    const metadata = inspectReferenceDatabase(temporary);
    const bytes = fs.readFileSync(temporary);
    const sha256 = sha256Bytes(bytes);
    const destination = path.join(directory, `${sha256}.db`);
    publishSnapshot(temporary, destination, bytes, testHooks);
    return { status: "completed", captureDate, sha256, ...metadata };
  } finally {
    removeBestEffort(temporary);
  }
}

export function missingReconciliationContract(): ReconciliationResult {
  return invalidResult("reconciliation_contract_required");
}

export function runPilotReconciliation(options: {
  databasePath: string;
  rawRoot: string;
  contractPath: string;
  contractSha256: string;
  now?: Date;
  testHooks?: ReconciliationTestHooks;
}): ReconciliationResult {
  let db: Database.Database | undefined;
  let doctor: DoctorResult | null = null;
  try {
    const contract = readContract(options.contractPath, options.contractSha256, options.now ?? new Date());
    try {
      db = openDatabase(options.databasePath, true);
    } catch {
      throw new ReconcileFailure("reconciliation_target_unavailable");
    }
    const execute = db.transaction(() => {
      doctor = inspectDoctor(db!, options.rawRoot);
      if (doctor.status === "error") throw new ReconcileFailure("reconciliation_target_unhealthy");
      return comparePilot(db!, options.rawRoot, contract, doctor, options.testHooks);
    });
    return execute.deferred();
  } catch (error) {
    const failure = error instanceof ReconcileFailure
      ? error
      : new ReconcileFailure("reconciliation_data_invalid");
    return invalidResult(failure.code, failure.count, doctor);
  } finally {
    db?.close();
  }
}

export function renderReconciliation(result: ReconciliationResult): string {
  const lines = [
    `Reconciliation status: ${result.status.toUpperCase()}`,
    `Verdict: ${result.verdict}`,
    `Phase 4 eligible: false`,
  ];
  if (result.scopeId && result.window && result.referenceSha256 && result.contractSha256 !== undefined) {
    lines.push(`Scope: ${result.scopeId}`);
    lines.push(`Window: ${result.window.from} to ${result.window.to} (${result.window.businessDates} business dates)`);
    lines.push(`Contract SHA-256: ${result.contractSha256}`);
    lines.push(`Reference SHA-256: ${result.referenceSha256}`);
    lines.push(`Excluded reference assets: ${result.excludedReferenceAssetCount ?? 0}`);
  }
  lines.push(
    `Coverage: expected=${result.coverage.expectedDates}, complete=${result.coverage.completeDates}, zero=${result.coverage.zeroDates}, mismatch=${result.coverage.mismatchDates}, insufficient=${result.coverage.insufficientDates}, terminal_zero_streak=${result.coverage.terminalZeroStreak}`,
    "Issues:",
  );
  if (!result.issues.length) lines.push("- none");
  for (const issue of result.issues) {
    lines.push(`- ERROR ${issue.code}: ${issue.message}${issue.count === undefined ? "" : ` (${issue.count})`}`);
  }
  return `${lines.join("\n")}\n`;
}

function comparePilot(
  target: Database.Database,
  rawRoot: string,
  contract: PilotContract,
  doctor: DoctorResult,
  testHooks?: ReconciliationTestHooks,
): ReconciliationResult {
  const expectedDates = businessDates(contract.window.from, contract.window.to, contract.window.holidays);
  const referenceFile = readReference(rawRoot, contract);
  testHooks?.afterReferencePinned?.();
  let reference: Database.Database | undefined;
  try {
    reference = new Database(referenceFile.bytes, { readonly: true });
    validateReferenceDatabase(reference);
    const referenceRows = readReferenceRows(reference, contract.window.from, contract.window.to);
    const targetState = readTargetRows(target, contract);
    validateMappings(contract, referenceRows.identities, targetState.accountIds);

    const dates: ReconciliationResult["dates"] = [];
    let completeDates = 0;
    let zeroDates = 0;
    let mismatchDates = 0;
    let insufficientDates = 0;
    let terminalZeroStreak = 0;
    for (const date of expectedDates) {
      let complete = true;
      let allZero = true;
      for (const group of contract.groups) {
        const targetAmounts: number[] = [];
        const referenceAmounts: number[] = [];
        for (const accountId of group.targetAccountIds) {
          const amount = targetState.rows.get(`${date}\0${accountId}`);
          if (amount === undefined) complete = false;
          else targetAmounts.push(amount);
        }
        for (const asset of group.referenceAssets) {
          const amount = referenceRows.rows.get(`${date}\0${asset.key}`);
          if (amount === undefined) complete = false;
          else referenceAmounts.push(amount);
        }
        if (!complete) continue;
        if (safeSum(targetAmounts) !== safeSum(referenceAmounts)) allZero = false;
      }
      if (!complete) {
        insufficientDates += 1;
        terminalZeroStreak = 0;
        dates.push({ date, status: "insufficient" });
      } else if (!allZero) {
        completeDates += 1;
        mismatchDates += 1;
        terminalZeroStreak = 0;
        dates.push({ date, status: "mismatch" });
      } else {
        completeDates += 1;
        zeroDates += 1;
        terminalZeroStreak += 1;
        dates.push({ date, status: "zero" });
      }
    }
    verifyReferenceStable(referenceFile);
    const coverage = {
      expectedDates: expectedDates.length,
      completeDates,
      zeroDates,
      mismatchDates,
      insufficientDates,
      terminalZeroStreak,
    };
    const common = {
      phase4Eligible: false as const,
      scopeId: contract.scopeId,
      targetInstitutionId: contract.targetInstitutionId,
      window: { from: contract.window.from, to: contract.window.to, businessDates: expectedDates.length },
      referenceSha256: contract.reference.sha256,
      contractSha256: contract.contractSha256,
      excludedReferenceAssetCount: contract.excludedReferenceAssets.length,
      coverage,
      dates,
      doctor: summarizeDoctor(doctor),
    };
    if (insufficientDates > 0) {
      return { status: "error", verdict: "insufficient", ...common, issues: [publicIssue("reconciliation_incomplete", insufficientDates)] };
    }
    if (terminalZeroStreak < 3) {
      return { status: "error", verdict: "mismatch", ...common, issues: [publicIssue("reconciliation_mismatch", mismatchDates)] };
    }
    return { status: "healthy", verdict: "pilot_scope_pass", ...common, issues: [] };
  } finally {
    reference?.close();
  }
}

type ReferenceFile = {
  path: string;
  bytes: Buffer;
  sha256: string;
  dev: bigint;
  ino: bigint;
  size: bigint;
};

function readReference(rawRoot: string, contract: PilotContract): ReferenceFile {
  const root = canonicalDirectory(rawRoot);
  const lexical = path.resolve(root, ...contract.reference.rawRef.split("/"));
  if (outside(root, lexical)) throw new ReconcileFailure("reconciliation_reference_invalid");
  const canonical = requireRegularFile(lexical, "reconciliation_reference_invalid");
  if (outside(root, canonical)) throw new ReconcileFailure("reconciliation_reference_invalid");
  rejectSidecars(canonical);
  const stat = fs.lstatSync(canonical, { bigint: true });
  const bytes = fs.readFileSync(canonical);
  const sha256 = sha256Bytes(bytes);
  if (sha256 !== contract.reference.sha256) throw new ReconcileFailure("reconciliation_reference_hash_mismatch");
  return { path: canonical, bytes, sha256, dev: stat.dev, ino: stat.ino, size: stat.size };
}

function verifyReferenceStable(reference: ReferenceFile): void {
  try {
    rejectSidecars(reference.path);
    const stat = fs.lstatSync(reference.path, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.dev !== reference.dev || stat.ino !== reference.ino || stat.size !== reference.size) {
      throw new ReconcileFailure("reconciliation_reference_changed");
    }
    if (sha256Bytes(fs.readFileSync(reference.path)) !== reference.sha256) {
      throw new ReconcileFailure("reconciliation_reference_changed");
    }
  } catch (error) {
    if (error instanceof ReconcileFailure) throw error;
    throw new ReconcileFailure("reconciliation_reference_changed");
  }
}

function rejectSidecars(file: string): void {
  for (const suffix of ["-wal", "-shm"]) {
    if (fs.existsSync(`${file}${suffix}`)) throw new ReconcileFailure("reconciliation_reference_sidecar");
  }
}

function validateReferenceDatabase(db: Database.Database): void {
  try {
    const quick = db.pragma("quick_check") as Array<{ quick_check: string }>;
    if (quick.length !== 1 || quick[0].quick_check !== "ok") throw new Error("invalid");
    const columns = new Set((db.prepare("PRAGMA table_info(assets)").all() as Array<{ name: string }>).map((row) => row.name));
    for (const required of ["date", "asset_type", "name", "amount"]) {
      if (!columns.has(required)) throw new Error("invalid");
    }
  } catch {
    throw new ReconcileFailure("reconciliation_reference_invalid");
  }
}

function readReferenceRows(db: Database.Database, from: string, to: string): {
  rows: Map<string, number>;
  identities: Set<string>;
} {
  let records: Array<{ date: unknown; assetType: unknown; name: unknown; amount: unknown }>;
  try {
    records = db.prepare(`
      SELECT date, asset_type assetType, name, amount
      FROM assets WHERE date BETWEEN ? AND ?
      ORDER BY date, asset_type, name, rowid
    `).safeIntegers(true).all(from, to) as typeof records;
  } catch {
    throw new ReconcileFailure("reconciliation_data_invalid");
  }
  const rows = new Map<string, number>();
  const identities = new Set<string>();
  for (const record of records) {
    const date = parseStoredDate(record.date);
    const asset = normalizeReferenceAsset(record.assetType, record.name);
    const amount = safeInteger(record.amount);
    const key = `${date}\0${asset.key}`;
    if (rows.has(key)) throw new ReconcileFailure("reconciliation_data_invalid");
    rows.set(key, amount);
    identities.add(asset.key);
  }
  return { rows, identities };
}

function readTargetRows(db: Database.Database, contract: PilotContract): {
  rows: Map<string, number>;
  accountIds: Set<string>;
} {
  let accounts: Array<{ id: unknown; currency: unknown }>;
  let records: Array<{ accountId: unknown; date: unknown; amount: unknown }>;
  try {
    accounts = db.prepare(`
      SELECT id, currency FROM accounts WHERE institution_id = ? ORDER BY id
    `).all(contract.targetInstitutionId) as typeof accounts;
    records = db.prepare(`
      SELECT b.account_id accountId, b.date, b.amount
      FROM balance_snapshots b JOIN accounts a ON a.id = b.account_id
      WHERE a.institution_id = ? AND a.currency = 'JPY' AND b.date BETWEEN ? AND ?
      ORDER BY b.date, b.account_id
    `).safeIntegers(true).all(contract.targetInstitutionId, contract.window.from, contract.window.to) as typeof records;
  } catch {
    throw new ReconcileFailure("reconciliation_data_invalid");
  }
  const accountIds = new Set<string>();
  for (const account of accounts) {
    if (typeof account.id !== "string" || !ACCOUNT_ID.test(account.id) || typeof account.currency !== "string") {
      throw new ReconcileFailure("reconciliation_data_invalid");
    }
    if (account.currency === "USD") continue;
    if (account.currency !== "JPY") throw new ReconcileFailure("reconciliation_data_invalid");
    accountIds.add(account.id);
  }
  const rows = new Map<string, number>();
  for (const record of records) {
    if (typeof record.accountId !== "string" || !accountIds.has(record.accountId)) {
      throw new ReconcileFailure("reconciliation_data_invalid");
    }
    const date = parseStoredDate(record.date);
    const amount = safeInteger(record.amount);
    const key = `${date}\0${record.accountId}`;
    if (rows.has(key)) throw new ReconcileFailure("reconciliation_data_invalid");
    rows.set(key, amount);
  }
  return { rows, accountIds };
}

function validateMappings(contract: PilotContract, observedAssets: Set<string>, scopedAccounts: Set<string>): void {
  const mappedAssets = new Set<string>();
  const mappedAccounts = new Set<string>();
  for (const group of contract.groups) {
    for (const accountId of group.targetAccountIds) {
      if (mappedAccounts.has(accountId)) throw new ReconcileFailure("reconciliation_mapping_invalid");
      mappedAccounts.add(accountId);
    }
    for (const asset of group.referenceAssets) {
      if (mappedAssets.has(asset.key)) throw new ReconcileFailure("reconciliation_mapping_invalid");
      mappedAssets.add(asset.key);
    }
  }
  const declaredAssets = new Set(mappedAssets);
  for (const asset of contract.excludedReferenceAssets) {
    if (declaredAssets.has(asset.key)) throw new ReconcileFailure("reconciliation_mapping_invalid");
    declaredAssets.add(asset.key);
  }
  if (!sameSet(declaredAssets, observedAssets) || !sameSet(mappedAccounts, scopedAccounts)) {
    throw new ReconcileFailure("reconciliation_mapping_invalid");
  }
}

function readContract(file: string, expectedSha256: string, now: Date): PilotContract {
  if (!DIGEST.test(expectedSha256)) throw new ReconcileFailure("reconciliation_contract_invalid");
  const canonical = requireRegularFile(file, "reconciliation_contract_invalid");
  const stat = fs.statSync(canonical);
  if (stat.size > MAX_CONTRACT_BYTES) throw new ReconcileFailure("reconciliation_contract_invalid");
  const bytes = fs.readFileSync(canonical);
  if (sha256Bytes(bytes) !== expectedSha256) throw new ReconcileFailure("reconciliation_contract_hash_mismatch");
  let input: unknown;
  try {
    input = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  const root = exactObject(input, [
    "schemaVersion", "scopeKind", "scopeId", "targetInstitutionId", "window", "reference", "excludedReferenceAssets", "groups",
  ]);
  if (root.schemaVersion !== 1) throw new ReconcileFailure("reconciliation_contract_invalid");
  if (root.scopeKind !== "pilot") {
    if (root.scopeKind === "global") throw new ReconcileFailure("reconciliation_global_unsupported");
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  const scopeId = safeId(root.scopeId);
  if (root.targetInstitutionId !== "sbi-securities") throw new ReconcileFailure("reconciliation_contract_invalid");
  const windowInput = exactObject(root.window, ["from", "to", "holidays"]);
  const from = contractDate(windowInput.from);
  const to = contractDate(windowInput.to);
  if (to < from || to > previousTokyoDate(now) || to < oneCalendarMonthEnd(from)) {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  if (!Array.isArray(windowInput.holidays)) throw new ReconcileFailure("reconciliation_contract_invalid");
  const holidays = windowInput.holidays.map(contractDate);
  if (new Set(holidays).size !== holidays.length || holidays.some((date, index) =>
    date < from || date > to || (index > 0 && holidays[index - 1] >= date) || [0, 6].includes(parseIsoDate(date).getUTCDay()))) {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  const referenceInput = exactObject(root.reference, ["rawRef", "sha256"]);
  if (typeof referenceInput.rawRef !== "string" || typeof referenceInput.sha256 !== "string" || !DIGEST.test(referenceInput.sha256)) {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  const referenceMatch = REFERENCE_REF.exec(referenceInput.rawRef);
  if (!referenceMatch || referenceMatch[2] !== referenceInput.sha256) {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  const captureDate = contractDate(referenceMatch[1]);
  if (captureDate <= to) throw new ReconcileFailure("reconciliation_contract_invalid");
  if (!Array.isArray(root.groups) || root.groups.length === 0 || root.groups.length > 64) {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  if (!Array.isArray(root.excludedReferenceAssets) || root.excludedReferenceAssets.length > 1024) {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  const excludedReferenceAssets = root.excludedReferenceAssets.map((assetInput) => {
    const asset = exactObject(assetInput, ["assetType", "name"]);
    return normalizeReferenceAsset(asset.assetType, asset.name, "reconciliation_contract_invalid");
  });
  if (new Set(excludedReferenceAssets.map((asset) => asset.key)).size !== excludedReferenceAssets.length) {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  const groupIds = new Set<string>();
  const groups = root.groups.map((value) => {
    const group = exactObject(value, ["id", "currency", "targetAccountIds", "referenceAssets"]);
    const id = safeId(group.id);
    if (group.currency !== "JPY") throw new ReconcileFailure("reconciliation_contract_invalid");
    if (groupIds.has(id)) throw new ReconcileFailure("reconciliation_contract_invalid");
    groupIds.add(id);
    if (!Array.isArray(group.targetAccountIds) || group.targetAccountIds.length === 0 ||
      !Array.isArray(group.referenceAssets) || group.referenceAssets.length === 0) {
      throw new ReconcileFailure("reconciliation_contract_invalid");
    }
    const targetAccountIds = group.targetAccountIds.map((accountId) => {
      if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)) throw new ReconcileFailure("reconciliation_contract_invalid");
      return accountId;
    });
    if (new Set(targetAccountIds).size !== targetAccountIds.length) throw new ReconcileFailure("reconciliation_contract_invalid");
    const referenceAssets = group.referenceAssets.map((assetInput) => {
      const asset = exactObject(assetInput, ["assetType", "name"]);
      return normalizeReferenceAsset(asset.assetType, asset.name, "reconciliation_contract_invalid");
    });
    if (new Set(referenceAssets.map((asset) => asset.key)).size !== referenceAssets.length) {
      throw new ReconcileFailure("reconciliation_contract_invalid");
    }
    return { id, targetAccountIds, referenceAssets };
  });
  return {
    schemaVersion: 1,
    scopeKind: "pilot",
    scopeId,
    targetInstitutionId: "sbi-securities",
    window: { from, to, holidays },
    reference: { rawRef: referenceInput.rawRef, sha256: referenceInput.sha256, captureDate },
    contractSha256: expectedSha256,
    excludedReferenceAssets,
    groups,
  };
}

function exactObject(value: unknown, keys: string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  const object = value as Record<string, unknown>;
  const actual = Object.keys(object).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
  return object;
}

function safeId(value: unknown): string {
  if (typeof value !== "string" || !SAFE_ID.test(value)) throw new ReconcileFailure("reconciliation_contract_invalid");
  return value;
}

function normalizeReferenceAsset(
  assetType: unknown,
  name: unknown,
  code: FailureCode = "reconciliation_data_invalid",
): ReferenceAsset {
  if (typeof assetType !== "string" || typeof name !== "string") throw new ReconcileFailure(code);
  const normalizedType = assetType.trim().normalize("NFC");
  const normalizedName = name.trim().normalize("NFC");
  if (!normalizedType || !normalizedName || normalizedType.length > 128 || normalizedName.length > 256) {
    throw new ReconcileFailure(code);
  }
  return { assetType: normalizedType, name: normalizedName, key: JSON.stringify([normalizedType, normalizedName]) };
}

function safeInteger(value: unknown): number {
  if (typeof value === "bigint") {
    if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new ReconcileFailure("reconciliation_data_invalid");
    }
    return Number(value);
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new ReconcileFailure("reconciliation_data_invalid");
  return value;
}

function safeSum(values: number[]): number {
  let total = 0;
  for (const value of values) {
    total += value;
    if (!Number.isSafeInteger(total)) throw new ReconcileFailure("reconciliation_data_invalid");
  }
  return total;
}

function businessDates(from: string, to: string, holidays: string[]): string[] {
  const holidaySet = new Set(holidays);
  const dates: string[] = [];
  for (let cursor = parseIsoDate(from); formatIsoDate(cursor) <= to; cursor = addDays(cursor, 1)) {
    const date = formatIsoDate(cursor);
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6 && !holidaySet.has(date)) dates.push(date);
  }
  if (dates.length === 0) throw new ReconcileFailure("reconciliation_contract_invalid");
  return dates;
}

function oneCalendarMonthEnd(from: string): string {
  const date = parseIsoDate(from);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const nextMonth = month === 11 ? 0 : month + 1;
  const nextYear = month === 11 ? year + 1 : year;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  return formatIsoDate(addDays(new Date(Date.UTC(nextYear, nextMonth, Math.min(day, lastDay))), -1));
}

function contractDate(value: unknown): string {
  if (typeof value !== "string") throw new ReconcileFailure("reconciliation_contract_invalid");
  try {
    parseIsoDate(value);
    return value;
  } catch {
    throw new ReconcileFailure("reconciliation_contract_invalid");
  }
}

function parseStoredDate(value: unknown): string {
  if (typeof value !== "string") throw new ReconcileFailure("reconciliation_data_invalid");
  try {
    parseIsoDate(value);
    return value;
  } catch {
    throw new ReconcileFailure("reconciliation_data_invalid");
  }
}

function parseIsoDate(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("invalid date");
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || formatIsoDate(date) !== value) throw new Error("invalid date");
  return date;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

function formatIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function tokyoDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

function previousTokyoDate(now: Date): string {
  return formatIsoDate(addDays(parseIsoDate(tokyoDate(now)), -1));
}

function inspectReferenceDatabase(file: string): Omit<CaptureMfResult, "status" | "captureDate" | "sha256"> {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    validateReferenceDatabase(db);
    const records = db.prepare("SELECT date,asset_type assetType,name,amount FROM assets ORDER BY date,asset_type,name,rowid")
      .safeIntegers(true).all() as Array<{ date: unknown; assetType: unknown; name: unknown; amount: unknown }>;
    if (records.length === 0) throw new ReconcileFailure("reconciliation_reference_invalid");
    const identities = new Set<string>();
    let minDate = "9999-12-31";
    let maxDate = "0000-01-01";
    for (const record of records) {
      const date = parseStoredDate(record.date);
      const asset = normalizeReferenceAsset(record.assetType, record.name);
      safeInteger(record.amount);
      const key = `${date}\0${asset.key}`;
      if (identities.has(key)) throw new ReconcileFailure("reconciliation_data_invalid");
      identities.add(key);
      if (date < minDate) minDate = date;
      if (date > maxDate) maxDate = date;
    }
    return { rows: records.length, minDate, maxDate, quickCheck: "ok" };
  } finally {
    db.close();
  }
}

function captureDirectory(rawRoot: string, date: string): string {
  const root = path.resolve(rawRoot);
  ensureDirectory(root);
  const canonicalRoot = fs.realpathSync(root);
  const source = path.join(canonicalRoot, "mf-reconcile");
  ensureDirectory(source);
  const dated = path.join(source, date);
  ensureDirectory(dated);
  const canonical = fs.realpathSync(dated);
  if (outside(canonicalRoot, canonical)) throw new ReconcileFailure("reconciliation_reference_invalid");
  return canonical;
}

function ensureDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ReconcileFailure("reconciliation_reference_invalid");
}

function publishSnapshot(
  temporary: string,
  destination: string,
  bytes: Buffer,
  testHooks?: ReconciliationTestHooks,
): void {
  const stable = fs.lstatSync(temporary, { bigint: true });
  let expected = stable;
  let linked = false;
  try {
    fs.linkSync(temporary, destination);
    linked = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw new ReconcileFailure("reconciliation_reference_invalid");
    }
    try { expected = fs.lstatSync(destination, { bigint: true }); } catch { throw new ReconcileFailure("reconciliation_reference_invalid"); }
  }
  verifyPublishedSnapshot(destination, bytes, expected, linked ? stable : undefined);
  testHooks?.afterPublicationPinned?.();
  fsyncFile(destination);
  fsyncDirectory(path.dirname(destination));
  verifyPublishedSnapshot(destination, bytes, expected, linked ? stable : undefined);
}

function verifyPublishedSnapshot(
  file: string,
  bytes: Buffer,
  expected: fs.BigIntStats,
  stable?: fs.BigIntStats,
): void {
  try {
    const before = fs.lstatSync(file, { bigint: true });
    if (!before.isFile() || before.isSymbolicLink() || (before.mode & 0o777n) !== 0o600n ||
      before.dev !== expected.dev || before.ino !== expected.ino || before.size !== expected.size ||
      (stable !== undefined && (before.dev !== stable.dev || before.ino !== stable.ino))) {
      throw new Error("invalid");
    }
    if (!fs.readFileSync(file).equals(bytes)) throw new Error("invalid");
    const after = fs.lstatSync(file, { bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mode !== before.mode) {
      throw new Error("invalid");
    }
  } catch {
    throw new ReconcileFailure("reconciliation_reference_invalid");
  }
}

function requireRegularFile(file: string, code: FailureCode): string {
  try {
    const absolute = path.resolve(file);
    const lstat = fs.lstatSync(absolute);
    if (!lstat.isFile() || lstat.isSymbolicLink()) throw new Error("invalid");
    const canonical = fs.realpathSync(absolute);
    const stat = fs.lstatSync(canonical);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("invalid");
    return canonical;
  } catch {
    throw new ReconcileFailure(code);
  }
}

function canonicalDirectory(directory: string): string {
  try {
    const absolute = path.resolve(directory);
    const stat = fs.lstatSync(absolute);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("invalid");
    return fs.realpathSync(absolute);
  } catch {
    throw new ReconcileFailure("reconciliation_reference_invalid");
  }
}

function outside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

function sameSet(left: Set<string>, right: Set<string>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

function publicIssue(code: FailureCode, count?: number): PublicIssue {
  return { severity: "error", code, message: failureMessages[code], ...(count === undefined ? {} : { count }) };
}

function invalidResult(code: FailureCode, count?: number, doctor: DoctorResult | null = null): ReconciliationResult {
  return {
    status: "error",
    verdict: "invalid",
    phase4Eligible: false,
    coverage: { expectedDates: 0, completeDates: 0, zeroDates: 0, mismatchDates: 0, insufficientDates: 0, terminalZeroStreak: 0 },
    dates: [],
    doctor: doctor === null ? null : summarizeDoctor(doctor),
    issues: [publicIssue(code, count)],
  };
}

function summarizeDoctor(doctor: DoctorResult): ReconciliationDoctorSummary {
  return {
    status: doctor.status,
    database: doctor.database,
    rawReferences: doctor.rawReferences,
    institutionCount: doctor.institutions.length,
    issues: doctor.issues.map((issue) => ({
      severity: issue.severity,
      code: issue.code,
      message: issue.message,
      ...(issue.count === undefined ? {} : { count: issue.count }),
    })),
  };
}

function sha256Bytes(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function fsyncFile(file: string): void {
  const descriptor = fs.openSync(file, "r");
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function fsyncDirectory(directory: string): void {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(directory, "r");
    fs.fsyncSync(descriptor);
  } catch {
    // File fsync and atomic hard-link publication remain authoritative on filesystems without directory fsync.
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* publication already completed */ }
    }
  }
}

function removeBestEffort(file: string): void {
  try { fs.rmSync(file, { force: true }); } catch { /* preserve fixed public failure */ }
}
