import type { MonthlyReport } from "./store/repository.js";

export function validateYearMonth(value: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new Error("--month must be a valid month in YYYY-MM format");
  return value;
}

export function currentTokyoMonth(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  if (!year || !month) throw new Error("failed to resolve the current Asia/Tokyo month");
  return `${year}-${month}`;
}

export function renderMonthlyReport(report: MonthlyReport): string {
  const lines = [`# 月次レポート ${report.month}`];
  if (!report.summaries.length) {
    lines.push("", "この月に集計対象の取引はありません。");
    return `${lines.join("\n")}\n`;
  }

  for (const summary of report.summaries) {
    lines.push(
      "",
      `## ${summary.currency}`,
      "",
      `- 収入: ${formatMinorAmount(summary.totalIncome, summary.currency)}`,
      `- 支出: ${formatMinorAmount(summary.totalExpense, summary.currency)}`,
      `- 収支: ${formatMinorAmount(summary.balance, summary.currency)}`,
      `- 貯蓄率: ${summary.savingsRate === null ? "算出不可（収入が0以下）" : `${(summary.savingsRate * 100).toFixed(1)}%`}`,
      "",
      "### 支出カテゴリ",
      "",
    );
    const categories = report.categories.filter((category) => category.currency === summary.currency);
    if (!categories.length) {
      lines.push("支出はありません。");
      continue;
    }
    lines.push("| カテゴリ | 金額 |", "|---|---:|");
    for (const category of categories) {
      lines.push(`| ${escapeMarkdownCell(category.category)} | ${formatMinorAmount(category.amount, category.currency)} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function formatMinorAmount(amount: number, currency: string): string {
  let fractionDigits = 0;
  try {
    fractionDigits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 0;
  } catch {
    return `${currency} ${amount}`;
  }
  const scale = 10n ** BigInt(fractionDigits);
  const minor = BigInt(amount);
  const sign = minor < 0n ? "-" : "";
  const absolute = minor < 0n ? -minor : minor;
  const whole = absolute / scale;
  const fraction = fractionDigits ? `.${(absolute % scale).toString().padStart(fractionDigits, "0")}` : "";
  return `${currency} ${sign}${whole}${fraction}`;
}

function escapeMarkdownCell(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll("\n", " ");
}
