import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { reviewNote, isPendingReview, guessedCategory, resolvedNotes, REVIEW_TAG } from '../src/review.js';
import { startWebServer } from '../src/web.js';

const categories = [
  { id: 'c1', group: 'Wants', name: '📅 Subscriptions' },
  { id: 'c2', group: 'Needs', name: 'Groceries' },
];

test('review tag round trip', () => {
  const notes = `auto: email ${reviewNote('Wants / 📅 Subscriptions')}`;
  assert.ok(isPendingReview(notes));
  assert.equal(guessedCategory(notes, categories).id, 'c1');
  assert.equal(guessedCategory(`x ${reviewNote('no guess')}`, categories), null);
  assert.equal(guessedCategory(`x ${reviewNote('Gone / Deleted')}`, categories), null);
  assert.equal(resolvedNotes(notes), '#autopilot');
  assert.equal(resolvedNotes(reviewNote('no guess')), '#autopilot');
});

test('a skipped transaction leaves the list but stays out of auto-categorizing', () => {
  const skipped = resolvedNotes(`auto: email ${reviewNote('no guess')}`, { skipped: true });
  assert.ok(!isPendingReview(skipped));
  // categorize() skips anything whose notes contain the review tag.
  assert.ok(skipped.includes(REVIEW_TAG));
  assert.ok(!resolvedNotes(reviewNote('no guess')).includes(REVIEW_TAG));
});

const json = { 'content-type': 'application/json' };

async function withServer(opts, fn) {
  const calls = [];
  const api = {
    status: () => ({ running: false, logs: [] }),
    settings: () => ({ writeToActual: false }),
    saveSettings: (patch) => {
      if (typeof patch.writeToActual !== 'boolean') throw new TypeError('invalid setting');
      calls.push(patch);
      return { writeToActual: patch.writeToActual };
    },
    emailExport: async (params) => {
      if (params.period === 'bad') throw new RangeError('unknown period');
      calls.push({ emailed: params });
    },
    scan: () => (calls.push('scan'), true),
    inbox: async () => ({ items: [], categories: [] }),
    saveInbox: async (u) => (calls.push(u), { saved: u.length }),
    export: async (params) => {
      if (params.period === 'bad') throw new RangeError('unknown period');
      calls.push(params);
      return { range: { from: '2026-10-01', to: '2026-10-07' }, rows: [{ date: '2026-10-02', amount: '-1.00', id: 't1' }], summary: { spending: '1.00' } };
    },
  };
  const server = startWebServer({ port: 0, publicDir: fileURLToPath(new URL('../public', import.meta.url)), api, log: () => {}, ...opts });
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, calls);
  } finally {
    server.close();
  }
}

test('web server serves the page and the JSON API', async () => {
  await withServer({}, async (base, calls) => {
    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Actual Autopilot/);
    assert.equal((await fetch(base + '/api/scan', { method: 'POST', headers: json })).status, 202);
    const res = await fetch(base + '/api/inbox', { method: 'POST', headers: json, body: JSON.stringify({ updates: [{ id: 't1', category_id: 'c1' }] }) });
    assert.deepEqual(await res.json(), { saved: 1 });
    assert.equal((await fetch(base + '/api/inbox', { method: 'POST', headers: json, body: '{"updates": 5}' })).status, 400);
    assert.equal((await fetch(base + '/nope')).status, 404);
    // A cross-site form or text/plain fetch can't change anything.
    assert.equal((await fetch(base + '/api/scan', { method: 'POST' })).status, 415);
    assert.equal((await fetch(base + '/api/settings', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"writeToActual":true}' })).status, 415);
    assert.deepEqual(calls, ['scan', [{ id: 't1', category_id: 'c1' }]]);
  });
});

test('web server requires the password when WEB_PASSWORD is set', async () => {
  await withServer({ password: 's3cret' }, async (base) => {
    assert.equal((await fetch(base + '/api/status')).status, 401);
    const auth = (p) => ({ headers: { authorization: 'Basic ' + Buffer.from(`me:${p}`).toString('base64') } });
    assert.equal((await fetch(base + '/api/status', auth('wrong'))).status, 401);
    assert.equal((await fetch(base + '/api/status', auth('s3cret'))).status, 200);
  });
});

test('review notes can be edited before saving', async () => {
  const { editableNotes } = await import('../src/review.js');
  const notes = `Wingstop · auto: email ${reviewNote('Wants / 📅 Subscriptions')}`;
  assert.equal(editableNotes(notes), 'Wingstop');
  assert.equal(resolvedNotes('wings for game night'), 'wings for game night #autopilot');
  assert.ok(!isPendingReview(resolvedNotes('x', { skipped: true })));
});

test('exports: CSV download, JSON and summary', async () => {
  await withServer({}, async (base, calls) => {
    const csv = await fetch(base + '/api/export.csv?period=mtd');
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.match(csv.headers.get('content-disposition'), /transactions-2026-10-01-to-2026-10-07\.csv/);
    assert.match(await csv.text(), /^date,account,payee/);
    assert.deepEqual(await (await fetch(base + '/api/summary?from=2026-10-01&to=2026-10-07')).json(), { spending: '1.00' });
    assert.equal((await (await fetch(base + '/api/export.json')).json()).transactions.length, 1);
    assert.equal((await fetch(base + '/api/export.csv?period=bad')).status, 400);
    assert.deepEqual(calls[1], { period: undefined, from: '2026-10-01', to: '2026-10-07', category: undefined, account: undefined, payee: undefined });
    await fetch(base + '/api/export.json?period=ytd&category=Wants,Groceries&account=Chase');
    assert.deepEqual(calls.at(-1), { period: 'ytd', from: undefined, to: undefined, category: 'Wants,Groceries', account: 'Chase', payee: undefined });
  });
});

test('settings and email-now endpoints', async () => {
  await withServer({}, async (base, calls) => {
    assert.deepEqual(await (await fetch(base + '/api/settings')).json(), { writeToActual: false });
    const res = await fetch(base + '/api/settings', { method: 'POST', headers: json, body: JSON.stringify({ writeToActual: true }) });
    assert.deepEqual(await res.json(), { writeToActual: true });
    assert.equal((await fetch(base + '/api/settings', { method: 'POST', headers: json, body: '{"writeToActual":"yes"}' })).status, 400);
    assert.equal((await fetch(base + '/api/export/email?period=last-30&payee=amazon', { method: 'POST', headers: json })).status, 202);
    assert.equal((await fetch(base + '/api/export/email?period=bad', { method: 'POST', headers: json })).status, 400);
    assert.deepEqual(calls, [{ writeToActual: true }, { emailed: { period: 'last-30', from: undefined, to: undefined, category: undefined, account: undefined, payee: 'amazon' } }]);
  });
});
