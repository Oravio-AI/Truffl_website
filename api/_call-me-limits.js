// Limits for "Make a phone call", so the form cannot be used to make Tara
// ring someone over and over, or to spend SMS credit in bulk.
//
// Per visitor (IP):   CALL_ME_CODES_PER_IP_HOUR codes an hour          (default 5)
// Per number, a day:  CALL_ME_CODES_PER_PHONE_DAY codes               (default 3)
//                     CALL_ME_CALLS_PER_PHONE_DAY calls            (default 1)
//                     30 s between two codes to the same number
// Whole site, a day:  CALL_ME_CODES_PER_DAY codes                      (default 100)
//                     CALL_ME_CALLS_PER_DAY calls                      (default 40)
// Hours (IST):        CALL_ME_START_HOUR to CALL_ME_END_HOUR           (default 9 to 21)
//
// Day counts are kept in one record per IST day (collection "call-me"), so a
// restart does not reset them. Hourly IP counts live in memory only.
const crypto = require('crypto');
const { read, save } = require('./_store.js');

const num = (name, dflt) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : dflt;
};
const IST_MS = 5.5 * 60 * 60 * 1000;
const istDay = (now) => new Date(now + IST_MS).toISOString().slice(0, 10);
const istHour = (now) => new Date(now + IST_MS).getUTCHours();
const RESEND_GAP_MS = 30 * 1000;

const secret = () => process.env.AUTH_TOKEN_SECRET || 'call-me';
const hash = (v) => crypto.createHmac('sha256', secret()).update(String(v)).digest('hex').slice(0, 24);

/* ---------- hours ---------- */
function withinHours(now = Date.now()) {
  const h = istHour(now);
  return h >= num('CALL_ME_START_HOUR', 9) && h < num('CALL_ME_END_HOUR', 21);
}

/* ---------- per-IP, in memory ---------- */
const ipHits = new Map(); // ipHash -> [timestamps]
function takeIp(ip, now = Date.now()) {
  const key = hash(ip);
  const recent = (ipHits.get(key) || []).filter((t) => now - t < 60 * 60 * 1000);
  if (recent.length >= num('CALL_ME_CODES_PER_IP_HOUR', 5)) {
    ipHits.set(key, recent);
    return false;
  }
  recent.push(now);
  ipHits.set(key, recent);
  if (ipHits.size > 5000) for (const [k, v] of ipHits) if (!v.some((t) => now - t < 3600000)) ipHits.delete(k);
  return true;
}

/* ---------- per-day ledger, durable ---------- */
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

async function ledger(now) {
  const day = istDay(now);
  const id = `day-${day}`;
  const current = await read('call-me', id);
  return current || { id, createdAt: `${day}T00:00:00.000Z`, codes: 0, calls: 0, phones: {} };
}

/** Reserve one code for this number. Returns null when allowed, else a reason. */
function takeCode(phone, now = Date.now()) {
  return serial(async () => {
    const day = await ledger(now);
    const key = hash(phone);
    const p = day.phones[key] || { codes: 0, calls: 0, lastCodeAt: 0 };
    if (p.calls >= num('CALL_ME_CALLS_PER_PHONE_DAY', 1)) return 'called_today';
    if (now - p.lastCodeAt < RESEND_GAP_MS) return 'too_soon';
    if (p.codes >= num('CALL_ME_CODES_PER_PHONE_DAY', 3)) return 'phone_codes';
    if (day.codes >= num('CALL_ME_CODES_PER_DAY', 100)) return 'site_codes';
    if (day.calls >= num('CALL_ME_CALLS_PER_DAY', 40)) return 'site_calls';
    day.phones[key] = { ...p, codes: p.codes + 1, lastCodeAt: now };
    day.codes += 1;
    await save('call-me', day);
    return null;
  });
}

/** Checked again just before dialling, then counted once the platform accepts the call. */
function canCall(phone, now = Date.now()) {
  return serial(async () => {
    const day = await ledger(now);
    const p = day.phones[hash(phone)];
    if (p && p.calls >= num('CALL_ME_CALLS_PER_PHONE_DAY', 1)) return 'called_today';
    if (day.calls >= num('CALL_ME_CALLS_PER_DAY', 40)) return 'site_calls';
    return null;
  });
}

function countCall(phone, now = Date.now()) {
  return serial(async () => {
    const day = await ledger(now);
    const key = hash(phone);
    const p = day.phones[key] || { codes: 0, calls: 0, lastCodeAt: 0 };
    day.phones[key] = { ...p, calls: p.calls + 1 };
    day.calls += 1;
    await save('call-me', day);
  });
}

module.exports = { withinHours, takeIp, takeCode, canCall, countCall, hash, RESEND_GAP_MS };
