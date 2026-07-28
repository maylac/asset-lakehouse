import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { openDatabase } from "./store/db.js";

export type DoctorSeverity = "healthy" | "warning" | "error";
export type InstitutionState = "never_attempted" | "never_synced" | "latest_attempt_failed" | "synced" | "invalid_timestamp";
export type DoctorIssue = {
  severity: "warning" | "error";
  code: string;
  message: string;
  count?: number;
  institutionId?: string;
};
export type InstitutionDiagnostic = {
  id: string;
  enabled: boolean;
  lastAttemptedAt: string | null;
  lastSyncedAt: string | null;
  state: InstitutionState;
  status: DoctorSeverity;
};
export type DoctorResult = {
  status: DoctorSeverity;
  database: {
    quickCheck: "ok" | "error" | "not_checked";
    foreignKeyCheck: "ok" | "error" | "not_checked";
    foreignKeyViolations: number;
  };
  institutions: InstitutionDiagnostic[];
  rawReferences: {
    status: "ok" | "error" | "not_checked";
    referenced: number;
    valid: number;
    absolute: number;
    escape: number;
    outsideRoot: number;
    missing: number;
  };
  issues: DoctorIssue[];
};

const emptyDatabase: DoctorResult["database"] = {
  quickCheck: "not_checked",
  foreignKeyCheck: "not_checked",
  foreignKeyViolations: 0,
};
const emptyRawReferences: DoctorResult["rawReferences"] = {
  status: "not_checked",
  referenced: 0,
  valid: 0,
  absolute: 0,
  escape: 0,
  outsideRoot: 0,
  missing: 0,
};

export function runDoctor(databasePath: string, rawRoot: string): DoctorResult {
  let db: Database.Database;
  try {
    db = openDatabase(databasePath, true);
  } catch {
    return resultWith(
      [{ severity: "error", code: "database_unavailable", message: "database could not be inspected" }],
      { quickCheck: "error", foreignKeyCheck: "not_checked", foreignKeyViolations: 0 },
    );
  }

  try {
    return inspectDoctor(db, rawRoot);
  } finally {
    db.close();
  }
}

export function inspectDoctor(db: Database.Database, rawRoot: string): DoctorResult {
  const database = { ...emptyDatabase };
  const issues: DoctorIssue[] = [];
  inspectDatabase(db, database, issues);
  const institutions = inspectInstitutions(db, issues);
  const rawReferences = inspectRawReferences(db, rawRoot, issues);
  return resultWith(issues, database, institutions, rawReferences);
}

export function renderDoctor(result: DoctorResult): string {
  const lines = [
    `Doctor status: ${result.status.toUpperCase()}`,
    `Database: quick_check=${result.database.quickCheck}, foreign_key_check=${result.database.foreignKeyCheck}, violations=${result.database.foreignKeyViolations}`,
    `Raw references: referenced=${result.rawReferences.referenced}, valid=${result.rawReferences.valid}, errors=${rawErrorCount(result.rawReferences)}`,
    "Institutions:",
  ];
  if (!result.institutions.length) lines.push("- none");
  for (const institution of result.institutions) {
    lines.push(`- ${institution.id}: ${institution.state} (${institution.enabled ? "enabled" : "disabled"}, ${institution.status})`);
  }
  lines.push("Issues:");
  if (!result.issues.length) lines.push("- none");
  for (const issue of result.issues) {
    const subject = issue.institutionId ? ` [${issue.institutionId}]` : "";
    const count = issue.count === undefined ? "" : ` (${issue.count})`;
    lines.push(`- ${issue.severity.toUpperCase()} ${issue.code}${subject}: ${issue.message}${count}`);
  }
  return `${lines.join("\n")}\n`;
}

function inspectDatabase(
  db: Database.Database,
  database: DoctorResult["database"],
  issues: DoctorIssue[],
): void {
  try {
    const rows = db.pragma("quick_check") as Array<{ quick_check: string }>;
    database.quickCheck = rows.length === 1 && rows[0].quick_check === "ok" ? "ok" : "error";
    if (database.quickCheck === "error") {
      issues.push({ severity: "error", code: "database_quick_check_failed", message: "database consistency check failed" });
    }
  } catch {
    database.quickCheck = "error";
    issues.push({ severity: "error", code: "database_quick_check_failed", message: "database consistency check failed" });
  }

  try {
    const violations = db.pragma("foreign_key_check") as unknown[];
    database.foreignKeyViolations = violations.length;
    database.foreignKeyCheck = violations.length ? "error" : "ok";
    if (violations.length) {
      issues.push({
        severity: "error",
        code: "database_foreign_key_violation",
        message: "database has foreign key violations",
        count: violations.length,
      });
    }
  } catch {
    database.foreignKeyCheck = "error";
    issues.push({ severity: "error", code: "database_foreign_key_check_failed", message: "foreign key check failed" });
  }
}

function inspectInstitutions(db: Database.Database, issues: DoctorIssue[]): InstitutionDiagnostic[] {
  let rows: Array<{ id: string; enabled: number; lastAttemptedAt: string | null; lastSyncedAt: string | null }>;
  try {
    rows = db.prepare(`
      SELECT id, enabled, last_attempted_at lastAttemptedAt, last_synced_at lastSyncedAt
      FROM institutions
      ORDER BY id
    `).all() as typeof rows;
  } catch {
    issues.push({ severity: "error", code: "institution_check_failed", message: "institutions could not be inspected" });
    return [];
  }
  if (!rows.length) {
    issues.push({ severity: "warning", code: "no_institutions", message: "no institutions are configured" });
  }
  return rows.map((row) => {
    const state = institutionState(row.lastAttemptedAt, row.lastSyncedAt);
    const enabled = row.enabled === 1;
    const status: DoctorSeverity = state === "synced"
      ? "healthy"
      : state === "never_attempted" || !enabled ? "warning" : "error";
    if (state === "never_attempted") {
      issues.push({ severity: "warning", code: state, message: "institution has never been attempted", institutionId: row.id });
    } else if (state === "never_synced") {
      issues.push({ severity: status === "error" ? "error" : "warning", code: state, message: "institution has no successful sync", institutionId: row.id });
    } else if (state === "latest_attempt_failed") {
      issues.push({ severity: status === "error" ? "error" : "warning", code: state, message: "latest institution attempt did not succeed", institutionId: row.id });
    } else if (state === "invalid_timestamp") {
      issues.push({ severity: status === "error" ? "error" : "warning", code: state, message: "institution timestamps are invalid", institutionId: row.id });
    }
    return {
      id: row.id,
      enabled,
      lastAttemptedAt: state === "invalid_timestamp" ? null : row.lastAttemptedAt,
      lastSyncedAt: state === "invalid_timestamp" ? null : row.lastSyncedAt,
      state,
      status,
    };
  });
}

function institutionState(attempted: string | null, synced: string | null): InstitutionState {
  const attemptedTime = attempted === null ? null : Date.parse(attempted);
  const syncedTime = synced === null ? null : Date.parse(synced);
  if ((attemptedTime !== null && Number.isNaN(attemptedTime)) || (syncedTime !== null && Number.isNaN(syncedTime))) {
    return "invalid_timestamp";
  }
  if (attempted === null && synced === null) return "never_attempted";
  if (synced === null) return "never_synced";
  if (attemptedTime !== null && attemptedTime > syncedTime!) return "latest_attempt_failed";
  return "synced";
}

function inspectRawReferences(
  db: Database.Database,
  rawRoot: string,
  issues: DoctorIssue[],
): DoctorResult["rawReferences"] {
  let rows: Array<{ rawRef: string }>;
  try {
    rows = db.prepare(`
      SELECT raw_ref rawRef FROM balance_snapshots
      UNION SELECT raw_ref rawRef FROM transactions
      UNION SELECT raw_ref rawRef FROM positions
      UNION SELECT raw_ref rawRef FROM prices WHERE raw_ref IS NOT NULL
      ORDER BY rawRef
    `).all() as Array<{ rawRef: string }>;
  } catch {
    issues.push({ severity: "error", code: "raw_reference_check_failed", message: "raw references could not be inspected" });
    return { ...emptyRawReferences, status: "error" };
  }

  const result: DoctorResult["rawReferences"] = { ...emptyRawReferences, status: "ok", referenced: rows.length };
  const resolvedRoot = path.resolve(rawRoot);
  const canonicalRoot = realpathOrResolved(resolvedRoot);
  for (const { rawRef } of rows) {
    if (typeof rawRef !== "string" || path.isAbsolute(rawRef)) {
      result.absolute += 1;
      continue;
    }
    const candidate = path.resolve(resolvedRoot, rawRef);
    if (isOutside(resolvedRoot, candidate)) {
      result.escape += 1;
      continue;
    }
    let canonicalCandidate: string;
    try {
      canonicalCandidate = fs.realpathSync(candidate);
    } catch {
      result.missing += 1;
      continue;
    }
    if (isOutside(canonicalRoot, canonicalCandidate)) {
      result.outsideRoot += 1;
      continue;
    }
    try {
      if (!fs.statSync(canonicalCandidate).isFile()) {
        result.missing += 1;
        continue;
      }
    } catch {
      result.missing += 1;
      continue;
    }
    result.valid += 1;
  }

  for (const [code, count, message] of [
    ["raw_reference_absolute", result.absolute, "raw references include absolute paths"],
    ["raw_reference_escape", result.escape, "raw references escape the raw root"],
    ["raw_reference_outside_root", result.outsideRoot, "raw references resolve outside the raw root"],
    ["raw_reference_missing", result.missing, "raw reference files are missing"],
  ] as const) {
    if (count) issues.push({ severity: "error", code, message, count });
  }
  if (rawErrorCount(result)) result.status = "error";
  return result;
}

function realpathOrResolved(value: string): string {
  try {
    return fs.realpathSync(value);
  } catch {
    return value;
  }
}

function isOutside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

function rawErrorCount(raw: DoctorResult["rawReferences"]): number {
  return raw.absolute + raw.escape + raw.outsideRoot + raw.missing;
}

function resultWith(
  issues: DoctorIssue[],
  database: DoctorResult["database"] = { ...emptyDatabase },
  institutions: InstitutionDiagnostic[] = [],
  rawReferences: DoctorResult["rawReferences"] = { ...emptyRawReferences },
): DoctorResult {
  const status: DoctorSeverity = issues.some((issue) => issue.severity === "error")
    ? "error"
    : issues.some((issue) => issue.severity === "warning") ? "warning" : "healthy";
  return { status, database, institutions, rawReferences, issues };
}
