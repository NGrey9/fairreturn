# Security Policy

## Supported Versions

Security patches are actively maintained for the current `1.x` release line:

| Version | Supported |
| :--- | :---: |
| `1.0.x` | Yes |
| `< 1.0.0` | No |

## Reporting a Vulnerability

Please **do not** disclose security vulnerabilities publicly in GitHub Issues, Discussions, or Pull Requests before coordinated triage is complete.

Report vulnerabilities privately through either channel:

1. **GitHub Private Vulnerability Reporting (Preferred):**
   [https://github.com/NGrey9/fairreturn/security/advisories/new](https://github.com/NGrey9/fairreturn/security/advisories/new)
2. **Direct Maintainer Security Email:**
   `nguyennhanqng123@gmail.com` (subject prefix: `[FairReturn Security]`)

Please include:
- Affected component (`src/core/`, `src/shopify/`, `src/server/`, `shopify.app.toml`, or `docs/`) and version/commit SHA.
- Minimal reproduction steps, sanitized webhook/API payload, and observed vs. expected behavior.
- Potential impact (e.g., cross-tenant RMA/order isolation breach, Shopify Webhook or App Proxy HMAC bypass, billing `ACTIVE` verification bypass, double-return race condition, GDPR PII retention, CSV formula injection, SSRF, or XSS).

## Response & Remediation SLA

We follow coordinated vulnerability disclosure practices aligned with OpenSSF recommendations and Shopify App Store security expectations:

- **Initial Acknowledgement:** Within **48 hours** of report receipt.
- **Triage & Severity Classification:** Within **5 business days**, with reproducibility confirmation and remediation target.
- **Critical / Actively Exploited Issues:** Prioritized for emergency patch and mitigation guidance within **24–72 hours**.
- **Standard Coordinated Disclosure Window:** **90 calendar days** from initial report, or earlier upon mutual agreement once a verified fix and regression test are published.
- **Credit:** Reporters are credited in `CHANGELOG.md` and GitHub Security Advisories unless anonymity is requested.

## Security Architecture & Automated Invariants

FairReturn enforces the following security controls, each backed by automated unit, E2E, and 15 adversarial multi-tenant probe tests in `tests/`:

- **Cryptographic Shopify Webhook & App Proxy Verification (`src/shopify/hmac.ts`, `src/server/app.ts`):** Raw JSON webhook bytes (`req.rawBody`) are preserved prior to JSON parsing and verified against `X-Shopify-Hmac-Sha256` via `crypto.timingSafeEqual` (HTTP `401` on invalid/missing signatures). Storefront App Proxy requests (`/apps/returns`) strictly verify Shopify's `signature` HMAC-SHA256 hex digest in constant time before serving tenant data.
- **Strict Multi-Tenant Data Isolation (`src/core/rma-ledger.ts`, `src/server/app.ts`):** Every shop, order, line item, RMA, RMA sequence counter (`RMA-YYYY-NNNNN`), audit event, billing subscription, analytics report, and CSV export is strictly scoped by normalized `*.myshopify.com` `shop_domain`. Cross-tenant lookups, status transitions, `charge_id` callbacks, and GDPR redactions are blocked and verified by 15 adversarial multi-tenant tests.
- **SSRF & Domain Allowlist Defense (`src/shopify/billing.ts`, `src/server/app.ts`):** All shop parameters across routes and outbound Shopify Admin GraphQL Billing requests are strictly validated against `/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/i`, blocking IP literals (`169.254.169.254`), localhost, subdomains, and arbitrary hosts with HTTP `400`.
- **Billing Anti-Bypass & GraphQL `ACTIVE` Verification (`src/shopify/billing.ts`, `src/server/app.ts`):** `PUT /api/shop` rejects client modification of `plan`, `isDevStore`, `accessToken`, `billingSubscriptionId`, `billingStatus`, and `shopDomain` with HTTP `403`. `/api/billing/callback` verifies that `charge_id` matches a shop-scoped `PENDING` record **and** queries Shopify Admin GraphQL (`node(id) { ... on AppSubscription { status } }`) to confirm `status === 'ACTIVE'` before upgrading.
- **Atomic Double-Return & Inventory Race Protection (`src/core/rma-ledger.ts`):** RMA eligibility, quantity ceiling (`qty <= fulfilled - alreadyReturned`), exchange variant inventory reservation, and per-shop RMA numbering run inside SQLite WAL `BEGIN IMMEDIATE` transactions.
- **Zero-Raw-PII GDPR Audit Trail (`src/core/rma-ledger.ts`, `src/shopify/webhooks.ts`):** `customers/redact` scrubs customer IDs, emails, names, order raw JSON, and customer notes across `orders`, `rmas`, and `rma_events`, while `gdpr_requests` stores only non-PII aggregate counts and a truncated SHA-256 fingerprint prefix (zero plaintext customer email or customer ID).
- **Anti-Order-Enumeration (`src/core/rma-ledger.ts`):** Portal order lookup verifies `(orderNumber, email)` via HMAC-SHA256 digests compared with `crypto.timingSafeEqual` and returns an identical generic `404` payload whether an order does not exist or the email does not match.
- **CSV Formula Injection & XSS Protection (`src/core/csv-export.ts`, `src/server/ui/`):** Neutralizes spreadsheet formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`, and whitespace-prefixed variants), sanitizes `Content-Disposition` filenames, enforces `Content-Security-Policy` frame-ancestors, validates CSS hex colors (`#RRGGBB`), and renders dynamic UI data strictly via safe DOM node creation with zero inline event handlers or raw HTML sinks.
