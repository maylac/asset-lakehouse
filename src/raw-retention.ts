import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { openDatabase } from "./store/db.js";

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HASH = "[0-9a-f]{64}";
const KNOWN_NAMESPACES = [
  "fixture-securities",
  "jquants-v2",
  "mf-legacy",
  "mf-reconcile",
  "sbi-securities",
] as const;
const KNOWN_NAMESPACE_SET = new Set<string>(KNOWN_NAMESPACES);
const REASON_ORDER = ["recent", "monthlyRepresentative", "referenced", "pinned"] as const;

type KeepReason = typeof REASON_ORDER[number];
type Count = { days: number; files: number };
type FileIdentity = { relative: string; fingerprint: string };
type DayIdentity = {
  namespace: string;
  date: string;
  relative: string;
  files: FileIdentity[];
  fingerprint: string;
  reasons: KeepReason[];
};

export type RawRetentionPlan = {
  schemaVersion: 1;
  status: "ready";
  code: "raw_retention_plan_ready";
  asOf: string;
  planSha256: string;
  days: { total: number; kept: number; candidates: number };
  files: { total: number; kept: number; candidates: number };
  keepReasons: Record<KeepReason, Count>;
};

export class RawRetentionFailure extends Error {
  readonly code = "raw_retention_plan_failed";

  constructor() {
    super("raw retention planning failed");
  }
}

export function planRawRetention(options: {
  databasePath: string;
  rawRoot: string;
  asOf: string;
}): RawRetentionPlan {
  validateDate(options.asOf);
  const rawRefs = readRawReferences(options.databasePath);
  const days = scanRawRoot(options.rawRoot, options.asOf);
  const referencedDays = resolveReferences(rawRefs, days);
  const recentStart = firstRetainedMonth(options.asOf);
  const representatives = oldestMonthlyRepresentatives(days, recentStart);

  for (const day of days) {
    if (day.namespace === "mf-reconcile") day.reasons.push("pinned");
    if (referencedDays.has(day.relative)) day.reasons.push("referenced");
    if (day.date.slice(0, 7) >= recentStart) day.reasons.push("recent");
    if (representatives.has(day.relative)) day.reasons.push("monthlyRepresentative");
    day.reasons.sort((left, right) => REASON_ORDER.indexOf(left) - REASON_ORDER.indexOf(right));
  }

  const kept = days.filter((day) => day.reasons.length > 0);
  const candidates = days.filter((day) => day.reasons.length === 0);
  const count = (selected: DayIdentity[]): Count => ({
    days: selected.length,
    files: selected.reduce((total, day) => total + day.files.length, 0),
  });
  const keepReasons = Object.fromEntries(REASON_ORDER.map((reason) => [
    reason,
    count(days.filter((day) => day.reasons.includes(reason))),
  ])) as Record<KeepReason, Count>;
  const digestInput = [
    JSON.stringify({
      schemaVersion: 1,
      asOf: options.asOf,
      recentMonths: 13,
      knownNamespaces: [...KNOWN_NAMESPACES].sort(compareText),
    }),
    ...days.map((day) => JSON.stringify({
      identity: day.relative,
      fingerprint: day.fingerprint,
      decision: day.reasons.length ? { keep: day.reasons } : { candidate: true },
    })),
  ].join("\n");

  return {
    schemaVersion: 1,
    status: "ready",
    code: "raw_retention_plan_ready",
    asOf: options.asOf,
    planSha256: sha256(Buffer.from(digestInput)),
    days: { total: days.length, kept: kept.length, candidates: candidates.length },
    files: {
      total: count(days).files,
      kept: count(kept).files,
      candidates: count(candidates).files,
    },
    keepReasons,
  };
}

export function renderRawRetention(plan: RawRetentionPlan): string {
  return `${[
    "Raw retention: READY (dry-run only)",
    `As of: ${plan.asOf}`,
    `Plan SHA-256: ${plan.planSha256}`,
    `Days: total=${plan.days.total}, kept=${plan.days.kept}, candidates=${plan.days.candidates}`,
    `Files: total=${plan.files.total}, kept=${plan.files.kept}, candidates=${plan.files.candidates}`,
    ...REASON_ORDER.map((reason) => {
      const value = plan.keepReasons[reason];
      return `Keep ${reason}: days=${value.days}, files=${value.files}`;
    }),
  ].join("\n")}\n`;
}

function readRawReferences(databasePath: string): string[] {
  let db;
  try {
    db = openDatabase(databasePath, true);
    const rows = db.prepare(`
      SELECT raw_ref rawRef FROM balance_snapshots
      UNION SELECT raw_ref rawRef FROM transactions
      UNION SELECT raw_ref rawRef FROM positions
      UNION SELECT raw_ref rawRef FROM prices WHERE raw_ref IS NOT NULL
      ORDER BY rawRef
    `).all() as Array<{ rawRef: unknown }>;
    if (rows.some((row) => typeof row.rawRef !== "string")) fail();
    return rows.map((row) => row.rawRef as string);
  } catch (error) {
    if (error instanceof RawRetentionFailure) throw error;
    fail();
  } finally {
    db?.close();
  }
  fail();
}

function scanRawRoot(rawRoot: string, asOf: string): DayIdentity[] {
  const resolvedRoot = path.resolve(rawRoot);
  let root: fs.BigIntStats;
  try {
    root = fs.lstatSync(resolvedRoot, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    fail();
  }
  if (!root.isDirectory() || root.isSymbolicLink()) fail();
  const canonicalRoot = realpath(resolvedRoot);
  const days: DayIdentity[] = [];
  const namespaceNames = readDirectory(resolvedRoot);
  for (const namespace of namespaceNames) {
    if (!KNOWN_NAMESPACE_SET.has(namespace)) fail();
    const namespacePath = checkedDirectory(resolvedRoot, canonicalRoot, namespace);
    const namespaceBefore = identity(namespacePath);
    for (const date of readDirectory(namespacePath)) {
      validateDate(date);
      if (date > asOf) fail();
      const datePath = checkedDirectory(resolvedRoot, canonicalRoot, namespace, date);
      const dateBefore = identity(datePath);
      const files = readDirectory(datePath).map((name) => {
        validateFilename(namespace, name);
        const filePath = checkedFile(resolvedRoot, canonicalRoot, namespace, date, name);
        return {
          relative: path.posix.join(namespace, date, name),
          fingerprint: fingerprintFile(filePath),
        };
      });
      requireSameIdentity(datePath, dateBefore);
      const relative = path.posix.join(namespace, date);
      days.push({
        namespace,
        date,
        relative,
        files,
        fingerprint: sha256(Buffer.from([
          directoryFingerprint(dateBefore),
          ...files.map((file) => `${file.relative}\0${file.fingerprint}`),
        ].join("\n"))),
        reasons: [],
      });
    }
    requireSameIdentity(namespacePath, namespaceBefore);
  }
  requireSameIdentity(resolvedRoot, root);
  return days.sort((left, right) => compareText(left.relative, right.relative));
}

function resolveReferences(rawRefs: string[], days: DayIdentity[]): Set<string> {
  const files = new Map<string, string>();
  for (const day of days) {
    for (const file of day.files) files.set(file.relative, day.relative);
  }
  const referenced = new Set<string>();
  for (const rawRef of rawRefs) {
    if (rawRef.includes("\\") || path.isAbsolute(rawRef) || path.posix.isAbsolute(rawRef)) fail();
    const parts = rawRef.split("/");
    if (parts.length !== 3 || parts.some((part) => part === "" || part === "." || part === "..")) fail();
    const normalized = path.posix.normalize(rawRef);
    if (normalized !== rawRef || !KNOWN_NAMESPACE_SET.has(parts[0]) || !DATE.test(parts[1])) fail();
    const day = files.get(rawRef);
    if (day === undefined) fail();
    referenced.add(day);
  }
  return referenced;
}

function oldestMonthlyRepresentatives(days: DayIdentity[], recentStart: string): Set<string> {
  const representatives = new Map<string, DayIdentity>();
  for (const day of days) {
    if (day.namespace === "mf-reconcile" || day.date.slice(0, 7) >= recentStart) continue;
    const key = `${day.namespace}\0${day.date.slice(0, 7)}`;
    const current = representatives.get(key);
    if (current === undefined || day.date < current.date) representatives.set(key, day);
  }
  return new Set([...representatives.values()].map((day) => day.relative));
}

function firstRetainedMonth(asOf: string): string {
  const match = DATE.exec(asOf)!;
  const monthIndex = Number(match[1]) * 12 + Number(match[2]) - 1 - 12;
  const year = Math.floor(monthIndex / 12);
  const month = monthIndex - year * 12 + 1;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

function validateDate(value: string): void {
  const match = DATE.exec(value);
  if (!match) fail();
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) fail();
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function validateFilename(namespace: string, filename: string): void {
  const valid = namespace === "fixture-securities"
    ? filename === "snapshot.json"
    : namespace === "sbi-securities"
      ? new RegExp(`^(?:executions|portfolio)-${HASH}\\.csv$|^manifest-${HASH}\\.json$`).test(filename)
      : namespace === "jquants-v2"
        ? new RegExp(`^(?:manifest-)?${HASH}\\.json$`).test(filename)
        : namespace === "mf-legacy"
          ? new RegExp(`^${HASH}\\.(?:csv|db)$`).test(filename)
          : new RegExp(`^${HASH}\\.db$`).test(filename);
  if (!valid) fail();
}

function checkedDirectory(root: string, canonicalRoot: string, ...parts: string[]): string {
  const candidate = path.resolve(root, ...parts);
  if (outside(root, candidate)) fail();
  let stat: fs.Stats;
  try { stat = fs.lstatSync(candidate); } catch { fail(); }
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail();
  if (outside(canonicalRoot, realpath(candidate))) fail();
  return candidate;
}

function checkedFile(root: string, canonicalRoot: string, ...parts: string[]): string {
  const candidate = path.resolve(root, ...parts);
  if (outside(root, candidate)) fail();
  let stat: fs.Stats;
  try { stat = fs.lstatSync(candidate); } catch { fail(); }
  if (!stat.isFile() || stat.isSymbolicLink()) fail();
  if (outside(canonicalRoot, realpath(candidate))) fail();
  return candidate;
}

function fingerprintFile(file: string): string {
  let before: fs.BigIntStats;
  let descriptor: number | undefined;
  try {
    before = fs.lstatSync(file, { bigint: true });
    if (!before.isFile() || before.isSymbolicLink()) fail();
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const opened = fs.fstatSync(descriptor, { bigint: true });
    if (!sameIdentity(before, opened)) fail();
    const hash = crypto.createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let position = 0;
    while (true) {
      const length = fs.readSync(descriptor, buffer, 0, buffer.length, position);
      if (length === 0) break;
      hash.update(buffer.subarray(0, length));
      position += length;
    }
    const after = fs.fstatSync(descriptor, { bigint: true });
    if (!sameIdentity(before, after) || before.size !== after.size || before.mtimeNs !== after.mtimeNs) fail();
    requireSameIdentity(file, before);
    return JSON.stringify({
      dev: String(before.dev),
      ino: String(before.ino),
      mode: String(before.mode),
      size: String(before.size),
      mtimeNs: String(before.mtimeNs),
      sha256: hash.digest("hex"),
    });
  } catch (error) {
    if (error instanceof RawRetentionFailure) throw error;
    fail();
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  fail();
}

function readDirectory(directory: string): string[] {
  try {
    return fs.readdirSync(directory).sort(compareText);
  } catch {
    fail();
  }
}

function identity(file: string): fs.BigIntStats {
  try { return fs.lstatSync(file, { bigint: true }); } catch { fail(); }
}

function requireSameIdentity(file: string, expected: fs.BigIntStats): void {
  let actual: fs.BigIntStats;
  try { actual = fs.lstatSync(file, { bigint: true }); } catch { fail(); }
  if (!sameIdentity(expected, actual) || expected.mtimeNs !== actual.mtimeNs) fail();
}

function sameIdentity(left: fs.BigIntStats, right: fs.BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode && left.size === right.size;
}

function directoryFingerprint(value: fs.BigIntStats): string {
  return `${value.dev}:${value.ino}:${value.mode}:${value.mtimeNs}`;
}

function realpath(value: string): string {
  try { return fs.realpathSync(value); } catch { fail(); }
}

function outside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function fail(): never {
  throw new RawRetentionFailure();
}
