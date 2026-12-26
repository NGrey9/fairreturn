# Contributing to FairReturn

Thank you for helping improve **FairReturn**, an open-source MIT Shopify Returns, Delivery-Date Eligibility, Instant Exchange, and Bonus Store Credit engine.

## Prerequisites

- **Node.js `>= 24.0.0`** (required for built-in `node:sqlite`)
- **npm**
- **Git**

## Core Engineering Invariants

1. **Exact Integer-Cent BigInt Arithmetic (`src/core/money.ts`, `docs/app.js`):** Never introduce floating-point decimal accumulation for merchandise subtotals, bonus store credit calculations, exchange price differences, restocking fees, or retention analytics. Bonus store credit must apply strictly to eligible merchandise—never to original shipping or restocking fees.
2. **Multi-Tenant Isolation (`src/core/rma-ledger.ts`, `src/server/app.ts`):** Every database read, write, RMA transition, billing activation, webhook mutation, and GDPR redaction must remain strictly scoped to the validated `*.myshopify.com` tenant domain.
3. **Atomic Concurrency & State Machine Integrity (`src/core/rma-ledger.ts`):** Never bypass `BEGIN IMMEDIATE` write serialization for RMA creation, exchange variant inventory reservation, or state transitions. Terminal states (`RESOLVED`, `REJECTED`, `CANCELLED`) must remain immutable.
4. **Shopify App Review & Security Invariants (`src/shopify/`, `src/server/`):**
   - Preserve raw request bytes for `X-Shopify-Hmac-Sha256` verification (`401` on invalid signature).
   - Always return HTTP `200` on HMAC-valid Shopify webhooks (including `QUOTA_EXCEEDED`—never return `402`).
   - Require valid Shopify App Proxy `signature` on `/apps/returns`.
   - Require GraphQL `status === 'ACTIVE'` confirmation before upgrading any production store plan.
   - Retain zero raw PII inside `gdpr_requests` after GDPR webhooks.
5. **Zero-Slop Public Hygiene:** Never commit secrets, Shopify API keys/tokens, `.env` files, SQLite databases (`*.sqlite*`, `*.db*`), build outputs (`dist/`), `node_modules/`, local filesystem paths, unowned placeholder domains, or external CDN dependencies in `docs/`.
6. **AI-Assisted Contributions:** AI-assisted pull requests are welcome provided the contributor reviews every line, verifies business and security invariants, passes the full test suite locally, and discloses material AI assistance in the PR description.

## Local Verification Workflow

Before opening a pull request, run the full verification suite locally:

```bash
# 1. Install dependencies from lockfile
npm ci

# 2. Strict TypeScript type-checking
npm run typecheck

# 3. Compile TypeScript to dist/
npm run build

# 4. Run all Vitest suites (including 15 adversarial multi-tenant probes) + repo/docs/calculator governance tests
npm test
```

You can also run the zero-dependency repository, GitHub Pages, and browser calculator verifier standalone:

```bash
node --test tests/verify-repo.test.mjs
```

## Pull Request Process

1. Fork `https://github.com/NGrey9/fairreturn` and create a focused branch from `main`.
2. Keep commits clean, atomic, and free of untracked artifacts (`dist/`, `data/`, `*.sqlite*`, `.env`).
3. Confirm GitHub Actions CI passes on both `ubuntu-latest` and `windows-latest`.
4. Update `README.md`, `docs/`, or `CHANGELOG.md` whenever changing return eligibility rules, resolution formulas, Shopify scopes/webhooks, or public APIs.

## Licensing

By contributing to FairReturn, you agree that your contributions will be licensed under the [MIT License](./LICENSE).

## Security Issues

If you discover a security vulnerability, please follow [SECURITY.md](./SECURITY.md) rather than opening a public issue.
