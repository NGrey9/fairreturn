import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');

const HTML_FILES = ['index.html', 'privacy.html', 'terms.html', 'support.html'];
const ALL_DOCS_FILES = [...HTML_FILES, 'styles.css', 'app.js', 'favicon.svg'];

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function loadBrowserCalculator() {
  const sandbox = {
    module: { exports: {} },
    exports: {},
    BigInt,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(DOCS_DIR, 'app.js'), 'utf8'), sandbox, {
    filename: 'docs/app.js',
  });
  return sandbox.module.exports;
}

function inspectHtmlDocument(html, fileLabel) {
  assert.match(html, /^<!DOCTYPE html>/i, `${fileLabel}: missing <!DOCTYPE html>`);
  assert.match(html, /<html\b[^>]*\blang="en"/i, `${fileLabel}: missing <html lang="en">`);
  assert.match(html, /<meta\b[^>]*charset="UTF-8"/i, `${fileLabel}: missing UTF-8 charset meta`);
  assert.match(html, /<meta\b[^>]*name="viewport"/i, `${fileLabel}: missing viewport meta`);
  assert.match(html, /<title>[^<]+<\/title>/i, `${fileLabel}: missing <title>`);

  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '<script></script>')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '<style></style>');

  const stack = [];
  const tagRegex = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*?)?\/?>/g;
  let match;
  while ((match = tagRegex.exec(cleaned)) !== null) {
    const full = match[0];
    const tag = match[1].toLowerCase();
    if (VOID_TAGS.has(tag) || full.endsWith('/>')) continue;
    if (full.startsWith('</')) {
      assert.ok(stack.length > 0, `${fileLabel}: unexpected closing tag </${tag}>`);
      const popped = stack.pop();
      assert.equal(popped, tag, `${fileLabel}: mismatched closing tag </${tag}>, expected </${popped}>`);
    } else {
      stack.push(tag);
    }
  }
  assert.deepEqual(stack, [], `${fileLabel}: unclosed HTML tags: ${stack.join(', ')}`);

  const h1Matches = cleaned.match(/<h1\b/gi) || [];
  assert.equal(h1Matches.length, 1, `${fileLabel}: expected exactly 1 <h1>, found ${h1Matches.length}`);

  const ids = new Set();
  const idRegex = /\bid="([^"]+)"/g;
  while ((match = idRegex.exec(cleaned)) !== null) {
    assert.ok(!ids.has(match[1]), `${fileLabel}: duplicate id="${match[1]}"`);
    ids.add(match[1]);
  }

  const refs = [];
  const refRegex = /\b(href|src)="([^"]+)"/g;
  while ((match = refRegex.exec(cleaned)) !== null) {
    refs.push({ attr: match[1], value: match[2] });
  }

  return { ids, refs };
}

function listFilesRecursive(dir, isRoot = true) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (
        entry.name === '.git' ||
        entry.name === 'node_modules' ||
        (isRoot && (entry.name === 'dist' || entry.name === 'data'))
      ) {
        continue;
      }
      results.push(...listFilesRecursive(path.join(dir, entry.name), false));
    } else {
      results.push(path.join(dir, entry.name));
    }
  }
  return results;
}

test('Required OpenSSF, Shopify App, Adversarial Tests, CI & GitHub Pages files exist cleanly', () => {
  const requiredFiles = [
    'LICENSE',
    'README.md',
    'SECURITY.md',
    'CONTRIBUTING.md',
    'CHANGELOG.md',
    '.env.example',
    '.gitignore',
    'shopify.app.toml',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'vitest.config.ts',
    '.github/workflows/ci.yml',
    'src/index.ts',
    'src/config.ts',
    'src/core/money.ts',
    'src/core/rules-engine.ts',
    'src/core/resolution-engine.ts',
    'src/core/rma-ledger.ts',
    'src/core/csv-export.ts',
    'src/shopify/hmac.ts',
    'src/shopify/billing.ts',
    'src/shopify/webhooks.ts',
    'src/server/app.ts',
    'src/server/ui/html-escape.ts',
    'src/server/ui/dashboard.ts',
    'src/server/ui/portal.ts',
    'tests/rules-engine.test.ts',
    'tests/resolution-engine.test.ts',
    'tests/rma-ledger-concurrency.test.ts',
    'tests/csv-export.test.ts',
    'tests/shopify-server-e2e.test.ts',
    'tests/adversarial-multitenant.test.ts',
    'docs/.nojekyll',
    'docs/favicon.svg',
    'docs/styles.css',
    'docs/app.js',
    'docs/index.html',
    'docs/privacy.html',
    'docs/terms.html',
    'docs/support.html',
  ];

  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing required file: ${rel}`);
  }

  assert.equal(fs.statSync(path.join(DOCS_DIR, '.nojekyll')).size, 0, 'docs/.nojekyll must be 0 bytes');
  execFileSync(process.execPath, ['--check', path.join(DOCS_DIR, 'app.js')], { stdio: 'pipe' });
});

test('All 4 docs/ HTML pages have balanced tags, zero broken links, and GitHub Pages subpath-safe ./ URLs', () => {
  const parsedByFile = new Map();

  for (const file of HTML_FILES) {
    const html = fs.readFileSync(path.join(DOCS_DIR, file), 'utf8');
    const parsed = inspectHtmlDocument(html, `docs/${file}`);
    assert.ok(parsed.ids.has('nav-toggle'), `docs/${file}: missing #nav-toggle`);
    assert.ok(parsed.ids.has('primary-nav'), `docs/${file}: missing #primary-nav`);
    parsedByFile.set(file, parsed);
  }

  // Verify Calculator DOM hooks exist on index.html
  const indexIds = parsedByFile.get('index.html').ids;
  for (const hookId of [
    'retention-calc-form',
    'btn-preset-apparel',
    'btn-preset-footwear',
    'btn-preset-outerwear',
    'btn-reset-calc',
    'btn-calculate-retention',
    'input-monthly-orders',
    'input-aov',
    'input-return-rate',
    'input-gross-margin',
    'input-baseline-retention',
    'input-exchange-share',
    'input-store-credit-share',
    'input-bonus-credit',
    'input-exchange-upsell',
    'input-restocking-fee',
    'input-current-tool',
    'calc-verdict',
    'calc-summary',
    'calc-breakdown-body',
  ]) {
    assert.ok(indexIds.has(hookId), `docs/index.html: missing calculator hook #${hookId}`);
  }

  const disallowedHosts = new Set([
    ['example', 'com'].join('.'),
    ['fairreturn', 'example', 'com'].join('.'),
    ['yourstudio', 'com'].join('.'),
    ['buy', 'polar', 'sh'].join('.'),
    ['polar', 'sh'].join('.'),
  ]);

  for (const [file, { ids, refs }] of parsedByFile.entries()) {
    let localLinksCount = 0;

    for (const { attr, value } of refs) {
      assert.ok(!value.startsWith('http://'), `docs/${file}: insecure http:// link ${value}`);
      assert.ok(!value.startsWith('javascript:'), `docs/${file}: forbidden javascript: link ${value}`);
      assert.ok(!value.startsWith('/'), `docs/${file}: root-absolute path breaks /fairreturn/ subpath: ${attr}="${value}"`);

      if (value.startsWith('mailto:')) {
        assert.match(value, /^mailto:nguyennhanqng123@gmail\.com(\?.*)?$/, `docs/${file}: unexpected mailto ${value}`);
        continue;
      }

      if (value.startsWith('https://')) {
        const u = new URL(value);
        assert.ok(!disallowedHosts.has(u.hostname), `docs/${file}: unowned or disallowed host in ${attr}="${value}"`);
        continue;
      }

      if (value.startsWith('#')) {
        assert.ok(ids.has(value.slice(1)), `docs/${file}: broken in-page anchor ${value}`);
        continue;
      }

      assert.ok(value.startsWith('./'), `docs/${file}: local link must start with ./ (${attr}="${value}")`);
      localLinksCount += 1;

      const [targetWithDot, hash] = value.split('#');
      const targetRel = targetWithDot.slice(2);
      assert.ok(fs.existsSync(path.join(DOCS_DIR, targetRel)), `docs/${file}: broken local target ${value}`);
      if (hash && parsedByFile.has(targetRel)) {
        assert.ok(parsedByFile.get(targetRel).ids.has(hash), `docs/${file}: missing cross-page anchor ${value}`);
      }
    }

    assert.ok(localLinksCount >= 6, `docs/${file}: expected ./ local asset and legal portal links`);
  }
});

test('Zero raw HTML sinks, inline handlers/styles, external CDNs, trackers, or fake testimonials in docs/ & server UIs', () => {
  const forbiddenSinks = [
    new RegExp('\\b' + ['inner', 'HTML'].join('') + '\\b', 'i'),
    new RegExp('\\b' + ['outer', 'HTML'].join('') + '\\b', 'i'),
    new RegExp('\\b' + ['insertAdjacent', 'HTML'].join('') + '\\s*\\(', 'i'),
    /\bdocument\.write\s*\(/i,
    /\beval\s*\(/,
    /\bnew\s+Function\s*\(/,
  ];

  for (const rel of ['docs/app.js', 'src/server/ui/dashboard.ts', 'src/server/ui/portal.ts']) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const sink of forbiddenSinks) {
      assert.doesNotMatch(content, sink, `${rel} matched forbidden sink ${sink}`);
    }
    assert.doesNotMatch(content, /\bonclick\s*=/i, `${rel}: inline onclick forbidden`);
    assert.doesNotMatch(content, /\bonchange\s*=/i, `${rel}: inline onchange forbidden`);
    assert.doesNotMatch(content, /\bonsubmit\s*=/i, `${rel}: inline onsubmit forbidden`);
  }

  const forbiddenCdn = [
    /fonts\.googleapis\.com/i,
    /fonts\.gstatic\.com/i,
    /cdnjs\.cloudflare\.com/i,
    /cdn\.jsdelivr\.net/i,
    /unpkg\.com/i,
    /googletagmanager\.com/i,
    /google-analytics\.com/i,
    /connect\.facebook\.net/i,
    /plausible\.io/i,
  ];

  for (const file of ALL_DOCS_FILES) {
    const content = fs.readFileSync(path.join(DOCS_DIR, file), 'utf8');
    for (const pat of forbiddenCdn) {
      assert.doesNotMatch(content, pat, `docs/${file}: matched external CDN/tracker ${pat}`);
    }
  }

  for (const file of HTML_FILES) {
    const html = fs.readFileSync(path.join(DOCS_DIR, file), 'utf8');
    assert.doesNotMatch(html, /\bon[a-z]+\s*=/i, `docs/${file}: inline event handler forbidden`);
    assert.doesNotMatch(html, /\bstyle\s*=/i, `docs/${file}: inline style attribute forbidden`);
    assert.doesNotMatch(html, new RegExp('\\b' + ['inner', 'HTML'].join('') + '\\b', 'i'), `docs/${file}: forbidden HTML sink`);
    assert.doesNotMatch(html, /<script\b[^>]*src="https?:/i, `docs/${file}: external script forbidden`);
    assert.doesNotMatch(html, /<link\b[^>]*href="https?:/i, `docs/${file}: external stylesheet forbidden`);
  }

  const indexHtml = fs.readFileSync(path.join(DOCS_DIR, 'index.html'), 'utf8');
  for (const fakePattern of [
    /50\+\s*happy\s*clients/i,
    /100\+\s*clients\s*served/i,
    /trusted\s+by\s+fortune\s+500/i,
    /as\s+seen\s+in\s+forbes/i,
    /5\.0\/5\s*from\s*\d+\s*reviews/i,
    /client\s+testimonials/i,
  ]) {
    assert.doesNotMatch(indexHtml, fakePattern, `docs/index.html: fabricated testimonial pattern ${fakePattern}`);
  }
});

test('Repository hygiene: zero local paths, placeholders, unowned domains, fake Polar URLs, or GH013 secrets', () => {
  const files = listFilesRecursive(ROOT);
  const forbiddenPatterns = [
    new RegExp(['Make', 'Moneyv2'].join(''), 'i'),
    new RegExp(['C:', 'Users', ''].join('\\\\'), 'i'),
    new RegExp(['d:', 'projects', ''].join('\\\\'), 'i'),
    new RegExp(['tracks', '/'].join(''), 'i'),
    new RegExp('\\b' + ['Y', 'OUR_'].join('') + '[A-Z0-9_]+\\b'),
    new RegExp('\\b' + ['TO', 'DO'].join('') + '\\b'),
    new RegExp('\\b' + ['FIX', 'ME'].join('') + '\\b'),
    new RegExp('\\b' + ['T', 'BD'].join('') + '\\b'),
    new RegExp(['example', '\\.com'].join(''), 'i'),
    new RegExp(['buy\\.', 'polar\\.sh'].join(''), 'i'),
    new RegExp(['polar', '_cl_'].join(''), 'i'),
    new RegExp(['sh', 'pat_'].join('') + '[A-Za-z0-9_]+'),
    new RegExp(['sh', 'pss_'].join('') + '[A-Za-z0-9_]+'),
    new RegExp(['sh', 'pca_'].join('') + '[A-Za-z0-9_]+'),
    new RegExp(['gh', 'p_'].join('') + '[A-Za-z0-9]{20,}'),
    new RegExp(['github', '_pat_'].join('') + '[A-Za-z0-9_]{20,}'),
    new RegExp(['AK', 'IA'].join('') + '[0-9A-Z]{16}'),
    new RegExp(['sk_', 'live_'].join('') + '[A-Za-z0-9]{16,}'),
    new RegExp(['@coord', 'inator|@veri', 'fier|swarm_', 'wait|read_', 'board'].join(''), 'i'),
  ];

  for (const fullPath of files) {
    if (path.basename(fullPath) === 'package-lock.json') continue;
    const content = fs.readFileSync(fullPath, 'utf8');
    const rel = path.relative(ROOT, fullPath);
    for (const pat of forbiddenPatterns) {
      assert.doesNotMatch(content, pat, `${rel}: matched forbidden hygiene pattern ${pat}`);
    }
  }

  const license = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
  assert.ok(license.includes('MIT License'), 'LICENSE missing MIT header');
  assert.ok(license.includes('2026 Nguyen Thanh Nhan / VeriStack Studio'), 'LICENSE missing copyright holder');

  for (const rel of [
    'README.md',
    'docs/index.html',
    'docs/privacy.html',
    'docs/terms.html',
    'docs/support.html',
  ]) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(text.includes('Nguyen Thanh Nhan'), `${rel}: missing maintainer name`);
    assert.ok(text.includes('nguyennhanqng123@gmail.com'), `${rel}: missing real email`);
    assert.ok(text.includes('https://github.com/NGrey9/fairreturn'), `${rel}: missing repo URL`);
    assert.ok(text.includes('https://ngrey9.github.io/veristack-studio/'), `${rel}: missing studio URL`);
  }
});

test('docs/app.js Client-Side Return-to-Exchange Margin Calculator computes exact BigInt integer cents and matches core money.ts', async () => {
  const calc = loadBrowserCalculator();

  // 1. Exact BigInt symmetric half-up rounding checks
  assert.equal(calc.divideBigIntHalfUp(1n, 2n), 1n);
  assert.equal(calc.divideBigIntHalfUp(-1n, 2n), -1n);
  assert.equal(calc.toCentsBigInt('19.99'), 1999n);
  assert.equal(calc.toCentsBigInt('1.005'), 101n);
  assert.equal(calc.formatCentsBigInt(1234567n), '$12,345.67');
  assert.equal(calc.formatCentsBigInt(-505n), '-$5.05');

  // 2. Default DTC Apparel preset (2500 orders * 18% = 450 RMAs * $120 = $54,000 pool)
  const apparel = calc.calculateRetentionModel(calc.PRESETS.apparel);
  assert.equal(apparel.monthlyRmas, 450n);
  assert.equal(apparel.totalReturnMerchandiseCents, 5_400_000n);
  assert.equal(apparel.baselineRetainedRmas, 68n); // 450 * 15% = 67.5 -> 68 half-up
  assert.equal(apparel.exchangeRmas, 135n); // 450 * 30%
  assert.equal(apparel.storeCreditRmas, 113n); // 450 * 25% = 112.5 -> 113 half-up
  assert.equal(apparel.refundRmas, 202n); // 450 - 135 - 113
  assert.equal(apparel.exchangeUpsellCents, 162_000n); // 135 * $12
  assert.equal(apparel.storeCreditMerchandiseCents, 1_356_000n); // 113 * $120
  assert.equal(apparel.bonusCreditFaceValueCents, 135_600n); // 10% strictly on eligible merchandise
  assert.equal(apparel.bonusCreditCogsCostCents, 47_460n); // 35% COGS * $1,356
  assert.equal(apparel.restockingFeesRecoveredCents, 242_400n); // 10% of 202 * $120
  assert.equal(apparel.fairReturnPlanMonthlyCents, 4900n); // Pro Flat ($49/mo) for >150 RMAs
  assert.equal(apparel.monthlySoftwareSavingsCents, 10_600n); // $155 - $49 = $106
  assert.equal(apparel.shareClamped, false);
  assert.ok(apparel.annualNetMarginGainCents > 0n);

  // 3. Clamping when exchange + store credit > 100%
  const clamped = calc.calculateRetentionModel({
    ...calc.PRESETS.apparel,
    exchangeSharePct: '70',
    storeCreditSharePct: '50',
  });
  assert.equal(clamped.shareClamped, true);
  assert.equal(clamped.exchangeRmas + clamped.storeCreditRmas, clamped.monthlyRmas);
  assert.equal(clamped.refundRmas, 0n);

  // 4. Starter tier auto-selection for <= 150 RMAs/month (Outerwear preset: 600 * 16% = 96 RMAs)
  const outerwear = calc.calculateRetentionModel(calc.PRESETS.outerwear);
  assert.equal(outerwear.monthlyRmas, 96n);
  assert.equal(outerwear.fairReturnPlanName, 'Starter ($19/mo)');
  assert.equal(outerwear.fairReturnPlanMonthlyCents, 1900n);

  // 5. Cross-verify BigInt rounding parity against compiled dist/core/money.js
  const distMoneyPath = path.join(ROOT, 'dist', 'core', 'money.js');
  if (fs.existsSync(distMoneyPath)) {
    const coreMoney = await import(pathToFileURL(distMoneyPath).href);
    assert.equal(calc.divideBigIntHalfUp(1005n, 10n), coreMoney.divideBigIntHalfUp(1005n, 10n));
    assert.equal(Number(calc.toCentsBigInt('100.05')), coreMoney.toCents('100.05'));
    assert.equal(Number(calc.toCentsBigInt('1.005')), coreMoney.toCents('1.005'));
  }
});
