const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createSupportHandler } = require('../api/support');
const valid = {
  topic: 'MCP connector',
  email: 'reviewer@example.com',
  client: 'Claude',
  message: '<private>\nConnect failed',
  key: crypto.randomUUID(),
};
const headers = {
  'content-type': 'application/json',
  origin: 'https://build.trufflinnovations.in',
};
function call(
  handler,
  body = valid,
  method = 'POST',
  requestHeaders = headers,
) {
  const response = {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.code = code;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
    end() {
      return this;
    },
  };
  return handler({ method, headers: requestHeaders, body }, response);
}
test('both sites can submit to the support inbox with a stable receipt and escaped text', async () => {
  const calls = [];
  const handler = createSupportHandler(async (data) => {
    calls.push(data);
    return { sent: true };
  });
  const first = await call(handler);
  const second = await call(handler, valid, 'POST', {
    ...headers,
    origin: 'https://trufflinnovations.in',
  });
  assert.equal(first.code, 200);
  assert.deepEqual(second.body, first.body);
  assert.equal(calls[0].to, 'as@trufflinnovations.in');
  assert.equal(calls[0].replyTo, valid.email);
  assert.match(calls[0].html, /&lt;private&gt;<br>/);
  assert.equal(calls[1].idempotencyKey, calls[0].idempotencyKey);
  assert.match(calls[0].subject, new RegExp(first.body.reference));
  assert.equal(
    (await call(handler, { ...valid, message: 'Another issue' })).body
      .reference === first.body.reference,
    false,
  );
});
test('the form works from every live address of the website and the app', async () => {
  const handler = createSupportHandler(async () => ({ sent: true }));
  for (const host of ['truffl.co.in', 'www.truffl.co.in', 'trufflinnovations.in', 'www.trufflinnovations.in', 'build.truffl.co.in', 'build.trufflinnovations.in']) {
    const response = await call(handler, {}, 'OPTIONS', { ...headers, origin: `https://${host}` });
    assert.equal(response.code, 204, host);
  }
  for (const origin of ['http://truffl.co.in', 'https://truffl.co.in.example', 'https://x.truffl.co.in'])
    assert.equal((await call(handler, {}, 'OPTIONS', { ...headers, origin })).code, 403, origin);
});
test('invalid requests, disallowed origins and preflight never send mail', async () => {
  const handler = createSupportHandler(() =>
    assert.fail('unexpected delivery'),
  );
  assert.equal((await call(handler, {}, 'POST')).code, 400);
  assert.equal(
    (await call(handler, { ...valid, email: 'a@b.co\nCc: x@example.com' }))
      .code,
    400,
  );
  assert.equal(
    (
      await call(handler, valid, 'POST', {
        ...headers,
        origin: 'https://other.example',
      })
    ).code,
    403,
  );
  const preflight = await call(handler, {}, 'OPTIONS');
  assert.equal(preflight.code, 204);
  assert.equal(
    preflight.headers['Access-Control-Allow-Origin'],
    headers.origin,
  );
  assert.equal((await call(handler, {}, 'GET')).code, 405);
});
test('provider failure returns no receipt and repeated sends are bounded', async () => {
  let time = 1;
  const handler = createSupportHandler(
    async () => ({ sent: false }),
    () => time,
  );
  for (let i = 0; i < 8; i++) {
    const response = await call(handler);
    assert.equal(response.code, 503);
    assert.equal(response.body.reference, undefined);
  }
  assert.equal((await call(handler)).code, 429);
  time += 3600000;
  assert.equal((await call(handler)).code, 503);
});
