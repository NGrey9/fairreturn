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

const STRICT_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'self'; object-src 'none';";

test('All 4 docs/ HTML pages have Strict CSP, balanced tags, zero broken links, and GitHub Pages subpath-safe ./ URLs', () => {
  const parsedByFile = new Map();

  for (const file of HTML_FILES) {
    const html = fs.readFileSync(path.join(DOCS_DIR, file), 'utf8');
    const parsed = inspectHtmlDocument(html, `docs/${file}`);
    assert.ok(
      html.includes(`http-equiv="Content-Security-Policy" content="${STRICT_CSP}"`),
      `docs/${file}: missing exact Strict CSP meta tag`,
    );
    assert.ok(parsed.ids.has('nav-toggle'), `docs/${file}: missing #nav-toggle`);
    assert.ok(parsed.ids.has('primary-nav'), `docs/${file}: missing #primary-nav`);
    parsedByFile.set(file, parsed);
  }

  // Verify v1.1.0 Workbench DOM hooks exist on index.html
  const indexIds = parsedByFile.get('index.html').ids;
  for (const hookId of [
    'retention-calc-form',
    'btn-preset-apparel',
    'btn-preset-electronics',
    'btn-preset-exchange-first',
    'btn-reset-calc',
    'btn-calculate-retention',
    'btn-apply-optimal-bonus',
    'btn-export-json',
    'btn-export-html',
    'btn-print-report',
    'preset-context-note',
    'input-store-name',
    'input-monthly-orders',
    'input-aov',
    'input-return-rate',
    'input-gross-margin',
    'input-return-shipping',
    'input-salvage-rate',
    'input-baseline-retention',
    'input-exchange-share',
    'input-store-credit-share',
    'input-bonus-credit',
    'input-exchange-upsell',
    'input-restocking-fee',
    'input-current-tool',
    'calc-verdict',
    'calc-summary',
    'calc-logistics-summary',
    'calc-breakeven-note',
    'calc-optimizer-body',
    'calc-breakdown-body',
  ]) {
    assert.ok(indexIds.has(hookId), `docs/index.html: missing v1.1.0 workbench hook #${hookId}`);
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

test('docs/app.js v1.1.0 Margin Recovery Workbench computes exact BigInt cents, 3 presets, optimal bonus %, and XSS-safe CFO exports', async () => {
  const calc = loadBrowserCalculator();

  // 1. Exact BigInt symmetric half-up rounding checks
  assert.equal(calc.WORKBENCH_VERSION, '1.1.0');
  assert.equal(calc.divideBigIntHalfUp(1n, 2n), 1n);
  assert.equal(calc.divideBigIntHalfUp(-1n, 2n), -1n);
  assert.equal(calc.toCentsBigInt('19.99'), 1999n);
  assert.equal(calc.toCentsBigInt('1.005'), 101n);
  assert.equal(calc.formatCentsBigInt(1234567n), '$12,345.67');
  assert.equal(calc.formatCentsBigInt(-505n), '-$5.05');

  // 2. Preset 1: DTC Apparel Store (28% Return Rate · Wardrobing Drain)
  // 2500 * 28% = 700 RMAs * $120 = $84,000 return pool; 35% COGS = $29,400; 72% salvage = $21,168; write-down = $8,232
  const apparel = calc.calculateRetentionModel(calc.PRESETS.apparel);
  assert.equal(apparel.monthlyRmas, 700n);
  assert.equal(apparel.totalReturnMerchandiseCents, 8_400_000n);
  assert.equal(apparel.baselineRetainedRmas, 98n); // 700 * 14%
  assert.equal(apparel.exchangeRmas, 224n); // 700 * 32%
  assert.equal(apparel.storeCreditRmas, 182n); // 700 * 26%
  assert.equal(apparel.refundRmas, 294n); // 700 - 224 - 182
  assert.equal(apparel.totalReturnShippingCents, 1_015_000n); // 700 * $14.50 = $10,150.00
  assert.equal(apparel.totalReturnedCogsCents, 2_940_000n); // $29,400.00
  assert.equal(apparel.restockableCogsSalvageCents, 2_116_800n); // $21,168.00
  assert.equal(apparel.unsalvageableCogsWriteDownCents, 823_200n); // $8,232.00
  assert.equal(apparel.bonusCreditFaceValueCents, 218_400n); // 10% * 182 * $120
  assert.equal(apparel.bonusCreditCogsCostCents, 76_440n); // 35% COGS * $2,184
  assert.equal(apparel.restockingFeesRecoveredCents, 352_800n); // 10% * 294 * $120
  assert.equal(apparel.fairReturnPlanMonthlyCents, 4900n); // Pro Flat ($49/mo)
  assert.equal(apparel.monthlySoftwareSavingsCents, 15_000n); // $199 - $49 = $150
  assert.equal(apparel.shareClamped, false);
  assert.ok(apparel.annualNetMarginGainCents > 0n);

  // 3. Preset 2: Consumer Electronics ($320 AOV · Restocking vs Store Credit Bonus -> Starter tier <= 150 RMAs)
  const electronics = calc.calculateRetentionModel(calc.PRESETS.electronics);
  assert.equal(electronics.monthlyRmas, 119n); // 850 * 14%
  assert.equal(electronics.aovCents, 32_000n);
  assert.equal(electronics.fairReturnPlanName, 'Starter ($19/mo)');
  assert.equal(electronics.fairReturnPlanMonthlyCents, 1900n);
  assert.equal(electronics.totalReturnShippingCents, 285_600n); // 119 * $24.00
  assert.ok(electronics.breakEvenBonusCreditBps === 6346n); // (48% - 15%) / 52% = 63.46%
  assert.ok(electronics.annualNetMarginGainCents > 0n);

  // 4. Preset 3: Optimized Exchange-First Store (45% Exchange Conversion)
  const exchangeFirst = calc.calculateRetentionModel(calc.PRESETS['exchange-first']);
  assert.equal(exchangeFirst.monthlyRmas, 360n); // 1800 * 20%
  assert.equal(exchangeFirst.exchangeRmas, 162n); // 360 * 45%
  assert.equal(exchangeFirst.storeCreditRmas, 90n); // 360 * 25%
  assert.equal(exchangeFirst.fairReturnRetentionBps, 7000n); // 70.00%
  assert.ok(exchangeFirst.annualNetMarginGainCents > 0n);

  // 5. Optimal Bonus Store-Credit % solver differentiates high-margin vs tight-margin profiles
  const optApparel = calc.recommendOptimalBonusCredit(calc.PRESETS.apparel, apparel);
  const optElectronics = calc.recommendOptimalBonusCredit(calc.PRESETS.electronics, electronics);
  assert.equal(optApparel.rows.length, 7);
  assert.equal(optApparel.rows.filter((r) => r.isOptimal).length, 1);
  assert.ok(Number(optApparel.recommendedBonusPctStr) > Number(optElectronics.recommendedBonusPctStr));
  assert.equal(optApparel.recommendedBonusPctStr, '15.0');
  assert.equal(optElectronics.recommendedBonusPctStr, '12.5');
  assert.equal(optElectronics.recommendedNetMonthlyMarginCents, 1_104_040n);

  // 6. Clamping when exchange + store credit > 100%
  const clamped = calc.calculateRetentionModel({
    ...calc.PRESETS.apparel,
    exchangeSharePct: '70',
    storeCreditSharePct: '50',
  });
  assert.equal(clamped.shareClamped, true);
  assert.equal(clamped.exchangeRmas + clamped.storeCreditRmas, clamped.monthlyRmas);
  assert.equal(clamped.refundRmas, 0n);

  // 7. CFO JSON & Printable HTML export integrity + XSS payload escaping
  const xssPayload = '<img src=x onerror=window.__xss=1>';
  const xssInput = { ...calc.PRESETS.apparel, storeName: xssPayload };
  const xssRes = calc.calculateRetentionModel(xssInput);
  const xssOpt = calc.recommendOptimalBonusCredit(xssInput, xssRes);
  const jsonReport = calc.buildCfoJsonReport(xssInput, xssRes, xssOpt, calc.PRESETS.apparel.label);
  const serializedJson = JSON.stringify(jsonReport);
  assert.equal(jsonReport.schemaVersion, '1.1.0');
  assert.equal(jsonReport.zeroFloatDrift, true);
  assert.ok(serializedJson.includes(jsonReport.summary.netMarginRecoveredAnnualUsd));

  const printableHtml = calc.buildCfoPrintableHtml(xssInput, xssRes, xssOpt, calc.PRESETS.apparel.label);
  assert.ok(printableHtml.includes("script-src 'none'"), 'Printable CFO HTML must enforce script-src none CSP');
  assert.doesNotMatch(printableHtml, /<script\b/i, 'Printable CFO HTML must contain 0 <script> tags');
  assert.doesNotMatch(printableHtml, /<img\b/i, 'XSS payload must be escaped in printable CFO HTML');
  assert.ok(printableHtml.includes('&lt;img src=x onerror=window.__xss=1&gt;'), 'Escaped XSS text expected');
  assert.doesNotMatch(printableHtml, /\bstyle\s*=/i, 'Printable CFO HTML must contain 0 inline style attributes');

  // 8. Cross-verify BigInt rounding parity against compiled dist/core/money.js
  const distMoneyPath = path.join(ROOT, 'dist', 'core', 'money.js');
  if (fs.existsSync(distMoneyPath)) {
    const coreMoney = await import(pathToFileURL(distMoneyPath).href);
    assert.equal(calc.divideBigIntHalfUp(1005n, 10n), coreMoney.divideBigIntHalfUp(1005n, 10n));
    assert.equal(Number(calc.toCentsBigInt('100.05')), coreMoney.toCents('100.05'));
    assert.equal(Number(calc.toCentsBigInt('1.005')), coreMoney.toCents('1.005'));
  }
});
