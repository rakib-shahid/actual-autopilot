import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSettings, saveSettings, applySettings, settingsView } from '../src/settings.js';

const config = { dryRun: true, categorize: { enabled: true }, gmail: { enabled: true }, exports: { daily: true, requests: true, query: '' } };

test('settings saved from the web page override the env vars; unset ones follow them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-'));
  assert.equal(applySettings(config, loadSettings(dir)).dryRun, true);
  saveSettings(dir, { writeToActual: true, dailyExportQuery: 'period=last-30&category=Wants' });
  const on = applySettings(config, loadSettings(dir));
  assert.equal(on.dryRun, false);
  assert.equal(on.exports.query, 'period=last-30&category=Wants');
  assert.equal(on.categorize.enabled, true);
  saveSettings(dir, { writeToActual: false, categorize: false });
  assert.deepEqual(settingsView(applySettings(config, loadSettings(dir))), {
    writeToActual: false, categorize: false, emailIngest: true, dailyExport: true, emailRequests: true, dailyExportQuery: 'period=last-30&category=Wants',
  });
  assert.throws(() => saveSettings(dir, { writeToActual: 'yes' }), TypeError);
  assert.throws(() => saveSettings(dir, { dryRun: false }), TypeError);
});

test('a broken settings file falls back to the env vars (writes stay off)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-'));
  fs.writeFileSync(path.join(dir, 'autopilot-settings.json'), '{oops');
  assert.equal(applySettings(config, loadSettings(dir)).dryRun, true);
  fs.writeFileSync(path.join(dir, 'autopilot-settings.json'), 'null');
  assert.equal(applySettings(config, loadSettings(dir)).dryRun, true);
});
