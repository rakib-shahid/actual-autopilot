import * as api from '@actual-app/api';
import { detailsNote, tagNotes } from './receipts.js';
import { DAY_MS } from './dedupe.js';

let internal = null;
// Set while the budget is open with writes off: nothing may change in Actual.
let readOnly = false;

// A connection blip (the server restarting, the network not up yet right after
// the container starts) shouldn't cost a whole scheduled run, so retry a few times.
export async function openBudget({ serverURL, password, syncId, e2ePassword, dataDir }, { attempts = 4, delayMs = 30_000, readOnly: ro = false } = {}) {
  readOnly = ro;
  for (let attempt = 1; ; attempt++) {
    try {
      internal = await api.init({ serverURL, password, dataDir });
      await api.downloadBudget(syncId, e2ePassword ? { password: e2ePassword } : undefined);
      return;
    } catch (err) {
      internal = null;
      await api.shutdown().catch(() => {});
      // Actual wraps sync failures as "unknown problem opening", so retry anything
      // except errors that another try can't fix.
      if (attempt >= attempts || /password|decrypt|not.?found|invalid/i.test(String(err?.message))) throw err;
      console.log(new Date().toISOString(), `Can't reach Actual (${err.message}); retrying in ${delayMs / 1000}s (${attempt}/${attempts - 1})`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export async function closeBudget() {
  if (!internal) return;
  try {
    if (!readOnly) await api.sync();
  } finally {
    internal = null;
    await api.shutdown().catch(() => {});
  }
}

export function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

export function daysAgo(days) {
  return isoDate(new Date(Date.now() - days * DAY_MS));
}

export function findAccount(accounts, accountMap, last4) {
  const name = last4 ? accountMap[last4] : undefined;
  if (!name) return null;
  return accounts.find((a) => a.name.toLowerCase() === name.toLowerCase()) ?? null;
}

// ACCOUNT_MAP keys that aren't card digits name a merchant, e.g. {"DoorDash": "Savor"}:
// its emails go to that account when they don't name one of your cards.
export function merchantAccount(accounts, accountMap, { payee, merchant_raw, from }) {
  const norm = (s) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const text = [payee, merchant_raw, from].map(norm).join(' ');
  const key = Object.keys(accountMap).find((k) => !/^\d+$/.test(k) && norm(k) && text.includes(norm(k)));
  return key ? findAccount(accounts, accountMap, key) : null;
}

// No imported_id on purpose: the bank's QFX later carries the real one, and
// Actual only fuzzy-matches when one side has no id. The state file stops the
// same email being imported twice.
export function toImportTransaction(extraction) {
  const cents = api.utils.amountToInteger(Math.abs(extraction.amount));
  return {
    date: extraction.date,
    amount: extraction.direction === 'inflow' ? cents : -cents,
    payee_name: extraction.payee,
    imported_payee: extraction.payee,
    notes: tagNotes(detailsNote(extraction)),
    cleared: false,
  };
}

// Top-level (non-split) transactions in one account between two ISO dates.
export async function accountTransactions(accountId, startDate, endDate) {
  const txns = await api.getTransactions(accountId, startDate, endDate);
  return txns.filter((t) => !t.tombstone && !t.is_child);
}

// Actual's own QFX/OFX/QIF parser, so FITIDs match what its Import button stores.
export async function parseStatementFile(filepath) {
  return internal.send('transactions-parse-file', {
    filepath,
    options: { fallbackMissingPayeeToMemo: true, importNotes: false },
  });
}

export async function loadLookups() {
  const [accounts, categories, groups, payees] = await Promise.all([
    api.getAccounts(),
    api.getCategories(),
    api.getCategoryGroups(),
    api.getPayees(),
  ]);
  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  return {
    accounts: accounts.filter((a) => !a.closed),
    allAccounts: accounts,
    categories: categories
      .filter((c) => !c.hidden)
      .map((c) => ({ id: c.id, name: c.name, group: groupName.get(c.group_id) ?? '', is_income: c.is_income })),
    payeeName: new Map(payees.map((p) => [p.id, p.name])),
    // Real payees only; transfer payees are accounts, not merchants.
    payeeNames: payees.filter((p) => p.name && !p.transfer_acct).map((p) => p.name),
    // Account id -> its transfer payee; a transaction with that payee is a transfer.
    transferPayee: new Map(payees.filter((p) => p.transfer_acct).map((p) => [p.transfer_acct, p.id])),
    // Transfer payee id -> the account on the other side.
    transferAccount: new Map(payees.filter((p) => p.transfer_acct).map((p) => [p.id, p.transfer_acct])),
  };
}

// Returns flat, non-transfer transactions in on-budget accounts.
export async function recentTransactions(accounts, startDate, endDate) {
  const out = [];
  for (const account of accounts.filter((a) => !a.offbudget)) {
    const txns = await api.getTransactions(account.id, startDate, endDate);
    for (const t of txns) {
      const rows = t.is_parent && t.subtransactions?.length ? t.subtransactions : [t];
      for (const row of rows) {
        if (row.transfer_id || row.starting_balance_flag || row.tombstone) continue;
        out.push({ ...row, accountName: account.name });
      }
    }
  }
  return out;
}

// Every transaction in every open account, transfers and off-budget accounts
// included, for exports. Splits become one row per part, under the parent's
// date and account.
export async function allTransactions(accounts, startDate, endDate) {
  const out = [];
  for (const account of accounts) {
    const txns = await api.getTransactions(account.id, startDate, endDate);
    for (const t of txns) {
      const rows = t.is_parent && t.subtransactions?.length ? t.subtransactions.map((s) => ({ ...s, date: t.date, cleared: t.cleared })) : [t];
      for (const row of rows) {
        // Opening balances aren't income; the balances in the summary cover them.
        if (row.tombstone || row.starting_balance_flag) continue;
        out.push({ ...row, accountName: account.name, offbudget: !!account.offbudget });
      }
    }
  }
  return out;
}

export async function accountBalances(accounts) {
  const out = [];
  for (const a of accounts) out.push({ account: a.name, balance: await api.getAccountBalance(a.id), offbudget: !!a.offbudget });
  return out;
}

// api.updateTransaction resolves before its write finishes (it reads a field off
// an un-awaited promise), so a shutdown right after it can drop the change.
// Calling the batch handler directly waits for the write.
export async function updateFields(id, fields) {
  if (readOnly) throw new Error('Writing to Actual is off');
  await internal.send('transactions-batch-update', { updated: [{ id, ...fields }] });
}

// Writes off means Actual only previews the import (matches, no new rows or payees).
export const importTransactions = (accountId, txns) => api.importTransactions(accountId, txns, { dryRun: readOnly });

export const toCents = (amount) => api.utils.amountToInteger(amount);
export const formatAmount =(cents) => api.utils.integerToAmount(cents).toFixed(2);
