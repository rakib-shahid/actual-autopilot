// Whole scans with writes off and on, against an in-memory stand-in for Actual,
// Gmail and Gemini: nothing here talks to a real server.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autopilot-run-'));
Object.assign(process.env, {
  ACTUAL_SERVER_URL: 'http://127.0.0.1:1',
  ACTUAL_PASSWORD: 'x',
  ACTUAL_SYNC_ID: 'x',
  DATA_DIR: dataDir,
  GMAIL_USER: 'me@example.com',
  GMAIL_APP_PASSWORD: 'x',
  ACCOUNT_MAP: '{"1234": "Credit Card"}',
  DRY_RUN: 'true',
  IMPORT_DIR: path.join(dataDir, 'none'),
  BACKUP_DIR: path.join(dataDir, 'none'),
});

const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
let calls;
// Already in Actual: the Chipotle charge, uncategorized.
const existing = [{ id: 'e1', account: 'cc', date: day(1), amount: -1250, payee: 'p1', notes: '', category: null }];

beforeEach(() => {
  calls = { imports: [], updates: [], syncs: 0 };
});

mock.module('@actual-app/api', {
  namedExports: {
    init: async () => ({ send: async (name, args) => name === 'transactions-batch-update' && calls.updates.push(...args.updated) }),
    downloadBudget: async () => {},
    shutdown: async () => {},
    sync: async () => calls.syncs++,
    getAccounts: async () => [{ id: 'cc', name: 'Credit Card', offbudget: false, closed: false }],
    getCategories: async () => [{ id: 'food', name: 'Eating Out', group_id: 'g', hidden: false }],
    getCategoryGroups: async () => [{ id: 'g', name: 'Wants' }],
    getPayees: async () => [{ id: 'p1', name: 'Chipotle' }],
    getTransactions: async (acct, start, end) => existing.filter((t) => t.account === acct && t.date >= start && t.date <= end).map((t) => ({ ...t })),
    importTransactions: async (acct, txns, { dryRun }) => {
      calls.imports.push({ dryRun, txns });
      return { added: dryRun ? [] : txns.map((_, i) => `new${i}`), updated: [] };
    },
    getAccountBalance: async () => 0,
    utils: { amountToInteger: (a) => Math.round(a * 100), integerToAmount: (c) => c / 100 },
  },
});
mock.module(new URL('../src/gmail.js', import.meta.url).href, {
  namedExports: {
    mentionsMoney: () => true,
    fetchAlertEmails: async () => [
      { messageId: 'm1', subject: 'Chipotle $12.50', from: 'alerts@bank.com', text: '' },
      { messageId: 'm2', subject: 'Coffee $4.00', from: 'alerts@bank.com', text: '' },
    ],
  },
});
const extraction = { is_transaction: true, account_last4: '1234', direction: 'outflow', reason: '' };
mock.module(new URL('../src/llm.js', import.meta.url).href, {
  namedExports: {
    EXTRACT_VERSION: 5,
    extractTransaction: async (email) =>
      email.messageId === 'm1' ? { ...extraction, amount: 12.5, date: day(1), payee: 'Chipotle' } : { ...extraction, amount: 4, date: day(0), payee: 'Coffee Bar' },
    categorizeTransactions: async ({ transactions }) => ({ results: transactions.map((t) => ({ id: t.id, category_id: 'food', confidence: 0.95, reason: '' })) }),
  },
});

const { runOnce, saveInbox } = await import('../src/index.js');
const { loadConfig } = await import('../src/config.js');
const { loadSettings, saveSettings, applySettings } = await import('../src/settings.js');
const { openBudget, updateFields } = await import('../src/actual.js');
const current = () => applySettings(loadConfig(), loadSettings(dataDir));

test('writes off (the default with DRY_RUN=true): reads and matches emails, writes nothing', async () => {
  assert.equal(current().dryRun, true);
  await runOnce(current());
  // Chipotle matched the charge already in Actual; only Coffee is new, and only previewed.
  assert.deepEqual(calls.imports.map((i) => [i.dryRun, i.txns.map((t) => t.payee_name)]), [[true, ['Coffee Bar']]]);
  assert.deepEqual(calls.updates, []);
  assert.equal(calls.syncs, 0);
  assert.deepEqual(await saveInbox(current(), [{ id: 'e1', category_id: 'food' }]), { saved: 0, dryRun: true });
  assert.deepEqual(calls.updates, []);
});

test('writes on: imports the new email, categorizes, and syncs', async () => {
  saveSettings(dataDir, { writeToActual: true });
  assert.equal(current().dryRun, false);
  await runOnce(current());
  // Emails seen while writes were off are picked up now.
  assert.deepEqual(calls.imports.map((i) => [i.dryRun, i.txns.map((t) => t.payee_name)]), [[false, ['Coffee Bar']]]);
  assert.ok(calls.updates.some((u) => u.id === 'e1' && u.category === 'food'));
  assert.equal(calls.syncs, 1);
});

test('switched back off: nothing written again', async () => {
  saveSettings(dataDir, { writeToActual: false });
  await runOnce(current());
  assert.ok(calls.imports.every((i) => i.dryRun));
  assert.deepEqual(calls.updates, []);
  assert.equal(calls.syncs, 0);
});

test('a read-only budget refuses writes', async () => {
  await openBudget({ serverURL: 'x', password: 'x', syncId: 'x', dataDir }, { readOnly: true });
  await assert.rejects(updateFields('e1', { notes: 'x' }), /Writing to Actual is off/);
  assert.deepEqual(calls.updates, []);
  assert.equal(process.exitCode ?? 0, 0);
});
