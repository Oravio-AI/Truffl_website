#!/usr/bin/env node
// Assembles the site from src/. Edit files in src/, never the generated output.
//   node build.js          → writes index.html, routes/*.html, assets/generated/*,
//                            sitemap.xml, robots.txt and llms.txt
//   node build.js --check  → exits 1 if index.html is stale
//
// Search engines read only the first part of a large HTML file (Googlebot indexes the
// first 2 MB), so the build keeps each page's own text near the top:
//   1. Large inline base64 images are written to assets/generated/ and linked by URL.
//   2. Every route in src/seo.json gets its own HTML file with its own <title>,
//      description, canonical URL, Open Graph tags and JSON-LD, and with its view
//      already shown, so a crawler that runs no JavaScript still sees that page's text.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = __dirname, SRC = path.join(ROOT, 'src');
const read = f => fs.readFileSync(path.join(SRC, f), 'utf8');
const INCLUDE = /<!-- @include ([\w./-]+) -->/g;
function expand(txt, depth = 0) {
  if (depth > 10) throw new Error('include nesting too deep');
  return txt.replace(INCLUDE, (_, f) => expand(read(f), depth + 1));
}
const m = JSON.parse(read('manifest.json'));
const seo = JSON.parse(read('seo.json'));
let out = read(m.head);
for (const p of m.parts) {
  const body = p.file.endsWith('.html') ? expand(read(p.file)) : read(p.file);
  out += (p.open || '') + body + (p.close || '') + (p.after || '');
}
out += read(m.tail);

// ---- 1. move large inline images out of the HTML ----
const GEN = path.join(ROOT, 'assets', 'generated');
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'video/webm': 'webm' };
const MIN_INLINE = 32 * 1024; // smaller images stay inline: they cost little and save a request
const assets = new Map();
out = out.replace(/data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/g, (all, type, b64) => {
  if (b64.length < MIN_INLINE || !EXT[type]) return all;
  const buf = Buffer.from(b64, 'base64');
  const name = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) + '.' + EXT[type];
  assets.set(name, buf);
  return '/assets/generated/' + name;
});

// ---- 2. head tags per route ----
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const jsonLd = o => '<script type="application/ld+json">' + JSON.stringify(o).replace(/</g, '\\u003c') + '</script>';
const org = {
  '@type': 'Organization', '@id': seo.origin + '/#organization',
  name: seo.siteName, alternateName: seo.alternateNames, legalName: seo.legalName,
  url: seo.origin + '/', logo: seo.origin + '/favicon.svg', description: seo.summary,
  email: seo.email, telephone: seo.telephone, sameAs: seo.sameAs,
  address: { '@type': 'PostalAddress', addressCountry: 'IN' }
};
const site = {
  '@type': 'WebSite', '@id': seo.origin + '/#website', url: seo.origin + '/',
  name: seo.siteName, alternateName: seo.alternateNames, publisher: { '@id': org['@id'] }, inLanguage: 'en-IN'
};
const app = {
  '@type': 'SoftwareApplication', '@id': seo.origin + '/#software', name: 'Truffl Voice AI',
  alternateName: seo.alternateNames, applicationCategory: 'BusinessApplication',
  applicationSubCategory: 'Voice AI agent platform', operatingSystem: 'Web',
  url: seo.origin + '/', description: seo.summary, publisher: { '@id': org['@id'] }
};
const titles = Object.fromEntries(seo.routes.map(r => [r.view, r.title]));

// FAQ entries are read from the view's own <details><summary>…</summary><div>…</div></details>
// blocks, so the FAQPage schema always matches the text visitors see.
const plain = s => s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
function faqFor(view) {
  const start = out.indexOf(`<div id="v-${view}"`);
  if (start < 0) return [];
  const chunk = out.slice(start).split(new RegExp(`<div id="v-(?!${view}")`))[0];
  return [...chunk.matchAll(/<details><summary>([\s\S]*?)<\/summary><div>([\s\S]*?)<\/div><\/details>/g)]
    .map(m => ({ '@type': 'Question', name: plain(m[1]), acceptedAnswer: { '@type': 'Answer', text: plain(m[2]) } }));
}

function headFor(r) {
  const url = seo.origin + (r.path === '/' ? '/' : r.path);
  const page = { '@type': 'WebPage', '@id': url + '#webpage', url, name: r.title, description: r.description, isPartOf: { '@id': site['@id'] }, about: { '@id': org['@id'] }, inLanguage: 'en-IN' };
  const graph = r.view === 'home' ? [org, site, app, page] : [org, page];
  if (r.type === 'article') {
    graph.push({ '@type': 'Article', '@id': url + '#article', headline: r.title.replace(/ \| Truffl$/, ''), description: r.description,
      mainEntityOfPage: { '@id': page['@id'] }, author: { '@id': org['@id'] }, publisher: { '@id': org['@id'] },
      dateModified: r.modified, datePublished: r.published || r.modified, inLanguage: 'en-IN' });
  }
  const faq = faqFor(r.view);
  if (faq.length) graph.push({ '@type': 'FAQPage', '@id': url + '#faq', mainEntity: faq, isPartOf: { '@id': page['@id'] } });
  return [
    `<title>${esc(r.title)}</title>`,
    `<meta name="description" content="${esc(r.description)}">`,
    `<link rel="canonical" href="${esc(url)}">`,
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`,
    `<meta name="robots" content="index, follow, max-image-preview:large">`,
    `<meta property="og:site_name" content="${esc(seo.siteName)}">`,
    `<meta property="og:title" content="${esc(r.title)}">`,
    `<meta property="og:description" content="${esc(r.description)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:locale" content="en_IN">`,
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${esc(r.title)}">`,
    `<meta name="twitter:description" content="${esc(r.description)}">`,
    jsonLd({ '@context': 'https://schema.org', '@graph': graph }),
    `<script>window.TRUFFL_TITLES=${JSON.stringify(titles).replace(/</g, '\\u003c')};</script>`
  ].join('\n');
}
// The head block written by hand in document-head.html, from <title> to og:type.
const HEAD_BLOCK = /<title>[\s\S]*?<meta property="og:type" content="website">/;
if (!HEAD_BLOCK.test(out)) throw new Error('document-head.html no longer has the <title>…og:type block build.js replaces');

function pageFor(r) {
  let html = out.replace(HEAD_BLOCK, () => headFor(r));
  if (r.view !== 'home') {
    html = html.replace('<div id="v-home" class="view on">', '<div id="v-home" class="view">');
    const open = new RegExp(`<div id="v-${r.view}" class="view(?: [^"]*)?"`);
    if (!open.test(html)) throw new Error(`view v-${r.view} not found for ${r.path}`);
    html = html.replace(open, s => s.replace(/class="view/, 'class="view on'));
  }
  return html;
}

const home = seo.routes.find(r => r.view === 'home');
const index = pageFor(home);
const dest = path.join(ROOT, 'index.html');
if (process.argv.includes('--check')) {
  const cur = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : '';
  if (cur !== index) { console.error('index.html is stale — run `npm run build`'); process.exit(1); }
  console.log('index.html is up to date'); process.exit(0);
}

fs.mkdirSync(GEN, { recursive: true });
for (const [name, buf] of assets) fs.writeFileSync(path.join(GEN, name), buf);
fs.writeFileSync(dest, index);
const ROUTES = path.join(ROOT, 'routes');
fs.rmSync(ROUTES, { recursive: true, force: true });
fs.mkdirSync(ROUTES, { recursive: true });
const routeMap = {};
for (const r of seo.routes) {
  if (r.view === 'home') continue;
  const file = r.path.slice(1).replace(/\//g, '__') + '.html';
  fs.writeFileSync(path.join(ROUTES, file), pageFor(r));
  routeMap[r.path] = 'routes/' + file;
}
fs.writeFileSync(path.join(ROUTES, 'routes.json'), JSON.stringify(routeMap, null, 1));

// ---- 3. sitemap, robots, llms.txt ----
const today = new Date().toISOString().slice(0, 10);
fs.writeFileSync(path.join(ROOT, 'sitemap.xml'),
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  seo.routes.map(r => `  <url><loc>${seo.origin}${r.path}</loc><lastmod>${r.modified || today}</lastmod><priority>${r.priority}</priority></url>`).join('\n') +
  '\n</urlset>\n');
fs.writeFileSync(path.join(ROOT, 'robots.txt'),
  `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${seo.origin}/sitemap.xml\n`);
const main = seo.routes.filter(r => parseFloat(r.priority) >= 0.8);
const legal = seo.routes.filter(r => parseFloat(r.priority) < 0.8);
fs.writeFileSync(path.join(ROOT, 'llms.txt'),
  `# ${seo.siteName}\n\n> ${seo.summary} Truffl is operated by ${seo.legalName}, India. Also known as: ${seo.alternateNames.join(', ')}.\n\n` +
  `## Pages\n\n` + main.map(r => `- [${r.title}](${seo.origin}${r.path}): ${r.description}`).join('\n') +
  `\n\n## Product workspace\n\n- [Truffl workspace](https://build.trufflinnovations.in/): build voice agents, run workflows and review calls (sign-in required)\n- [Truffl MCP docs](https://build.trufflinnovations.in/docs/mcp)\n\n` +
  `## Contact\n\n- Email: ${seo.email}\n- Phone: ${seo.telephone}\n\n## Policies\n\n` +
  legal.map(r => `- [${r.title}](${seo.origin}${r.path})`).join('\n') + '\n');

const mb = n => (n / 1024 / 1024).toFixed(2) + ' MB';
console.log(`index.html written (${mb(Buffer.byteLength(index))} from ${m.parts.length} parts; ${assets.size} image(s) moved to assets/generated/)`);
console.log(`${Object.keys(routeMap).length} route pages, sitemap.xml, robots.txt and llms.txt written`);
