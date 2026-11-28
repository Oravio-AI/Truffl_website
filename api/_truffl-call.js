// Starts one outbound call on the Truffl platform through its public API
// (POST /v1/outbound-calls, docs/integrations/api-overview.md in Oravio-AI/Truffl).
//
// Needs, in .env:
//   TRUFFL_API_KEY     a Truffl Internal workspace key with outbound_calls:create
//   CALL_ME_AGENT_ID   the agent that calls (Tara: botdef_1afb3e0a-…)
// and, on the platform, Settings > Developer > "Outbound calls API" switched on.
const { AUTH_ORIGIN } = require('./_config.js');

const API_ORIGIN = (process.env.TRUFFL_API_ORIGIN || AUTH_ORIGIN).replace(/\/+$/, '');

const callReady = () => Boolean(process.env.TRUFFL_API_KEY && process.env.CALL_ME_AGENT_ID);

async function startCall({ to, name, verified = false, idempotencyKey }) {
  if (!callReady()) return { ok: false, code: 'not_configured' };
  let resp;
  try {
    resp = await fetch(`${API_ORIGIN}/v1/outbound-calls`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.TRUFFL_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        agent_id: process.env.CALL_ME_AGENT_ID,
        to,
        variables: {
          caller_name: name,
          call_source: verified
            ? 'The caller asked for this call on the trufflinnovations.in homepage and confirmed their number with an SMS code.'
            : 'The caller asked for this call on the trufflinnovations.in homepage.',
        },
        reference: 'website-call-me',
      }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    console.error('[truffl-call] request failed', err.message);
    return { ok: false, code: 'unreachable' };
  }
  let body = {};
  try { body = await resp.json(); } catch { /* keep {} */ }
  if (resp.status === 202) return { ok: true, callId: body.call_id || null, status: body.status || null };
  const code = String(body.error || body.code || `http_${resp.status}`);
  console.error('[truffl-call] refused', resp.status, code);
  return { ok: false, code, httpStatus: resp.status };
}

module.exports = { startCall, callReady };
