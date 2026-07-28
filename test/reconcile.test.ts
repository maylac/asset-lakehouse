import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import {
  captureMfReference,
  renderReconciliation,
  runPilotReconciliation,
} from "../src/reconcile.js";
import { openDatabase } from "../src/store/db.js";

const root = path.resolve(import.meta.dirname, "..");
const tsx = path.join(root, "node_modules", ".bin", "tsx");
const NOW = new Date("2026-07-13T03:00:00.000Z");
const FROM = "2026-06-08";
const TO = "2026-07-10";

type Asset = { assetType: string; name: string };
type Group = { id: string; currency: "JPY"; targetAccountIds: string[]; referenceAssets: Asset[] };
type FixtureOptions = {
  holidays?: string[];
  groups?: Group[];
  excludedAssets?: Asset[];
  accounts?: Array<{ id: string; currency: string }>;
  referenceAmount?: (date: string, asset: Asset) => number | bigint;
  targetAmount?: (date: string, accountId: string) => number | bigint;
  omitReference?: (date: string, asset: Asset) => boolean;
  omitTarget?: (date: string, accountId: string) => boolean;
  duplicateReference?: boolean;
  rawReferenceMissing?: boolean;
};

type Fixture = {
  directory: string;
  databasePath: string;
  rawRoot: string;
  exportDir: string;
  referencePath: string;
  contractPath: string;
  contract: Record<string, unknown>;
  contractSha256: string;
  dates: string[];
};

function sha256(bytes: Buffer | string): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function fileHash(file: string): string {
  return sha256(fs.readFileSync(file));
}

function dates(from = FROM, to = TO, holidays: string[] = []): string[] {
  const excluded = new Set(holidays);
  const result: string[] = [];
  for (let cursor = new Date(`${from}T00:00:00Z`); cursor.toISOString().slice(0, 10) <= to; cursor = new Date(cursor.getTime() + 86_400_000)) {
    const date = cursor.toISOString().slice(0, 10);
    if (cursor.getUTCDay() !== 0 && cursor.getUTCDay() !== 6 && !excluded.has(date)) result.push(date);
  }
  return result;
}

function writeContract(fixture: Fixture, value: Record<string, unknown>): void {
  const body = `${JSON.stringify(value, null, 2)}\n`;
  fs.writeFileSync(fixture.contractPath, body, { mode: 0o600 });
  fixture.contract = value;
  fixture.contractSha256 = sha256(body);
}

function makeFixture(options: FixtureOptions = {}): Fixture {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-reconcile-"));
  const databasePath = path.join(directory, "store.db");
  const rawRoot = path.join(directory, "raw");
  const exportDir = path.join(directory, "exports");
  const contractPath = path.join(directory, "contract.json");
  const holidays = options.holidays ?? [];
  const expectedDates = dates(FROM, TO, holidays);
  const groups = options.groups ?? [
    { id: "cash", currency: "JPY", targetAccountIds: ["sbi:cash"], referenceAssets: [{ assetType: "預金", name: "SBI現金" }] },
    { id: "stock", currency: "JPY", targetAccountIds: ["sbi:stock"], referenceAssets: [{ assetType: "投資", name: "SBI株式" }] },
  ];
  const accounts = options.accounts ?? [
    { id: "sbi:cash", currency: "JPY" },
    { id: "sbi:stock", currency: "JPY" },
  ];
  const excludedAssets = options.excludedAssets ?? [];
  const assets = [...groups.flatMap((group) => group.referenceAssets), ...excludedAssets];
  const referenceSource = path.join(directory, "reference-source.db");
  const reference = new Database(referenceSource);
  reference.exec("CREATE TABLE assets(date TEXT NOT NULL, asset_type TEXT NOT NULL, name TEXT NOT NULL, amount INTEGER NOT NULL)");
  const insertAsset = reference.prepare("INSERT INTO assets(date,asset_type,name,amount) VALUES (?,?,?,?)");
  for (const date of expectedDates) {
    for (const asset of assets) {
      if (options.omitReference?.(date, asset)) continue;
      const amount = options.referenceAmount?.(date, asset) ?? (asset.name.includes("現金") ? 100 : 200);
      insertAsset.run(date, asset.assetType, asset.name, amount);
    }
  }
  if (options.duplicateReference) {
    const asset = assets[0];
    insertAsset.run(expectedDates[0], asset.assetType, asset.name, 100);
  }
  reference.close();
  const referenceBytes = fs.readFileSync(referenceSource);
  const referenceSha = sha256(referenceBytes);
  const rawRef = `mf-reconcile/2026-07-13/${referenceSha}.db`;
  const referencePath = path.join(rawRoot, ...rawRef.split("/"));
  fs.mkdirSync(path.dirname(referencePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(referencePath, referenceBytes, { mode: 0o600 });

  const target = openDatabase(databasePath);
  target.pragma("wal_autocheckpoint = 0");
  target.prepare(`
    INSERT INTO institutions (id,name,connector_type,enabled,last_attempted_at,last_synced_at)
    VALUES ('sbi-securities','SBI Securities','manual-import',1,?,?)
  `).run("2026-07-13T01:00:00.000Z", "2026-07-13T01:00:00.000Z");
  const insertAccount = target.prepare("INSERT INTO accounts(id,institution_id,name,account_type,currency) VALUES (?,'sbi-securities',?,'securities',?)");
  for (const account of accounts) insertAccount.run(account.id, account.id, account.currency);
  const insertBalance = target.prepare(`
    INSERT INTO balance_snapshots(account_id,date,amount,source_connector,fetched_at,raw_ref)
    VALUES (?,?,?,'sbi-securities','2026-07-13T01:00:00.000Z',?)
  `);
  for (const date of expectedDates) {
    for (const account of accounts.filter((value) => value.currency === "JPY")) {
      if (options.omitTarget?.(date, account.id)) continue;
      const amount = options.targetAmount?.(date, account.id) ?? (account.id.includes("cash") ? 100 : 200);
      insertBalance.run(account.id, date, amount, options.rawReferenceMissing ? "missing/reference.db" : rawRef);
    }
  }
  target.close();

  const contract = {
    schemaVersion: 1,
    scopeKind: "pilot",
    scopeId: "sbi-jpy-pilot",
    targetInstitutionId: "sbi-securities",
    window: { from: FROM, to: TO, holidays },
    reference: { rawRef, sha256: referenceSha },
    excludedReferenceAssets: excludedAssets,
    groups,
  };
  const fixture = {
    directory, databasePath, rawRoot, exportDir, referencePath, contractPath,
    contract, contractSha256: "", dates: expectedDates,
  };
  writeContract(fixture, contract);
  return fixture;
}

function run(fixture: Fixture) {
  return runPilotReconciliation({
    databasePath: fixture.databasePath,
    rawRoot: fixture.rawRoot,
    contractPath: fixture.contractPath,
    contractSha256: fixture.contractSha256,
    now: NOW,
  });
}

function cleanup(fixture: Fixture): void {
  fs.rmSync(fixture.directory, { recursive: true, force: true });
}

test("capture-mf creates a standalone WAL-consistent content-addressed reference without changing source main/WAL", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-capture-mf-"));
  const sourcePath = path.join(directory, "source.db");
  const rawRoot = path.join(directory, "raw");
  const source = new Database(sourcePath);
  source.pragma("journal_mode = WAL");
  source.pragma("wal_autocheckpoint = 0");
  source.exec("CREATE TABLE assets(date TEXT,asset_type TEXT,name TEXT,amount INTEGER)");
  source.prepare("INSERT INTO assets VALUES (?,?,?,?)").run("2026-07-10", "投資", "SBI株式", 321);
  const walPath = `${sourcePath}-wal`;
  const beforeMain = fileHash(sourcePath);
  const beforeWal = fileHash(walPath);
  try {
    const result = captureMfReference(sourcePath, rawRoot, NOW);
    assert.deepEqual(result, {
      status: "completed", captureDate: "2026-07-13", sha256: result.sha256,
      rows: 1, minDate: "2026-07-10", maxDate: "2026-07-10", quickCheck: "ok",
    });
    const published = path.join(rawRoot, "mf-reconcile", result.captureDate, `${result.sha256}.db`);
    assert.equal(fs.statSync(published).mode & 0o777, 0o600);
    assert.equal(fileHash(published), result.sha256);
    assert.equal(fs.existsSync(`${published}-wal`), false);
    assert.equal(fs.existsSync(`${published}-shm`), false);
    assert.equal(fileHash(sourcePath), beforeMain);
    assert.equal(fileHash(walPath), beforeWal);
    assert.equal((new Database(published, { readonly: true })).prepare("SELECT amount FROM assets").pluck().get(), 321);
    assert.deepEqual(captureMfReference(sourcePath, rawRoot, NOW), result);
    assert.throws(() => captureMfReference(sourcePath, rawRoot, NOW, {
      afterPublicationPinned: () => {
        const replacement = `${published}.replacement`;
        fs.writeFileSync(replacement, fs.readFileSync(published), { mode: 0o600 });
        fs.renameSync(replacement, published);
      },
    }));
    const emptyPath = path.join(directory, "empty.db");
    const empty = new Database(emptyPath);
    empty.exec("CREATE TABLE assets(date TEXT,asset_type TEXT,name TEXT,amount INTEGER)");
    empty.close();
    assert.throws(() => captureMfReference(emptyPath, rawRoot, NOW));
  } finally {
    source.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("complete pilot coverage with a terminal three-day zero streak passes while Phase 4 remains blocked", () => {
  const fixture = makeFixture({
    targetAmount: (date, account) => date === FROM && account === "sbi:cash" ? 101 : account.includes("cash") ? 100 : 200,
  });
  try {
    const beforeTarget = fileHash(fixture.databasePath);
    const beforeReference = fileHash(fixture.referencePath);
    const result = run(fixture);
    assert.equal(result.status, "healthy");
    assert.equal(result.verdict, "pilot_scope_pass");
    assert.equal(result.phase4Eligible, false);
    assert.equal(result.contractSha256, fixture.contractSha256);
    assert.equal(result.coverage.expectedDates, fixture.dates.length);
    assert.equal(result.coverage.completeDates, fixture.dates.length);
    assert.equal(result.coverage.mismatchDates, 1);
    assert.ok(result.coverage.terminalZeroStreak >= 3);
    assert.equal(result.doctor?.status, "healthy");
    assert.equal(fileHash(fixture.databasePath), beforeTarget);
    assert.equal(fileHash(fixture.referencePath), beforeReference);
    assert.match(renderReconciliation(result), /Phase 4 eligible: false/);
  } finally { cleanup(fixture); }
});

test("target reads include committed WAL state, exclude uncommitted state, and leave main/WAL unchanged", () => {
  const fixture = makeFixture();
  const writer = new Database(fixture.databasePath);
  writer.pragma("journal_mode = WAL");
  writer.pragma("wal_autocheckpoint = 0");
  const update = writer.prepare("UPDATE balance_snapshots SET amount = amount + 1 WHERE account_id = 'sbi:cash' AND date = ?");
  try {
    writer.exec("BEGIN");
    update.run(TO);
    assert.equal(run(fixture).status, "healthy");
    writer.exec("ROLLBACK");
    update.run(TO);
    const walPath = `${fixture.databasePath}-wal`;
    const beforeMain = fileHash(fixture.databasePath);
    const beforeWal = fileHash(walPath);
    const committed = run(fixture);
    assert.equal(committed.status, "error");
    assert.equal(committed.dates.at(-1)?.status, "mismatch");
    assert.equal(fileHash(fixture.databasePath), beforeMain);
    assert.equal(fileHash(walPath), beforeWal);
  } finally {
    writer.close();
    cleanup(fixture);
  }
});

test("partial member data, a missing latest date, and cross-group compensation cannot pass", async (t) => {
  await t.test("partial members whose remaining sums match are insufficient", () => {
    const groups = [{
      id: "combined",
      currency: "JPY" as const,
      targetAccountIds: ["sbi:cash", "sbi:stock"],
      referenceAssets: [{ assetType: "預金", name: "SBI現金" }, { assetType: "投資", name: "SBI株式" }],
    }];
    const fixture = makeFixture({
      groups,
      omitTarget: (date, account) => date === TO && account === "sbi:stock",
      omitReference: (date, asset) => date === TO && asset.name === "SBI株式",
    });
    try {
      const result = run(fixture);
      assert.equal(result.verdict, "insufficient");
      assert.equal(result.dates.at(-1)?.status, "insufficient");
    } finally { cleanup(fixture); }
  });

  await t.test("the explicit window is not shrunk when the latest row is absent", () => {
    const fixture = makeFixture({ omitTarget: (date, account) => date === TO && account === "sbi:cash" });
    try {
      const result = run(fixture);
      assert.equal(result.coverage.expectedDates, fixture.dates.length);
      assert.equal(result.coverage.insufficientDates, 1);
      assert.equal(result.verdict, "insufficient");
    } finally { cleanup(fixture); }
  });

  await t.test("opposite group differences do not compensate", () => {
    const fixture = makeFixture({
      targetAmount: (date, account) => date === TO ? (account === "sbi:cash" ? 110 : 190) : account.includes("cash") ? 100 : 200,
    });
    try {
      const result = run(fixture);
      assert.equal(result.verdict, "mismatch");
      assert.equal(result.dates.at(-1)?.status, "mismatch");
      assert.equal(result.coverage.terminalZeroStreak, 0);
    } finally { cleanup(fixture); }
  });
});

test("calendar and streak gates use the pinned holidays and exact terminal business dates", async (t) => {
  await t.test("a pinned holiday is not an expected date", () => {
    const holiday = "2026-07-10";
    const fixture = makeFixture({ holidays: [holiday] });
    try {
      const result = run(fixture);
      assert.equal(result.status, "healthy");
      assert.equal(result.dates.some((row) => row.date === holiday), false);
    } finally { cleanup(fixture); }
  });

  await t.test("only two terminal zero dates do not pass", () => {
    const fixture = makeFixture({
      targetAmount: (date, account) => date === "2026-07-08" && account === "sbi:cash" ? 101 : account.includes("cash") ? 100 : 200,
    });
    try {
      const result = run(fixture);
      assert.equal(result.status, "error");
      assert.equal(result.coverage.terminalZeroStreak, 2);
      assert.equal(result.verdict, "mismatch");
    } finally { cleanup(fixture); }
  });

  await t.test("today, short windows, and empty business windows are rejected", () => {
    const fixture = makeFixture();
    try {
      for (const window of [
        { from: FROM, to: "2026-07-13", holidays: [] },
        { from: "2026-07-01", to: TO, holidays: [] },
        { from: FROM, to: TO, holidays: fixture.dates },
        { from: FROM, to: TO, holidays: ["2026-06-13"] },
        { from: FROM, to: TO, holidays: ["2026-06-09", "2026-06-08"] },
      ]) {
        writeContract(fixture, { ...fixture.contract, window });
        const result = run(fixture);
        assert.equal(result.status, "error");
        assert.equal(result.issues[0].code, "reconciliation_contract_invalid");
      }
    } finally { cleanup(fixture); }
  });
});

test("external contract and reference pins reject unknown fields, global scope, symlinks, hashes, sidecars, and replacements", async (t) => {
  await t.test("contract digest, strict schema, global scope, and contract symlink fail closed", () => {
    const fixture = makeFixture();
    try {
      const original = fixture.contract as { reference: { rawRef: string; sha256: string } } & Record<string, unknown>;
      assert.equal(runPilotReconciliation({
        databasePath: fixture.databasePath, rawRoot: fixture.rawRoot, contractPath: fixture.contractPath,
        contractSha256: "0".repeat(64), now: NOW,
      }).issues[0].code, "reconciliation_contract_hash_mismatch");
      writeContract(fixture, { ...original, unknown: true });
      assert.equal(run(fixture).issues[0].code, "reconciliation_contract_invalid");
      writeContract(fixture, {
        ...original,
        reference: { ...original.reference, rawRef: `mf-reconcile/9999-99-99/${original.reference.sha256}.db` },
      });
      assert.equal(run(fixture).issues[0].code, "reconciliation_contract_invalid");
      const global = { ...original, scopeKind: "global" };
      writeContract(fixture, global);
      assert.equal(run(fixture).issues[0].code, "reconciliation_global_unsupported");
      const real = `${fixture.contractPath}.real`;
      fs.renameSync(fixture.contractPath, real);
      fs.symlinkSync(real, fixture.contractPath);
      assert.equal(runPilotReconciliation({
        databasePath: fixture.databasePath, rawRoot: fixture.rawRoot, contractPath: fixture.contractPath,
        contractSha256: fixture.contractSha256, now: NOW,
      }).issues[0].code, "reconciliation_contract_invalid");
    } finally { cleanup(fixture); }
  });

  await t.test("reference digest, WAL sidecar, and reference symlink fail closed", () => {
    const fixture = makeFixture();
    try {
      fs.writeFileSync(fixture.referencePath, "changed", { mode: 0o600 });
      assert.equal(run(fixture).issues[0].code, "reconciliation_reference_hash_mismatch");
    } finally { cleanup(fixture); }

    const sidecar = makeFixture();
    try {
      fs.writeFileSync(`${sidecar.referencePath}-wal`, "malicious");
      assert.equal(run(sidecar).issues[0].code, "reconciliation_reference_sidecar");
    } finally { cleanup(sidecar); }

    const symlink = makeFixture();
    try {
      const real = `${symlink.referencePath}.real`;
      fs.renameSync(symlink.referencePath, real);
      fs.symlinkSync(real, symlink.referencePath);
      assert.equal(run(symlink).issues[0].code, "reconciliation_reference_invalid");
    } finally { cleanup(symlink); }
  });

  await t.test("a same-byte replacement after the initial pin is detected by inode revalidation", () => {
    const fixture = makeFixture();
    const result = runPilotReconciliation({
      databasePath: fixture.databasePath,
      rawRoot: fixture.rawRoot,
      contractPath: fixture.contractPath,
      contractSha256: fixture.contractSha256,
      now: NOW,
      testHooks: {
        afterReferencePinned: () => {
          const replacement = `${fixture.referencePath}.replacement`;
          fs.writeFileSync(replacement, fs.readFileSync(fixture.referencePath), { mode: 0o600 });
          fs.renameSync(replacement, fixture.referencePath);
        },
      },
    });
    assert.equal(result.status, "error");
    assert.equal(result.issues[0].code, "reconciliation_reference_changed");
    cleanup(fixture);
  });
});

test("mapping and integer validation reject overlap, unmapped identities, USD mappings, duplicates, and overflow", async (t) => {
  await t.test("explicit reference exclusions permit a full MF snapshot without expanding the SBI target scope", () => {
    const fixture = makeFixture({ excludedAssets: [{ assetType: "年金", name: "SBI外資産" }] });
    try {
      const result = run(fixture);
      assert.equal(result.status, "healthy");
      assert.equal(result.excludedReferenceAssetCount, 1);
      assert.doesNotMatch(JSON.stringify(result), /SBI外資産|年金/);
    } finally { cleanup(fixture); }
  });

  await t.test("overlapping and unmapped members fail exhaustive mapping", () => {
    const fixture = makeFixture();
    try {
      const original = fixture.contract as { groups: Group[] } & Record<string, unknown>;
      writeContract(fixture, {
        ...original,
        groups: [...original.groups, { id: "overlap", currency: "JPY", targetAccountIds: ["sbi:cash"], referenceAssets: [{ assetType: "投資", name: "SBI株式" }] }],
      });
      assert.equal(run(fixture).issues[0].code, "reconciliation_mapping_invalid");
      writeContract(fixture, { ...original, groups: [original.groups[0]] });
      assert.equal(run(fixture).issues[0].code, "reconciliation_mapping_invalid");
    } finally { cleanup(fixture); }
  });

  await t.test("a USD account cannot be mapped into the JPY pilot", () => {
    const fixture = makeFixture({ accounts: [
      { id: "sbi:cash", currency: "JPY" }, { id: "sbi:stock", currency: "JPY" }, { id: "sbi:usd", currency: "USD" },
    ] });
    try {
      assert.equal(run(fixture).status, "healthy");
      const contract = fixture.contract as { groups: Group[] } & Record<string, unknown>;
      writeContract(fixture, { ...contract, groups: contract.groups.map((group, index) => index ? group : { ...group, targetAccountIds: [...group.targetAccountIds, "sbi:usd"] }) });
      assert.equal(run(fixture).issues[0].code, "reconciliation_mapping_invalid");
    } finally { cleanup(fixture); }
  });

  await t.test("an unmapped JPY account in the scoped institution fails", () => {
    const fixture = makeFixture({ accounts: [
      { id: "sbi:cash", currency: "JPY" }, { id: "sbi:stock", currency: "JPY" }, { id: "sbi:extra", currency: "JPY" },
    ] });
    try { assert.equal(run(fixture).issues[0].code, "reconciliation_mapping_invalid"); } finally { cleanup(fixture); }
  });

  await t.test("an unknown account currency is invalid instead of silently outside the JPY pilot", () => {
    const fixture = makeFixture({ accounts: [
      { id: "sbi:cash", currency: "JPY" }, { id: "sbi:stock", currency: "JPY" }, { id: "sbi:unknown", currency: "jpy" },
    ] });
    try { assert.equal(run(fixture).issues[0].code, "reconciliation_data_invalid"); } finally { cleanup(fixture); }
  });

  await t.test("group currency and malformed contract assets are contract errors", () => {
    const fixture = makeFixture();
    try {
      const contract = fixture.contract as { groups: Group[] } & Record<string, unknown>;
      writeContract(fixture, {
        ...contract,
        groups: contract.groups.map((group, index) => index ? group : { ...group, currency: "USD" }),
      });
      assert.equal(run(fixture).issues[0].code, "reconciliation_contract_invalid");
      writeContract(fixture, {
        ...contract,
        groups: contract.groups.map((group, index) => index ? group : { ...group, referenceAssets: [{ assetType: " ", name: "x" }] }),
      });
      assert.equal(run(fixture).issues[0].code, "reconciliation_contract_invalid");
    } finally { cleanup(fixture); }
  });

  await t.test("duplicate reference rows and unsafe amounts are invalid", () => {
    const duplicate = makeFixture({ duplicateReference: true });
    try { assert.equal(run(duplicate).issues[0].code, "reconciliation_data_invalid"); } finally { cleanup(duplicate); }
    const unsafe = makeFixture({ referenceAmount: () => BigInt(Number.MAX_SAFE_INTEGER) + 1n });
    try { assert.equal(run(unsafe).issues[0].code, "reconciliation_data_invalid"); } finally { cleanup(unsafe); }
  });

  await t.test("group sum overflow is invalid instead of rounded", () => {
    const groups = [{
      id: "combined", currency: "JPY" as const, targetAccountIds: ["sbi:cash", "sbi:stock"],
      referenceAssets: [{ assetType: "預金", name: "SBI現金" }, { assetType: "投資", name: "SBI株式" }],
    }];
    const fixture = makeFixture({
      groups,
      targetAmount: (_date, account) => account === "sbi:cash" ? Number.MAX_SAFE_INTEGER : 1,
      referenceAmount: (_date, asset) => asset.name === "SBI現金" ? Number.MAX_SAFE_INTEGER : 1,
    });
    try { assert.equal(run(fixture).issues[0].code, "reconciliation_data_invalid"); } finally { cleanup(fixture); }
  });
});

test("target doctor errors block pass and CLI output remains secret-free under poison connector environment", () => {
  const unhealthy = makeFixture({ rawReferenceMissing: true });
  try {
    const result = run(unhealthy);
    assert.equal(result.status, "error");
    assert.equal(result.issues[0].code, "reconciliation_target_unhealthy");
    assert.equal(result.doctor?.rawReferences.status, "error");
  } finally { cleanup(unhealthy); }

  const fixture = makeFixture();
  try {
    const unsafeInstitution = new Database(fixture.databasePath);
    unsafeInstitution.prepare(`
      INSERT INTO institutions(id,name,connector_type,enabled)
      VALUES ('credential=must-not-emit','credential=must-not-emit','manual-import',0)
    `).run();
    unsafeInstitution.close();
    const invocation = spawnSync(tsx, [path.join(root, "src", "cli.ts"), "doctor", "--reconcile",
      "--contract", fixture.contractPath, "--contract-sha256", fixture.contractSha256, "--json"], {
      cwd: root,
      env: {
        ...process.env,
        ALH_DB: fixture.databasePath,
        ALH_RAW_DIR: fixture.rawRoot,
        ALH_EXPORT_DIR: fixture.exportDir,
        SBI_EXECUTIONS_CSV: "/credential=must-not-read",
        MF_PASSWORD: "password=must-not-read",
      },
      encoding: "utf8",
    });
    assert.equal(invocation.status, 0, invocation.stderr);
    const payload = JSON.parse(invocation.stdout);
    assert.equal(payload.verdict, "pilot_scope_pass");
    assert.equal(payload.phase4Eligible, false);
    assert.doesNotMatch(invocation.stdout, /credential=|password=|contract\.json|reference-source|sbi:cash|SBI株式|amount|diff/i);
    assert.equal(fs.existsSync(fixture.exportDir), false);
  } finally { cleanup(fixture); }
});
