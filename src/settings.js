import fs from 'node:fs';
import path from 'node:path';

// Switches on the web page, saved in DATA_DIR so they survive restarts. One
// never changed there follows its env var (writeToActual follows DRY_RUN).
const TOGGLES = ['writeToActual', 'categorize', 'emailIngest', 'dailyExport', 'emailRequests'];
const file = (dataDir) => path.join(dataDir, 'autopilot-settings.json');

// A missing or broken file means "use the env vars", which keeps writes off under DRY_RUN=true.
export function loadSettings(dataDir) {
  try {
    const s = JSON.parse(fs.readFileSync(file(dataDir), 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
}

export function saveSettings(dataDir, patch) {
  const next = loadSettings(dataDir);
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (TOGGLES.includes(k) && typeof v === 'boolean') next[k] = v;
    else if (k === 'dailyExportQuery' && typeof v === 'string' && v.length <= 500) next[k] = v;
    else throw new TypeError(`invalid setting ${k}`);
  }
  fs.writeFileSync(file(dataDir), JSON.stringify(next, null, 2));
  return next;
}

export function applySettings(config, s) {
  const pick = (k, fallback) => (typeof s[k] === 'boolean' ? s[k] : fallback);
  return {
    ...config,
    dryRun: !pick('writeToActual', !config.dryRun),
    categorize: { ...config.categorize, enabled: pick('categorize', config.categorize.enabled) },
    gmail: { ...config.gmail, enabled: pick('emailIngest', config.gmail.enabled) },
    exports: {
      ...config.exports,
      daily: pick('dailyExport', config.exports.daily),
      requests: pick('emailRequests', config.exports.requests),
      query: typeof s.dailyExportQuery === 'string' ? s.dailyExportQuery : config.exports.query,
    },
  };
}

export const settingsView = (config) => ({
  writeToActual: !config.dryRun,
  categorize: config.categorize.enabled,
  emailIngest: config.gmail.enabled,
  dailyExport: config.exports.daily,
  emailRequests: config.exports.requests,
  dailyExportQuery: config.exports.query,
});
