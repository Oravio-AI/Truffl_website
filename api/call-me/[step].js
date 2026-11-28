// POST /api/call-me/:step  — "Make a phone call" on the homepage.
//
// CALL_ME_VERIFY=none (no SMS): 'start' checks the details and limits and has Tara call
// straight away -> { status: 'calling', callerId }. Otherwise (sms, the default):
//
//   step='start'   body: { name, phone, consent, website, elapsedMs, challengeId? }
//                  Texts a one-time code to the number. `website` is a hidden
//                  field people never fill; `elapsedMs` is how long the form was
//                  open. Passing a previous challengeId resends to the same number.
//                  -> { challengeId, maskedPhone, resendAfterSeconds }
//   step='verify'  body: { challengeId, code }
//                  Checks the code, then asks the Truffl platform to have Tara
//                  call the number. -> { status: 'calling', callerId }
//
// Every refusal is { code, message } with a message fit to show on the page.
const crypto = require('crypto');
const { sendCode, checkCode, otpReady } = require('../_otp.js');
const { startCall, callReady } = require('../_truffl-call.js');
const limits = require('../_call-me-limits.js');
const { save } = require('../_store.js');
const { notifySlack } = require('../_slack.js');

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_TRIES = 5;
const CONSENT_TEXT = "I agree to a call from Tara, Truffl's AI agent, on this number. The call may be recorded.";
const challenges = new Map(); // challengeId -> { phone, name, ref, expiresAt, tries, ipHash, consentAt }
const dialling = new Set();    // numbers with a call being placed right now

const callerId = () => process.env.CALL_ME_CALLER_ID || '';

/** Indian mobile only: 98765 43210, +91 98765 43210, 0987… -> +919876543210, else null. */
function normalisePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}
function normaliseName(raw) {
  const n = String(raw || '').replace(/\s+/g, ' ').trim();
  return /^[\p{L}\p{M}][\p{L}\p{M} .'-]{1,59}$/u.test(n) ? n : null;
}
const mask = (e164) => `+91 ${e164.slice(3, 5)}••• ••${e164.slice(-3)}`;

function clientIp(req) {
  const real = req.headers['x-real-ip'];
  if (real) return String(real).trim();
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  // nginx appends the address it saw, so the last entry is the one a visitor cannot forge.
  return fwd.length ? fwd[fwd.length - 1] : (req.socket && req.socket.remoteAddress) || 'unknown';
}

const REFUSALS = {
  invalid_name: [400, 'Please enter your name.'],
  invalid_phone: [400, 'Please enter a 10-digit Indian mobile number.'],
  consent_required: [400, 'Please tick the box to agree to the call.'],
  unavailable: [503, 'Calls from the website are not available right now. Please book a demo instead.'],
  outside_hours: [409, 'Tara calls between 9 am and 9 pm IST. Please try again then.'],
  too_many: [429, 'Too many attempts. Please try again in an hour.'],
  too_soon: [429, 'Please wait 30 seconds before asking for another code.'],
  phone_codes: [429, 'We have already sent several codes to this number today. Please try again tomorrow.'],
  called_today: [409, 'Tara has already called this number today. Please book a demo for a follow-up.'],
  site_codes: [503, 'Calls from the website are busy today. Please book a demo instead.'],
  site_calls: [503, 'Calls from the website are busy today. Please book a demo instead.'],
  sms_failed: [502, 'We could not send the code. Please check the number and try again.'],
  expired: [410, 'This code has expired. Please ask for a new one.'],
  wrong_code: [400, 'That code is not right. Please check the SMS and try again.'],
  locked: [410, 'Too many wrong codes. Please ask for a new one.'],
  call_failed: [502, 'Tara could not start the call. Please try again in a few minutes or book a demo.'],
};
function refuse(res, code) {
  const [status, message] = REFUSALS[code] || [400, 'Something went wrong. Please try again.'];
  return res.status(status).json({ code, message });
}

const smsVerification = () => String(process.env.CALL_ME_VERIFY || 'sms').toLowerCase() !== 'none';

async function start(req, res) {
  const body = req.body || {};
  if (!callReady() || (smsVerification() && !otpReady())) return refuse(res, 'unavailable');
  if (!smsVerification() && body.challengeId) return refuse(res, 'expired');

  let name, phone, previous = null;
  if (body.challengeId) {
    previous = challenges.get(String(body.challengeId));
    if (!previous) return refuse(res, 'expired');
    ({ name, phone } = previous);
  } else {
    // Quiet refusal for bots: same answer shape as success would need, but nothing is sent.
    if (body.website || Number(body.elapsedMs) < 2000) return refuse(res, 'too_many');
    name = normaliseName(body.name);
    if (!name) return refuse(res, 'invalid_name');
    phone = normalisePhone(body.phone);
    if (!phone) return refuse(res, 'invalid_phone');
    if (body.consent !== true) return refuse(res, 'consent_required');
  }

  if (!limits.withinHours()) return refuse(res, 'outside_hours');
  if (!limits.takeIp(clientIp(req))) return refuse(res, 'too_many');
  if (!smsVerification()) {
    return placeCall(res, {
      id: crypto.randomUUID(), phone, name, verified: false,
      ipHash: limits.hash(clientIp(req)), consentAt: new Date().toISOString(),
    });
  }
  const blocked = await limits.takeCode(phone);
  if (blocked) return refuse(res, blocked);

  const sent = await sendCode(phone);
  if (!sent.ok) return refuse(res, sent.reason === 'unavailable' ? 'unavailable' : sent.reason === 'rate_limited' ? 'phone_codes' : 'sms_failed');

  if (previous) challenges.delete(String(body.challengeId));
  const challengeId = crypto.randomUUID();
  challenges.set(challengeId, {
    phone, name, ref: sent.ref, expiresAt: Date.now() + CODE_TTL_MS, tries: 0,
    ipHash: limits.hash(clientIp(req)), consentAt: previous ? previous.consentAt : new Date().toISOString(),
  });
  for (const [id, c] of challenges) if (c.expiresAt < Date.now()) challenges.delete(id);

  return res.status(200).json({ challengeId, maskedPhone: mask(phone), resendAfterSeconds: limits.RESEND_GAP_MS / 1000 });
}

async function verify(req, res) {
  const body = req.body || {};
  const id = String(body.challengeId || '');
  const c = challenges.get(id);
  if (!c || c.expiresAt < Date.now()) { challenges.delete(id); return refuse(res, 'expired'); }
  const code = String(body.code || '').replace(/\D/g, '');
  if (code.length < 4 || code.length > 10) return refuse(res, 'wrong_code');
  if (c.tries >= MAX_TRIES) { challenges.delete(id); return refuse(res, 'locked'); }
  c.tries += 1;

  const checked = await checkCode(c.phone, c.ref, code);
  if (!checked.ok) {
    if (checked.reason === 'expired') { challenges.delete(id); return refuse(res, 'expired'); }
    if (checked.reason === 'unavailable') return refuse(res, 'unavailable');
    if (checked.reason === 'locked') { challenges.delete(id); return refuse(res, 'locked'); }
    if (c.tries >= MAX_TRIES) { challenges.delete(id); return refuse(res, 'locked'); }
    return refuse(res, 'wrong_code');
  }
  challenges.delete(id); // a code works once
  return placeCall(res, { id, phone: c.phone, name: c.name, verified: true, ipHash: c.ipHash, consentAt: c.consentAt });
}

/** Checks the per-number and daily call limits, asks the platform for the call, records and reports it. */
async function placeCall(res, c) {
  const id = c.id;
  if (dialling.has(c.phone)) return refuse(res, 'called_today');
  dialling.add(c.phone);
  try {
    const blocked = await limits.canCall(c.phone);
    if (blocked) return refuse(res, blocked);
    const call = await startCall({ to: c.phone, name: c.name, verified: c.verified, idempotencyKey: `website-call-me-${id}` });
    const createdAt = new Date().toISOString();
    try {
      await save('call-me', {
        id, createdAt, name: c.name, phone: c.phone, verifiedBySms: c.verified, consentText: CONSENT_TEXT, consentAt: c.consentAt,
        ipHash: c.ipHash, callId: call.callId || null, status: call.ok ? 'calling' : 'call_failed', error: call.ok ? null : call.code,
      });
    } catch (err) {
      console.error('[api/call-me] could not save record', err.message);
    }
    if (!call.ok) {
      await notifySlack(`:warning: *Website call request failed* — ${c.name} · ${c.phone}\nPlatform said: ${call.code}`);
      return refuse(res, 'call_failed');
    }
    await limits.countCall(c.phone);
    await notifySlack(`:telephone_receiver: *Tara is calling a website visitor* — ${c.name} · ${c.phone}\ncall: ${call.callId || 'unknown'}`);
    return res.status(200).json({ status: 'calling', callerId: callerId() });
  } finally {
    dialling.delete(c.phone);
  }
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ code: 'method', message: 'Method not allowed' });
  const step = (req.query && req.query.step) || '';
  try {
    if (step === 'start') return await start(req, res);
    if (step === 'verify') return await verify(req, res);
    return res.status(404).json({ code: 'not_found', message: 'Not found' });
  } catch (err) {
    console.error('[api/call-me] failed', err);
    return refuse(res, 'unavailable');
  }
};

// For tests.
module.exports._internal = { normalisePhone, normaliseName, mask, challenges };
