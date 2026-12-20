// Local development server. Mirrors what Vercel does in production:
// - serves index.html for every non-/api route (client-side router)
// - runs the /api/*.js files as plain Express handlers
//
// Usage: npm install && npm run dev   →  http://localhost:3000
const fs = require('fs');
const path = require('path');
const express = require('express');

// Load .env (RESEND_API_KEY, AUTH_TOKEN_SECRET, SLACK_WEBHOOK_URL, ...) if present.
// No extra dependency needed — this is a minimal KEY=VALUE parser. .env is git-ignored;
// on Vercel these same names are set as real Environment Variables instead.
(function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const key = m[1];
    let val = (m[2] || '').trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
})();

const app = express();
// rawBody is kept so api/calendly.js can verify Calendly's HMAC over the exact
// bytes that were signed; re-serialising the parsed object would not match.
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: false }));

// ---- wire up the /api handlers exactly as Vercel would ----
app.all('/api/support', require('./api/support.js'));
app.get('/support', (_req, res) => res.sendFile(path.join(__dirname, 'support.html')));
app.post('/api/requests', require('./api/requests.js'));
// Static path first: /api/requests/approve must not be read as an :id.
app.all('/api/requests/approve', require('./api/requests/approve.js'));
app.post('/api/calendly', require('./api/calendly.js'));
app.get('/api/requests/:id', (req, res) => {
  req.query = { ...req.query, id: req.params.id };
  require('./api/requests/[id].js')(req, res);
});
app.post('/api/consent', require('./api/consent.js'));
app.get('/api/bootstrap', require('./api/bootstrap.js'));
app.post('/api/pricing/access', require('./api/pricing/access.js'));
app.get('/api/pricing/models', require('./api/pricing/models.js'));
app.post('/api/pricing/quotes', require('./api/pricing/quotes.js'));
app.post('/api/call-me/:step', (req, res) => {
  req.query = { ...req.query, step: req.params.step };
  require('./api/call-me/[step].js')(req, res);
});
app.post('/api/auth/:kind', (req, res) => {
  req.query = { ...req.query, kind: req.params.kind };
  require('./api/auth/[kind].js')(req, res);
});

// ---- static site ----
// Optional: set CANONICAL_HOST=www.trufflinnovations.in to 301 every other host name
// (e.g. the bare domain) to it, so search engines index one copy of each page.
const CANONICAL_HOST = process.env.CANONICAL_HOST;
if (CANONICAL_HOST) {
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/') || req.hostname === CANONICAL_HOST || /^(localhost|127\.)/.test(req.hostname)) return next();
    res.redirect(301, 'https://' + CANONICAL_HOST + req.originalUrl);
  });
}
// build.js writes one HTML file per public route (its own title, description,
// canonical and visible view) and lists them in routes/routes.json.
let ROUTE_FILES = {};
try { ROUTE_FILES = JSON.parse(fs.readFileSync(path.join(__dirname, 'routes', 'routes.json'), 'utf8')); } catch (e) {
  console.warn('routes/routes.json missing: run `npm run build`. Every page will get the homepage head.');
}
// Paths the client router shows the homepage (or a dialog over it) for.
const APP_PATHS = new Set(['/login', '/contact', '/contact/submitted', '/request-access', '/request-access/received', '/request-received', '/activate-account', '/invitation-expired', '/invitation-sent', '/forgot-password', '/reset-password', '/reset-expired', '/reset-email-sent', '/reset-complete', '/vision', '/trust', '/platform/evals-studio', '/platform/app-studio', '/service-unavailable']);
app.use('/routes', (_req, res) => res.status(404).end());
// Paths Google already shows in search that have no page of their own: send their
// ranking to a real page instead of letting them turn into 404s.
const MOVED = { '/careers': '/', '/security': '/' };
app.get(Object.keys(MOVED), (req, res) => res.redirect(301, MOVED[req.path]));
app.use(express.static(__dirname, { index: false }));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ message: 'Not found' });
  const p = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
  if (ROUTE_FILES[p]) return res.sendFile(path.join(__dirname, ROUTE_FILES[p]));
  // Unknown paths get a real 404 status (the page still shows the site's 404 view),
  // so search engines do not index them as copies of the homepage.
  const status = p === '/' || APP_PATHS.has(p) ? 200 : 404;
  res.status(status).sendFile(path.join(__dirname, 'index.html'));
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Truffl site running at http://localhost:${port}`));
