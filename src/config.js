// All settings come from environment variables so secrets never live in the repo.

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

function bool(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function num(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (Number.isNaN(n)) throw new Error(`${name} must be a number, got "${value}"`);
  return n;
}

export function loadConfig() {
  let accountMap = {};
  try {
    accountMap = JSON.parse(process.env.ACCOUNT_MAP || '{}');
  } catch {
    throw new Error('ACCOUNT_MAP must be valid JSON');
  }
  return {
    actual: {
      serverURL: required('ACTUAL_SERVER_URL'),
      password: required('ACTUAL_PASSWORD'),
      syncId: required('ACTUAL_SYNC_ID'),
      e2ePassword: process.env.ACTUAL_E2E_PASSWORD || undefined,
      dataDir: process.env.DATA_DIR || '/data',
    },
    gmail: {
      enabled: bool('EMAIL_INGEST', true),
      user: process.env.GMAIL_USER,
      appPassword: process.env.GMAIL_APP_PASSWORD,
      mailbox: process.env.GMAIL_MAILBOX || '[Gmail]/All Mail',
      // Empty (or "*") reads every email; a comma-separated list limits it to those senders.
      senders: (process.env.ALERT_SENDERS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && s !== '*'),
      lookbackDays: num('LOOKBACK_DAYS', 3),
      sentMailbox: process.env.GMAIL_SENT_MAILBOX || '[Gmail]/Sent Mail',
    },
    exports: {
      // Emails you a CSV + summary of month-to-date transactions (last month's on
      // the 1st). "off" turns it off.
      // "off" only sets the web page's switch off, so it can still be turned on there.
      daily: process.env.EXPORT_EMAIL_SCHEDULE !== 'off',
      schedule: [undefined, '', 'off'].includes(process.env.EXPORT_EMAIL_SCHEDULE) ? '30 6 * * *' : process.env.EXPORT_EMAIL_SCHEDULE,
      // What the daily email holds, as export query params ("" = month to date, last month on the 1st).
      query: '',
      // Answer "autopilot: export ..." emails you send yourself.
      requests: bool('EMAIL_REQUESTS', true),
      pollMinutes: num('REQUEST_POLL_MINUTES', 5),
      // Gmail label for the app's own emails, which are kept out of the inbox.
      label: process.env.EXPORT_LABEL || 'Autopilot',
    },
    // Maps the last 4 digits a bank email mentions to an Actual account name,
    // e.g. {"1234": "Checking", "5678": "Credit Card"}.
    accountMap,
    categorize: {
      enabled: bool('CATEGORIZE', true),
      days: num('CATEGORIZE_DAYS', 30),
      historyDays: num('HISTORY_DAYS', 180),
      minConfidence: num('MIN_CONFIDENCE', 0.8),
    },
    files: {
      // Bank exports (QFX/OFX/QIF/CSV) dropped here are imported, then moved to doneDir.
      importDir: process.env.IMPORT_DIR || '/import',
      doneDir: process.env.DONE_DIR || '/done',
      // Also check the folder this often between scheduled runs; 0 turns that off.
      pollMinutes: num('IMPORT_POLL_MINUTES', 5),
    },
    backup: {
      // A zip of the whole budget once a day, same format as Actual's Export.
      dir: process.env.BACKUP_DIR || '/backups',
      keep: num('BACKUP_KEEP', 30),
    },
    web: {
      // Built-in web page (status, Scan now, review list). 0 turns it off.
      port: num('WEB_PORT', 8080),
      // Optional: require this password (any username) to open the page.
      password: process.env.WEB_PASSWORD || '',
    },
    dryRun: bool('DRY_RUN', true),
    runOnce: bool('RUN_ONCE', false),
    schedule: process.env.SCHEDULE || '0 */2 * * *',
    timezone: process.env.TZ || 'America/New_York',
  };
}
