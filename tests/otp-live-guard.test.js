const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// Read in a fresh process: the site address is fixed when the module loads.
const devCodesReady = (origin) =>
  execFileSync(process.execPath, ['-e', "process.stdout.write(String(require('./api/_otp.js').otpReady()))"], {
    cwd: path.join(__dirname, '..'),
    env: { PATH: process.env.PATH, OTP_PROVIDER: 'dev', ...(origin ? { SITE_ORIGIN: origin } : {}) },
  }).toString();

test('test phone codes are refused on every live address, including the default', () => {
  for (const origin of [undefined, 'https://truffl.co.in', 'https://www.truffl.co.in/', 'https://trufflinnovations.in', 'https://www.trufflinnovations.in'])
    assert.equal(devCodesReady(origin), 'false', String(origin));
  assert.equal(devCodesReady('http://localhost:3000'), 'true');
});
