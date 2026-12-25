// The private support mailbox is the ticket queue. No public ticket-read endpoint.
const { isIP } = require('node:net');
const { createHash } = require('node:crypto');
const { sendEmail } = require('./_email');
const { SITE_ORIGIN, AUTH_ORIGIN, LIVE_SITE_ORIGINS, LIVE_APP_ORIGINS } = require('./_config');

const categories = new Set([
  'MCP connector',
  'Account and workspace',
  'Agents and calls',
  'Campaigns and integrations',
  'Billing',
  'General support',
]);
const recipients = 'as@trufflinnovations.in';
const origins = new Set([SITE_ORIGIN, AUTH_ORIGIN, ...LIVE_SITE_ORIGINS, ...LIVE_APP_ORIGINS]);
const hour = 60 * 60 * 1000;
const escape = (value) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  );

function createSupportHandler(deliver = sendEmail, now = Date.now) {
  let resets = 0,
    total = 0;
  const counts = new Map();
  return async function support(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Origin');
    const origin = req.headers.origin;
    if (origin && !origins.has(origin))
      return res
        .status(403)
        .json({ message: 'Open the Truffl support form and try again.' });
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'POST');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      return res.status(204).end();
    }
    if (req.method !== 'POST')
      return res.status(405).json({ message: 'Use the support form.' });
    if (!/^application\/json\b/i.test(req.headers['content-type'] || ''))
      return res.status(415).json({ message: 'Send JSON.' });
    const body = req.body || {};
    const read = (key) =>
      typeof body[key] === 'string' ? body[key].trim() : '';
    const email = read('email'),
      topic = read('topic'),
      message = read('message'),
      client = read('client'),
      key = read('key');
    if (
      !categories.has(topic) ||
      !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ||
      email.length > 254 ||
      !message ||
      message.length > 3000 ||
      client.length > 80 ||
      !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(
        key,
      )
    ) {
      return res
        .status(400)
        .json({
          message:
            'Check your topic, reply email, and description (up to 3,000 characters).',
        });
    }
    if (now() >= resets) {
      resets = now() + hour;
      total = 0;
      counts.clear();
    }
    // Nginx overwrites X-Real-IP on the website host. Direct peers cannot supply it.
    const peer = req.socket?.remoteAddress;
    const proxied = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer);
    const forwarded = req.headers['x-real-ip'];
    const ip =
      proxied && typeof forwarded === 'string' && isIP(forwarded)
        ? forwarded
        : peer;
    const address = 'ip:' + (ip || 'unknown');
    const sender = 'email:' + email.toLowerCase();
    if (
      total >= 200 ||
      (counts.get(sender) || 0) >= 8 ||
      (counts.get(address) || 0) >= 20
    ) {
      res.setHeader('Retry-After', String(Math.ceil((resets - now()) / 1000)));
      return res
        .status(429)
        .json({
          message:
            'Too many requests. Please use the direct contact details or try again later.',
        });
    }
    total++;
    counts.set(address, (counts.get(address) || 0) + 1);
    counts.set(sender, (counts.get(sender) || 0) + 1);
    const reference =
      'TR-' +
      createHash('sha256')
        .update(JSON.stringify([key, email, topic, client, message]))
        .digest('hex')
        .slice(0, 18)
        .toUpperCase();
    const result = await deliver({
      to: recipients,
      replyTo: email,
      subject: '[' + reference + '] ' + topic,
      html:
        '<p>' +
        escape(email) +
        (client ? ' · ' + escape(client) : '') +
        '</p><p>' +
        escape(message).replace(/\n/g, '<br>') +
        '</p>',
      idempotencyKey: 'support-' + reference,
    });
    if (!result.sent)
      return res
        .status(503)
        .json({
          message:
            'Delivery could not be confirmed. Retry with the same details or email Ayushi directly.',
        });
    return res.status(200).json({ reference });
  };
}
module.exports = createSupportHandler();
module.exports.createSupportHandler = createSupportHandler;
