# FairReturn

**Open-core MIT Shopify Returns, Delivery-Date Eligibility, Instant Size/Variant Exchange & Bonus Store Credit Engine**

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](./LICENSE)
[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24.0.0-339933.svg)](https://nodejs.org/)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-5.9%20strict-3178c6.svg)](./tsconfig.json)

**Live Interactive Calculator & Shopify App Store Docs:** [https://ngrey9.github.io/fairreturn/](https://ngrey9.github.io/fairreturn/)
**Repository:** [https://github.com/NGrey9/fairreturn](https://github.com/NGrey9/fairreturn)
**Maintainer:** Nguyen Thanh Nhan (`NGrey9`) · [VeriStack Studio](https://ngrey9.github.io/veristack-studio/)

---

## Why FairReturn?

Most Shopify DTC brands lose **30–60%** of refundable merchandise value to cash refunds because legacy return portals either lock **delivery-date return windows** (`deliveredAt`) behind $119+/month paywalls or charge $155–$340+/month plus per-return overage fees.

**FairReturn** is a self-hostable, open-core MIT Shopify App built on **Node.js 24 (`node:sqlite` WAL) + TypeScript 5.9 (strict) + Fastify 5 + Vitest 4** with:

- **Delivery-Date Return Eligibility on Every Plan:** Anchors return windows on actual carrier delivery timestamps (`deliveredAt` from `fulfillments/update`), inclusive through the exact last UTC calendar day, with configurable fallback (`FULFILLED_AT` → `CREATED_AT`) or strict delivery-only enforcement.
- **Instant Variant/Size Exchange + Bonus Store Credit Retention Funnel:** Compares three exact integer-cent paths side by side:
  1. **Bonus Store Credit (`STORE_CREDIT`)** — awards configurable `+5%` / `+10%` / `+15%` bonus **strictly on eligible merchandise** (never on original shipping or restocking fees).
  2. **Instant Variant/Size Exchange (`INSTANT_EXCHANGE`)** — checks live variant inventory and calculates even swaps (`$0.00`), upgrade upsells (`amountToCollectCents`), or lower-price difference refunds automatically.
  3. **Original Payment Refund (`ORIGINAL_REFUND`)** — applies configurable percentage or fixed restocking fees with automatic waivers for Instant Exchange, Store Credit, and defective/damaged/wrong-item reasons.
- **Exact Integer-Cent `BigInt` Arithmetic (`src/core/money.ts`):** Uses `BigInt` symmetric half-up rounding across all prices, bonuses, fees, and retention KPIs—eliminating IEEE-754 floating-point drift.
- **Multi-Tenant SQLite WAL Isolation & Concurrency (`src/core/rma-ledger.ts`):** Every shop, order, RMA, sequential per-shop counter (`RMA-YYYY-NNNNN`), audit event, billing charge, and CSV export is strictly tenant-scoped. RMA creation and exchange variant stock reservation execute inside SQLite `BEGIN IMMEDIATE` transactions, defeating double-return races.
- **Shopify App Store Security & GDPR Ready:**
  - Constant-time `X-Shopify-Hmac-Sha256` verification over preserved `rawBody` bytes (`401` on invalid/missing signatures).
  - Valid HMAC webhooks **always return HTTP `200`** (even on `QUOTA_EXCEEDED`—never `402`).
  - Storefront App Proxy (`/apps/returns`) enforces constant-time Shopify `signature` verification (`401` on missing/tampered signatures).
  - Official Shopify Admin GraphQL Billing API (`appSubscriptionCreate` + `AppSubscriptionStatus` `ACTIVE` verification before activating paid plans; eligible for Shopify's **0% platform revenue share on the first $1,000,000** lifetime developer revenue).
  - Full mandatory GDPR compliance webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) with **zero raw customer PII persisted in `gdpr_requests`** and complete scrubbing across `orders`, `rmas`, and `rma_events`.
  - **15 adversarial multi-tenant probes** (`tests/adversarial-multitenant.test.ts`) verifying cross-tenant isolation across portal lookup, IDOR reads/transitions, analytics, CSV export, GDPR redaction, billing `charge_id` hijacking, webhook delivery, App Proxy replay, and concurrent RMA/inventory storms.

---

## Interactive Margin Recovery & Return Policy Workbench (GitHub Pages v1.1.0)

Try the zero-upload, 100% client-side **Shopify Margin Recovery & Return Policy Simulator (`v1.1.0`)** at **[https://ngrey9.github.io/fairreturn/](https://ngrey9.github.io/fairreturn/)**:

- Runs exclusively in your browser under **Strict CSP** (`connect-src 'none'`) with **exact `BigInt` integer-cent math** matching `src/core/money.ts`.
- Ships with 3 commercial merchant presets (*DTC Apparel 28% Return / Wardrobing Drain*, *Consumer Electronics $320 AOV*, and *Optimized Exchange-First 45% Exchange Conversion*), **Return Shipping + COGS Salvage Breakdown**, **Recommended Optimal Bonus Store-Credit % Solver**, and **CFO Return Economics Report** export (`.json` and XSS-safe Printable `.html`).
- Zero external CDNs, zero cookies, zero tracking scripts, zero server uploads.

---

## Quickstart (Local Development & Verification)

### Prerequisites

- **Node.js `>= 24.0.0`** (uses built-in `node:sqlite`; zero C++ native build toolchains required)

### Install, Typecheck, Build & Run Full Test Suite

```bash
git clone https://github.com/NGrey9/fairreturn.git
cd fairreturn
npm ci
npm run typecheck
npm run build
npm test
```

`npm test` executes:
1. All **6 Vitest suites** (`rules-engine`, `resolution-engine`, `rma-ledger-concurrency`, `csv-export`, `shopify-server-e2e`, and **15 adversarial multi-tenant probes** in `adversarial-multitenant.test.ts`).
2. The zero-dependency **repository, GitHub Pages & browser calculator governance suite** (`node --test tests/verify-repo.test.mjs`).

### Run the App Locally

```bash
cp .env.example .env
npm run dev
# Or run the compiled production server:
npm run build
npm start
```

Once listening on `http://127.0.0.1:3020`:

1. Open the **Merchant Polaris Admin Dashboard**: `http://127.0.0.1:3020/`
2. Click **"Seed Demo Delivered Order"** to create a delivered apparel order containing a return-eligible *Merino Wool Everyday Hoodie ($120.00)* with live exchange variants (S, L, Cashmere XL `$145.00`) and a final-sale *Ribbed Knit Beanie ($24.00, tag `final-sale`)*.
3. Open the **Buyer Self-Service Return Portal**: `http://127.0.0.1:3020/portal`, enter the seeded order number and `alex.buyer@atelier-demo.example`, compare **+10% Bonus Store Credit ($132.00)** vs. **Instant Size Exchange** vs. **Original Refund**, and submit an RMA.
4. Return to `/` to walk the RMA state machine (`REQUESTED → APPROVED → IN_TRANSIT → RECEIVED → RESOLVED`), inspect **Retained Revenue Analytics**, and export **CSV** with formula-injection neutralization.

---

## API Reference

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/health` | Service health check and enabled feature list |
| `GET` | `/` | Merchant Polaris Admin Dashboard (DOM-safe rendering, CSP `frame-ancestors`) |
| `GET` | `/portal` · `/apps/returns` | Buyer Self-Service Return Portal (`/apps/returns` enforces Shopify App Proxy `signature`) |
| `POST` | `/webhooks/shopify` | HMAC-SHA256 verified Shopify webhooks (`orders/create`, `fulfillments/update`, `returns/request`, `app/uninstalled`) |
| `POST` | `/webhooks/compliance` | Mandatory GDPR webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) |
| `POST` | `/api/portal/lookup` | Constant-time anti-order-enumeration lookup (`orderNumber` + `email`) |
| `POST` | `/api/portal/quote` | Exact integer-cent 3-way resolution comparison (Exchange / Bonus Store Credit / Refund) |
| `POST` | `/api/portal/returns` | Atomic `BEGIN IMMEDIATE` RMA creation & variant inventory reservation |
| `GET` / `PUT` | `/api/shop` | Read/update return policy (strict whitelist; returns `403` on privileged billing/auth fields) |
| `GET` | `/api/rmas` · `/api/rmas/:id` | Tenant-scoped RMA list, detail, and immutable audit event log |
| `POST` | `/api/rmas/:id/transition` | Strict state-machine transition with automatic inventory restoration on `REJECTED`/`CANCELLED` |
| `GET` | `/api/analytics` | Retained Revenue Analytics (excludes `REJECTED`/`CANCELLED` RMAs) |
| `GET` | `/api/export/returns.csv` | Pro-tier RFC 4180 CSV export with CWE-1236 formula neutralization & sanitized filenames |
| `POST` | `/api/billing/subscribe` | Creates Shopify Admin GraphQL `appSubscriptionCreate` (`starter` $19 / `pro` $49) |
| `GET` | `/api/billing/callback` | Confirms pending `charge_id` via Shopify GraphQL `AppSubscription.status === 'ACTIVE'` |

---

## Flat-Rate Shopify Billing Tiers

| Plan | Monthly Price | Monthly RMAs | Included Capabilities |
| :--- | :---: | :---: | :--- |
| **Free / Dev Sandbox** | **$0** | 15 RMAs/mo *(unlimited on Shopify Dev Stores)* | Delivery-Date Return Window, Instant Exchange, Bonus Store Credit, Buyer Portal |
| **Starter** | **$19 / mo** *(14-day trial)* | 150 RMAs/mo | Full Delivery-Date Eligibility, Instant Exchange, Bonus Store Credit, Restocking Waivers |
| **Pro Flat** | **$49 / mo** *(14-day trial)* | **Unlimited** | Everything in Starter + Category/Tag Window Overrides, Keep-the-Item Threshold & Sanitized CSV Export |

---

## Project Structure

```text
fairreturn/
├── .github/workflows/ci.yml           # Node.js 24 CI matrix (ubuntu-latest & windows-latest)
├── .env.example                       # Clean runtime configuration template (0 secrets)
├── shopify.app.toml                   # Shopify App scopes, App Proxy (/apps/returns) & GDPR webhooks
├── LICENSE                            # MIT License (2026 Nguyen Thanh Nhan / VeriStack Studio)
├── SECURITY.md                        # Vulnerability disclosure SLA & automated security invariants
├── CONTRIBUTING.md                    # Contribution rules & local verification commands
├── CHANGELOG.md                       # Semantic Versioning release log
├── docs/                              # GitHub Pages portal + Shopify App Store legal pages
│   ├── .nojekyll                      # Disables Jekyll processing (0 bytes)
│   ├── favicon.svg                    # Self-contained SVG emblem
│   ├── styles.css                     # Zero-CDN responsive dark stylesheet (390px -> 1440px)
│   ├── app.js                         # BigInt cent-exact Return-to-Exchange Margin Calculator
│   ├── index.html                     # Landing page + Interactive Calculator + Plans + Studio CTA
│   ├── privacy.html                   # Shopify Protected Customer Data & GDPR Privacy Policy
│   ├── terms.html                     # MIT Open-Core & Shopify App Terms of Service
│   └── support.html                   # Direct Maintainer Support Channels & SLA
├── src/
│   ├── index.ts                       # Fastify entrypoint + graceful SQLite shutdown
│   ├── config.ts                      # Environment loader
│   ├── types/return.ts                # Domain & Shopify webhook schemas
│   ├── core/
│   │   ├── money.ts                   # Integer-cent BigInt half-up arithmetic
│   │   ├── rules-engine.ts            # Delivery-date window, final-sale, qty ceiling, restocking fee
│   │   ├── resolution-engine.ts       # Instant Exchange, Bonus Store Credit & Retention Analytics
│   │   ├── rma-ledger.ts              # Multi-tenant SQLite WAL ledger, BEGIN IMMEDIATE & GDPR
│   │   └── csv-export.ts              # RFC 4180 CSV + Formula Injection & filename sanitization
│   ├── shopify/
│   │   ├── hmac.ts                    # Webhook HMAC-SHA256, OAuth HMAC & App Proxy signature
│   │   ├── billing.ts                 # Free / $19 / $49 plans + GraphQL create & ACTIVE check
│   │   └── webhooks.ts                # Orders, fulfillments, returns, uninstall & GDPR handlers
│   └── server/
│       ├── app.ts                     # Fastify server, rawBody HMAC, anti-bypass & REST routes
│       └── ui/
│           ├── html-escape.ts         # HTML escape, safeJsonForScript & hex color validator
│           ├── portal.ts              # DOM-safe Buyer Return Portal (/portal & /apps/returns)
│           └── dashboard.ts           # DOM-safe Merchant Polaris Admin Dashboard (/)
└── tests/
    ├── rules-engine.test.ts           # Delivery-date boundary, final-sale, qty ceiling, restocking
    ├── resolution-engine.test.ts      # BigInt cents, bonus credit (no shipping), exchange diffs, KPI
    ├── rma-ledger-concurrency.test.ts # State machine, dual-connection WAL race, anti-enumeration
    ├── csv-export.test.ts             # CWE-1236 formula injection & filename sanitization
    ├── shopify-server-e2e.test.ts     # HMAC 401/200, QUOTA->200, GDPR, XSS, 20x race, live TCP
    ├── adversarial-multitenant.test.ts # 15 adversarial multi-tenant isolation & security probes
    └── verify-repo.test.mjs           # OpenSSF hygiene, GitHub Pages & BigInt calculator verifier
```

---

## Shopify App Store Deployment Checklist

1. **Create & Link App in Shopify Partners:**
   - Run `shopify app config link` to bind `client_id` in `shopify.app.toml`.
   - Configure `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `APP_URL`, and persistent volume `DATABASE_PATH` in your HTTPS production host.
2. **Deploy Scopes, App Proxy & Mandatory Webhooks:**
   - Run `shopify app deploy` to register least-privilege scopes (`read_orders,read_fulfillments,read_products,write_returns,write_draft_orders,write_gift_cards`), App Proxy (`/apps/returns`), and all business + mandatory GDPR compliance webhooks.
3. **Configure App Store Listing URLs:**
   - **Privacy Policy URL:** `https://ngrey9.github.io/fairreturn/privacy.html`
   - **Terms of Service URL:** `https://ngrey9.github.io/fairreturn/terms.html`
   - **Support URL:** `https://ngrey9.github.io/fairreturn/support.html`

---

## Managed Rollout & Agency Partnerships (VeriStack Studio)

FairReturn's full codebase is MIT-licensed for self-hosting. For Shopify Plus brands, high-volume DTC operators, and e-commerce agencies requiring custom ERP/3PL return label integrations, multi-brand App Proxy rollouts, or dedicated production hosting with SLA support:

- **Request Scoping & Managed Rollout:** [https://ngrey9.github.io/veristack-studio/#contact](https://ngrey9.github.io/veristack-studio/#contact)
- **Direct Maintainer Email:** `nguyennhanqng123@gmail.com`

---

## AI-Assisted Development Transparency & License

FairReturn is architected, reviewed, and maintained under direct human engineering oversight by **Nguyen Thanh Nhan (`NGrey9` · [VeriStack Studio](https://ngrey9.github.io/veristack-studio/))** using AI-assisted software development tools. Every monetary formula, multi-tenant boundary, Shopify HMAC/App Proxy/Billing check, GDPR redaction guarantee, and UI security invariant is continuously verified by automated tests in CI.

Released under the **[MIT License](./LICENSE)**.
