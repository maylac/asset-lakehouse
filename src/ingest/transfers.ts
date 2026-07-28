import type { Repository, TransferTransaction } from "../store/repository.js";

const TRANSFER_WINDOW_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export function detectTransferCandidates(repository: Repository): number {
  const transactions = repository.unmatchedTransactions();
  const used = new Set<string>();
  let pairs = 0;

  for (const transaction of transactions) {
    if (used.has(transaction.id) || transaction.amount === 0) continue;
    const match = bestMatch(transaction, transactions, used);
    if (!match) continue;
    repository.markTransferCandidate(transaction.id, match.id);
    used.add(transaction.id);
    used.add(match.id);
    pairs += 1;
  }
  return pairs;
}

function bestMatch(transaction: TransferTransaction, transactions: TransferTransaction[], used: Set<string>): TransferTransaction | undefined {
  const transactionDay = dayNumber(transaction.date);
  if (transactionDay === undefined) return undefined;

  return transactions
    .filter((candidate) => {
      if (candidate.id === transaction.id || used.has(candidate.id)) return false;
      if (candidate.accountId === transaction.accountId || candidate.currency !== transaction.currency) return false;
      if (candidate.amount !== -transaction.amount) return false;
      const candidateDay = dayNumber(candidate.date);
      return candidateDay !== undefined && Math.abs(candidateDay - transactionDay) <= TRANSFER_WINDOW_DAYS;
    })
    .sort((left, right) => {
      const dayDifference = Math.abs(dayNumber(left.date)! - transactionDay) - Math.abs(dayNumber(right.date)! - transactionDay);
      return dayDifference || left.date.localeCompare(right.date) || left.id.localeCompare(right.id);
    })[0];
}

function dayNumber(date: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) return undefined;
  return timestamp / DAY_MS;
}
