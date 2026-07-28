import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { currentTokyoMonth, renderMonthlyReport, validateYearMonth } from "../src/report.js";
import { openDatabase } from "../src/store/db.js";
import { Repository } from "../src/store/repository.js";

const root = path.resolve(import.meta.dirname, "..");
const provenance = { sourceConnector: "report-fixture", fetchedAt: "2026-03-01T00:00:00Z", rawRef: "fixture/report.json" };

function seed(repository: Repository, db: ReturnType<typeof openDatabase>): void {
  repository.upsertInstitution("report-fixture", "Report Fixture", "manual-import");
  for (const currency of ["JPY", "USD", "EUR"]) {
    repository.upsertAccount(`report:${currency}`, "report-fixture", `${currency} Account`, "bank", currency);
  }
  const add = (currency: string, amount: number, content: string, category: string, date = "2026-02-10") => repository.upsertTransaction({
    accountId: `report:${currency}`, date, amount, content, currency, categoryLarge: category, ...provenance,
  });
  add("JPY", 1_000, "Salary", "Income");
  add("JPY", -300, "Food", "Food");
  add("JPY", -400, "Rent", "Rent");
  const candidate = add("JPY", -40, "Candidate transfer", "Transfer");
  const rejected = add("JPY", 50, "Rejected transfer", "Transfer");
  const confirmedOutgoing = add("JPY", -200, "Confirmed outgoing", "Confirmed");
  const confirmedIncoming = add("JPY", 200, "Confirmed incoming", "Confirmed");
  add("USD", 10_000, "USD income", "Income");
  add("USD", -2_500, "USD food", "Food");
  add("EUR", -500, "EUR fee", "Fees");
  db.prepare("UPDATE transactions SET transfer_state = 'candidate' WHERE id = ?").run(candidate);
  db.prepare("UPDATE transactions SET transfer_state = 'rejected' WHERE id = ?").run(rejected);
  db.prepare("UPDATE transactions SET transfer_state = 'confirmed' WHERE id IN (?, ?)").run(confirmedOutgoing, confirmedIncoming);
  db.exec(`
    INSERT INTO monthly_summaries
      (id, year_month, currency, total_income, total_expense, savings_rate, created_at)
    VALUES
      (101, '2026-02', 'JPY', 1, -1, 0, '2026-02-01T00:00:00.000Z'),
      (102, '2026-02', 'USD', 10000, -2500, 0.75, NULL),
      (103, '2026-02', 'GBP', 1, 0, 1, '2026-02-03T00:00:00.000Z'),
      (104, '2026-01', 'JPY', 9, -4, 0.5, '2026-01-31T00:00:00.000Z');
  `);
}

function invoke(args: string[], databasePath: string, exportDir: string) {
  return spawnSync("npx", ["tsx", "src/cli.ts", ...args], {
    cwd: root,
    env: { ...process.env, ALH_DB: databasePath, ALH_EXPORT_DIR: exportDir },
    encoding: "utf8",
  });
}

test("monthly rebuild is currency-safe, transfer-aware, strongly idempotent, and removes stale currencies", () => {
  const db = openDatabase(); const repository = new Repository(db);
  try {
    seed(repository, db);
    const first = repository.rebuildMonthlySummaries("2026-02", new Date("2026-03-01T01:02:03.000Z"));
    assert.deepEqual(first.summaries, [
      { yearMonth: "2026-02", currency: "EUR", totalIncome: 0, totalExpense: -500, balance: -500, savingsRate: null, createdAt: "2026-03-01T01:02:03.000Z" },
      { yearMonth: "2026-02", currency: "JPY", totalIncome: 1_050, totalExpense: -740, balance: 310, savingsRate: 310 / 1_050, createdAt: "2026-03-01T01:02:03.000Z" },
      { yearMonth: "2026-02", currency: "USD", totalIncome: 10_000, totalExpense: -2_500, balance: 7_500, savingsRate: 0.75, createdAt: null },
    ]);
    assert.deepEqual(first.categories, [
      { currency: "EUR", category: "Fees", amount: -500 },
      { currency: "JPY", category: "Rent", amount: -400 },
      { currency: "JPY", category: "Food", amount: -300 },
      { currency: "JPY", category: "Transfer", amount: -40 },
      { currency: "USD", category: "Food", amount: -2_500 },
    ]);
    assert.deepEqual(db.prepare("SELECT currency, id, created_at FROM monthly_summaries WHERE year_month = '2026-02' ORDER BY currency").all(), [
      { currency: "EUR", id: 105, created_at: "2026-03-01T01:02:03.000Z" },
      { currency: "JPY", id: 101, created_at: "2026-03-01T01:02:03.000Z" },
      { currency: "USD", id: 102, created_at: null },
    ]);
    assert.equal((db.prepare("SELECT COUNT(*) count FROM monthly_summaries WHERE year_month = '2026-02' AND currency = 'GBP'").get() as { count: number }).count, 0);
    assert.deepEqual(db.prepare("SELECT * FROM monthly_summaries WHERE year_month = '2026-01'").get(), {
      id: 104, year_month: "2026-01", currency: "JPY", total_income: 9, total_expense: -4,
      savings_rate: 0.5, created_at: "2026-01-31T00:00:00.000Z",
    });
    const beforeRepeat = db.prepare("SELECT * FROM monthly_summaries ORDER BY year_month, currency").all();
    assert.deepEqual(repository.rebuildMonthlySummaries("2026-02", new Date("2026-03-02T00:00:00.000Z")), first);
    assert.deepEqual(db.prepare("SELECT * FROM monthly_summaries ORDER BY year_month, currency").all(), beforeRepeat);
  } finally {
    db.close();
  }
});

test("monthly rebuild rolls back stale deletion and inserts when a later update fails", () => {
  const db = openDatabase(); const repository = new Repository(db);
  try {
    seed(repository, db);
    const before = db.prepare("SELECT * FROM monthly_summaries ORDER BY id").all();
    db.exec(`
      CREATE TRIGGER reject_monthly_update
      BEFORE UPDATE OF total_income ON monthly_summaries
      WHEN OLD.year_month = '2026-02' AND OLD.currency = 'JPY'
      BEGIN SELECT RAISE(ABORT, 'synthetic monthly failure'); END;
    `);
    assert.throws(() => repository.rebuildMonthlySummaries("2026-02"), /synthetic monthly failure/);
    assert.deepEqual(db.prepare("SELECT * FROM monthly_summaries ORDER BY id").all(), before);
  } finally {
    db.close();
  }
});

test("expense categories use spending magnitude then category as a deterministic tie-break", () => {
  const db = openDatabase(); const repository = new Repository(db);
  try {
    repository.upsertInstitution("report-fixture", "Report Fixture", "manual-import");
    repository.upsertAccount("report:JPY", "report-fixture", "JPY Account", "bank", "JPY");
    for (const [content, amount, category] of [
      ["Smaller", -100, "Zebra"],
      ["Same B", -200, "Beta"],
      ["Same A", -200, "Alpha"],
    ] as const) {
      repository.upsertTransaction({
        accountId: "report:JPY", date: "2026-02-10", amount, content,
        currency: "JPY", categoryLarge: category, ...provenance,
      });
    }

    assert.deepEqual(repository.rebuildMonthlySummaries("2026-02").categories, [
      { currency: "JPY", category: "Alpha", amount: -200 },
      { currency: "JPY", category: "Beta", amount: -200 },
      { currency: "JPY", category: "Zebra", amount: -100 },
    ]);
  } finally {
    db.close();
  }
});

test("report month validation, Tokyo default, and Markdown make empty and zero-income meanings explicit", () => {
  assert.equal(currentTokyoMonth(new Date("2026-07-31T14:59:59.000Z")), "2026-07");
  assert.equal(currentTokyoMonth(new Date("2026-07-31T15:00:00.000Z")), "2026-08");
  for (const value of ["2026-2", "2026-00", "2026-13", "not-a-month"]) {
    assert.throws(() => validateYearMonth(value), /YYYY-MM/);
  }
  assert.equal(validateYearMonth("2026-02"), "2026-02");
  assert.match(renderMonthlyReport({ month: "2026-02", summaries: [], categories: [] }), /集計対象の取引はありません/);
  const zeroIncome = renderMonthlyReport({
    month: "2026-02",
    summaries: [{ yearMonth: "2026-02", currency: "EUR", totalIncome: 0, totalExpense: -500, balance: -500, savingsRate: null, createdAt: "2026-03-01T00:00:00Z" }],
    categories: [{ currency: "EUR", category: "Fees|Other", amount: -500 }],
  });
  assert.match(zeroIncome, /算出不可（収入が0以下）/);
  assert.match(zeroIncome, /Fees\\\|Other/);
  assert.match(zeroIncome, /EUR -5\.00/);
});

test("alh report emits Markdown or structured JSON and refreshes monthly exports", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-report-cli-"));
  const databasePath = path.join(directory, "store.db");
  const exportDir = path.join(directory, "exports");
  const db = openDatabase(databasePath); const repository = new Repository(db);
  seed(repository, db);
  const month = currentTokyoMonth();
  repository.upsertTransaction({
    accountId: "report:JPY", date: `${month}-01`, amount: 777, content: "Current month income",
    currency: "JPY", categoryLarge: "Income", ...provenance,
  });
  db.close();
  try {
    const json = invoke(["report", "--month", "2026-02", "--json"], databasePath, exportDir);
    assert.equal(json.status, 0, json.stderr);
    const payload = JSON.parse(json.stdout);
    assert.equal(payload.command, "report");
    assert.equal(payload.month, "2026-02");
    assert.deepEqual(payload.summaries.map((summary: Record<string, unknown>) => summary.currency), ["EUR", "JPY", "USD"]);
    assert.deepEqual(payload.categories.map((category: Record<string, unknown>) => `${category.currency}/${category.category}`), ["EUR/Fees", "JPY/Rent", "JPY/Food", "JPY/Transfer", "USD/Food"]);
    assert.equal(payload.exports.length, 2);
    const exported = JSON.parse(fs.readFileSync(path.join(exportDir, "monthly_summaries.json"), "utf8"));
    const stored = openDatabase(databasePath, true);
    try {
      assert.deepEqual(exported, stored.prepare("SELECT id, year_month, currency, total_income, total_expense, savings_rate, created_at FROM monthly_summaries ORDER BY year_month, currency").all());
    } finally {
      stored.close();
    }
    assert.match(fs.readFileSync(path.join(exportDir, "monthly_summaries.csv"), "utf8"), /^id,year_month,currency,total_income,total_expense,savings_rate,created_at\r\n/);

    const markdown = invoke(["report", "--month", "2026-02"], databasePath, exportDir);
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.match(markdown.stdout, /^# 月次レポート 2026-02/);
    assert.match(markdown.stdout, /## JPY/);
    assert.match(markdown.stdout, /JPY -740/);

    const defaultMonth = invoke(["report", "--json"], databasePath, exportDir);
    assert.equal(defaultMonth.status, 0, defaultMonth.stderr);
    assert.equal(JSON.parse(defaultMonth.stdout).month, month);

    const empty = invoke(["report", "--month", "2030-01", "--json"], databasePath, exportDir);
    assert.equal(empty.status, 0, empty.stderr);
    assert.deepEqual(JSON.parse(empty.stdout).summaries, []);
    assert.deepEqual(JSON.parse(empty.stdout).categories, []);

    const invalid = invoke(["report", "--month", "2026-13", "--json"], databasePath, exportDir);
    assert.notEqual(invalid.status, 0);
    assert.match(JSON.parse(invalid.stderr).error, /YYYY-MM/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("alh report returns non-zero and no success payload when export generation fails", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-report-export-failure-"));
  const databasePath = path.join(directory, "store.db");
  const exportDir = path.join(directory, "exports");
  const db = openDatabase(databasePath); const repository = new Repository(db);
  seed(repository, db);
  db.close();
  fs.mkdirSync(exportDir);
  fs.mkdirSync(path.join(exportDir, "monthly_summaries.csv"));
  try {
    const failed = invoke(["report", "--month", "2026-02", "--json"], databasePath, exportDir);
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stdout, "");
    assert.equal(typeof JSON.parse(failed.stderr).error, "string");
    assert.deepEqual(fs.readdirSync(exportDir).filter((file) => file.endsWith(".tmp")), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
