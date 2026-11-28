// One-time SMS codes for "Make a phone call" on the homepage.
//
// The provider sends the code and checks it; this site never stores the code
// itself (except the local "dev" provider, which exists only for a preview on
// a laptop). Pick the provider with OTP_PROVIDER:
//
//   (unset) / off  -> no codes are sent; the endpoint answers "not available".
//   dev            -> prints the code to the server log. Refused on the live
//                     site (SITE_ORIGIN = https://trufflinnovations.in).
//   msg91          -> MSG91 SendOTP v5 (docs.msg91.com/otp/sendotp, /otp/verify-otp).
//                     Needs MSG91_AUTHKEY and MSG91_OTP_TEMPLATE_ID: an OTP template
//                     containing ##OTP##, mapped to a DLT-approved template.
//   twilio         -> Twilio Verify v2 (twilio.com/docs/verify/api). Needs
//                     TWILIO_VERIFY_SERVICE_SID (VA…) and either TWILIO_API_KEY_SID +
//                     TWILIO_API_KEY_SECRET, or TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN.
//                     The code length is set on the Verify service (4–10 digits).
//
// Each provider has: send(phoneE164) -> { ok, ref, reason } and
// check(phoneE164, ref, code) -> { ok, reason: wrong | expired | locked | unavailable }.
const crypto = require('crypto');
const { SITE_ORIGIN } = require('./_config.js');

const devCodes = new Map(); // ref -> { phone, code, expiresAt }

const MSG91_ORIGIN = (process.env.MSG91_API_ORIGIN || 'https://control.msg91.com').replace(/\/+$/, '');
const msg91Mobile = (e164) => e164.replace(/^\+/, ''); // "international format with country code": 919876543210
async function msg91(method, path, params) {
  const url = `${MSG91_ORIGIN}${path}?${new URLSearchParams(params)}`;
  const resp = await fetch(url, {
    method,
    // The key goes in a header, never in the URL, so it stays out of access logs.
    headers: { authkey: process.env.MSG91_AUTHKEY, 'content-type': 'application/json' },
    ...(method === 'POST' ? { body: '{}' } : {}),
    signal: AbortSignal.timeout(10000),
  });
  let body = {};
  try { body = await resp.json(); } catch { /* keep {} */ }
  return { status: resp.status, body };
}

const TWILIO_ORIGIN = (process.env.TWILIO_VERIFY_API_ORIGIN || 'https://verify.twilio.com').replace(/\/+$/, '');
function twilioAuth() {
  const user = process.env.TWILIO_API_KEY_SID || process.env.TWILIO_ACCOUNT_SID;
  const pass = process.env.TWILIO_API_KEY_SID ? process.env.TWILIO_API_KEY_SECRET : process.env.TWILIO_AUTH_TOKEN;
  return user && pass ? `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` : null;
}
async function twilio(path, form) {
  const resp = await fetch(`${TWILIO_ORIGIN}/v2/Services/${encodeURIComponent(process.env.TWILIO_VERIFY_SERVICE_SID)}/${path}`, {
    method: 'POST',
    headers: { Authorization: twilioAuth(), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(10000),
  });
  let body = {};
  try { body = await resp.json(); } catch { /* keep {} */ }
  return { status: resp.status, body };
}

const PROVIDERS = {
  twilio: {
    available: () => Boolean(process.env.TWILIO_VERIFY_SERVICE_SID && twilioAuth()),
    async send(phone) {
      const { status, body } = await twilio('Verifications', { To: phone, Channel: 'sms' });
      if ((status === 200 || status === 201) && body.status === 'pending') return { ok: true, ref: String(body.sid || '') };
      console.error('[otp:twilio] send refused', status, body.code || '', body.message || '');
      if (status === 401 || status === 403) return { ok: false, reason: 'unavailable' };
      if (status === 429) return { ok: false, reason: 'rate_limited' }; // 60203 max send attempts
      return { ok: false, reason: 'send_failed' };
    },
    // Checked by number: a resend within 10 minutes reuses the same pending verification.
    async check(phone, _ref, code) {
      const { status, body } = await twilio('VerificationCheck', { To: phone, Code: code });
      if (status === 200 && body.status === 'approved') return { ok: true };
      if (status === 200 && body.status === 'pending') return { ok: false, reason: 'wrong' };
      if (status === 200 && body.status === 'max_attempts_reached') return { ok: false, reason: 'locked' };
      if (status === 200) return { ok: false, reason: 'expired' }; // canceled, expired, deleted, failed
      // Twilio deletes a verification once it expires, is approved or runs out of checks: 404.
      if (status === 404) return { ok: false, reason: 'expired' };
      if (status === 429) return { ok: false, reason: 'locked' }; // 60202 max check attempts
      if (status === 400) return { ok: false, reason: 'wrong' }; // 60200, e.g. a code of the wrong length
      console.error('[otp:twilio] check refused', status, body.code || '', body.message || '');
      return { ok: false, reason: 'unavailable' };
    },
  },
  msg91: {
    available: () => Boolean(process.env.MSG91_AUTHKEY && process.env.MSG91_OTP_TEMPLATE_ID),
    async send(phone) {
      const { status, body } = await msg91('POST', '/api/v5/otp', {
        template_id: process.env.MSG91_OTP_TEMPLATE_ID,
        mobile: msg91Mobile(phone),
        otp_length: '6',
        otp_expiry: '10', // minutes; matches the 10-minute challenge on this site
      });
      if (status === 200 && body.type === 'success') return { ok: true, ref: String(body.request_id || '') };
      console.error('[otp:msg91] send refused', status, body.message || body.type || '');
      return { ok: false, reason: status === 401 ? 'unavailable' : 'send_failed' };
    },
    // MSG91 checks by mobile number; a newer SendOTP to the same number replaces the code.
    async check(phone, _ref, code) {
      const { status, body } = await msg91('GET', '/api/v5/otp/verify', { otp: code, mobile: msg91Mobile(phone) });
      if (status === 200 && body.type === 'success') return { ok: true };
      // Wrong, expired or unknown codes still come back as HTTP 200 with type "error".
      const message = String(body.message || '').toLowerCase();
      if (status !== 200) {
        console.error('[otp:msg91] verify refused', status, body.message || '');
        return { ok: false, reason: 'unavailable' };
      }
      if (message.includes('expired')) return { ok: false, reason: 'expired' };
      return { ok: false, reason: 'wrong' };
    },
  },

  dev: {
    available: () => !/^https:\/\/(www\.)?trufflinnovations\.in$/.test(SITE_ORIGIN),
    async send(phone) {
      const ref = crypto.randomUUID();
      const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
      devCodes.set(ref, { phone, code, expiresAt: Date.now() + 10 * 60 * 1000 });
      console.log(`[otp:dev] code for ${phone} is ${code}`);
      return { ok: true, ref };
    },
    async check(phone, ref, code) {
      const entry = devCodes.get(ref);
      if (!entry || entry.phone !== phone || entry.expiresAt < Date.now()) return { ok: false, reason: 'expired' };
      if (entry.code !== code) return { ok: false, reason: 'wrong' };
      devCodes.delete(ref);
      return { ok: true };
    },
  },
};

function provider() {
  const name = String(process.env.OTP_PROVIDER || 'off').toLowerCase();
  const p = PROVIDERS[name];
  return p && p.available() ? p : null;
}

async function sendCode(phone) {
  const p = provider();
  if (!p) return { ok: false, reason: 'unavailable' };
  try {
    return await p.send(phone);
  } catch (err) {
    console.error('[otp] send failed', err.message);
    return { ok: false, reason: 'unavailable' };
  }
}

async function checkCode(phone, ref, code) {
  const p = provider();
  if (!p) return { ok: false, reason: 'unavailable' };
  try {
    return await p.check(phone, ref, code);
  } catch (err) {
    console.error('[otp] check failed', err.message);
    return { ok: false, reason: 'unavailable' };
  }
}

module.exports = { sendCode, checkCode, otpReady: () => Boolean(provider()) };
