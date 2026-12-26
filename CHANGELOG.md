# Changelog

All notable changes to **FairReturn** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-12-26 (Zero-Install Docs Workbench)

### Added
- **Live Shopify Margin Recovery & Return Policy Simulator (`docs/` v1.1.0):**
  - Enforced Strict Content Security Policy (`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'self'; object-src 'none';`) across all 4 public GitHub Pages documents (`index.html`, `privacy.html`, `terms.html`, `support.html`).
  - Upgraded the BigInt cent-exact calculator into a **3-Preset Merchant Profit & Exchange Recovery Workbench**: (a) *DTC Apparel Store (28% Return Rate · Wardrobing Drain)*, (b) *Consumer Electronics ($320 AOV · Restocking vs Store Credit Bonus)*, and (c) *Optimized Exchange-First Store (45% Exchange Conversion)*.
  - Added exact BigInt **Return Shipping + COGS Salvage Breakdown** (reverse logistics cost, restockable COGS salvage value, wardrobing/open-box write-down, and total return drain reduction).
  - Added **Recommended Bonus Store-Credit % Optimizer** with exact BigInt break-even ceiling calculation, 7-tier sensitivity curve, and 1-click optimal bonus application.
  - Added **CFO Return Economics Report** client-side downloads (`.json` and XSS-escaped Printable `.html` with `script-src 'none'` CSP) plus Print/PDF styling.
  - Expanded `tests/verify-repo.test.mjs` with Strict CSP, 3-preset BigInt regression, bonus optimizer, and XSS export safety assertions.

## [1.0.0] - 2026-12-26

### Added
- **Core Delivery-Date Eligibility & Revenue Retention Engine (`src/core/`):**
  - Exact integer-cent BigInt arithmetic with symmetric half-up rounding (`money.ts`), eliminating IEEE-754 float drift across exchange price differences, bonus store credit payouts, restocking fees, and retention KPIs.
  - Delivery-date return window engine (`rules-engine.ts`) anchoring eligibility on carrier `deliveredAt` (inclusive through the final UTC calendar day) with configurable fallback chain (`FULFILLED_AT`, `CREATED_AT`), case-insensitive Final Sale tag blocking, excluded product categories, per-category/tag window overrides (Pro), strict returnable quantity ceilings, and configurable restocking fee waivers.
  - Three-way resolution engine (`resolution-engine.ts`) comparing **Bonus Store Credit** (strictly computed on eligible merchandise—never on original shipping or restocking fees), **Instant Size/Variant Exchange** (live variant stock checks + automatic even/upsell/downgrade settlement), and **Original Payment Refund**, plus Retained Revenue Analytics excluding `REJECTED`/`CANCELLED` RMAs.
  - Multi-tenant SQLite WAL ledger (`rma-ledger.ts`) built on Node.js 24 native `node:sqlite` with `BEGIN IMMEDIATE` write serialization, gap-free per-shop `RMA-YYYY-NNNNN` sequencing, immutable terminal states (`RESOLVED`, `REJECTED`, `CANCELLED`), atomic exchange inventory reservation and release, and constant-time HMAC anti-order-enumeration buyer lookup.
  - RFC 4180 CSV analytics exporter (`csv-export.ts`) neutralizing spreadsheet formula injection triggers (`=`, `+`, `-`, `@`, `\t`, `\r`, and whitespace-prefixed variants) and sanitizing `Content-Disposition` filenames.
- **Shopify App Security, Billing & Hardened Embedded/Portal UIs (`src/shopify/`, `src/server/`, `shopify.app.toml`):**
  - Constant-time `X-Shopify-Hmac-Sha256` webhook verification over preserved `rawBody` bytes and Shopify App Proxy `signature` verification on `/apps/returns` (`hmac.ts`).
  - Business (`orders/create`, `fulfillments/update`, `returns/request`, `app/uninstalled`) and mandatory Shopify GDPR compliance (`customers/data_request`, `customers/redact`, `shop/redact`) webhook handlers (`webhooks.ts`) with HTTP `200` acknowledgement even on `QUOTA_EXCEEDED` and zero raw PII persisted in `gdpr_requests`.
  - Shopify Admin GraphQL Billing API (`appSubscriptionCreate` + `AppSubscriptionStatus` `ACTIVE` confirmation) for transparent flat-rate plans: Free ($0 · 15 RMAs/mo, unlimited on Dev Stores), Starter ($19/mo · 150 RMAs/mo), and Pro Flat ($49/mo · Unlimited RMAs + Multi-Rule + CSV Export).
  - Hardened Merchant Polaris Admin Dashboard (`/`) and Buyer Self-Service Return Portal (`/portal`, `/apps/returns`) rendered via safe DOM node creation with zero raw HTML sinks, zero inline event handlers, strict hex color validation, and `Content-Security-Policy` headers.
- **Adversarial Verification, OpenSSF Governance & GitHub Pages Calculator (`tests/`, `docs/`, `.github/workflows/ci.yml`):**
  - 15 adversarial multi-tenant security and isolation probes (`tests/adversarial-multitenant.test.ts`) alongside Rules, Resolution, SQLite WAL Concurrency, CSV Injection, and Shopify Server E2E Vitest suites.
  - MIT `LICENSE`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, clean `.env.example`, and Linux + Windows Node.js 24 CI workflow.
  - GitHub Pages portal (`docs/`) featuring a zero-CDN, zero-upload **Client-Side Return-to-Exchange & Bonus Store Credit Margin Calculator** using exact `BigInt` integer-cent math (`docs/index.html`, `docs/app.js`) plus Shopify App Store required `docs/privacy.html`, `docs/terms.html`, and `docs/support.html`.
  - Zero-dependency repository, GitHub Pages, and browser calculator governance suite (`tests/verify-repo.test.mjs`) integrated into `npm test`.
