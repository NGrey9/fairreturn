import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type {
  CategoryWindowRule,
  FallbackWindowAnchor,
  PlanTier,
  ResolutionType,
  RestockingFeeScope,
  RestockingFeeType,
  ReturnPolicyConfig,
  ReturnReason,
  RmaStatus,
  ShopSettings,
  WindowAnchor,
} from '../types/return.js';
import {
  InvalidTransitionError,
  OrderNotFoundError,
  QuotaExceededError,
  ReturnEligibilityError,
  RmaLedger,
  generateReturnsCsv,
  normalizeTagsList,
  sanitizeDownloadFilename,
  type CreateRmaLineRequest,
} from '../core/index.js';
import {
  BillingAccessTokenRequiredError,
  PLAN_DEFINITIONS,
  ShopifyWebhookProcessor,
  canExportReturnsCsv,
  canUseMultiRuleOverrides,
  checkRmaQuota,
  createShopifySubscription,
  normalizeShopifyShopDomain,
  verifyShopifyAppProxySignature,
  verifyShopifySubscriptionActive,
  verifyShopifyWebhookHmac,
} from '../shopify/index.js';
import { sanitizeHexColor } from './ui/html-escape.js';
import { renderBuyerPortalHtml } from './ui/portal.js';
import { renderMerchantDashboardHtml } from './ui/dashboard.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export interface CreateServerOptions {
  config: AppConfig;
  ledger?: RmaLedger;
  billingFetchFn?: typeof fetch;
}

export interface ServerBundle {
  app: FastifyInstance;
  ledger: RmaLedger;
}

const PRIVILEGED_SHOP_FIELDS = new Set([
  'plan',
  'isDevStore',
  'is_dev_store',
  'accessToken',
  'access_token',
  'billingSubscriptionId',
  'billing_subscription_id',
  'billingStatus',
  'billing_status',
  'installedAt',
  'installed_at',
  'uninstalledAt',
  'uninstalled_at',
  'shopDomain',
  'shop_domain',
]);

const VALID_WINDOW_ANCHORS = new Set<WindowAnchor>([
  'DELIVERED_AT',
  'FULFILLED_AT',
  'CREATED_AT',
]);

const VALID_FALLBACK_ANCHORS = new Set<FallbackWindowAnchor>([
  'FULFILLED_AT',
  'CREATED_AT',
]);

const VALID_RESTOCKING_TYPES = new Set<RestockingFeeType>([
  'NONE',
  'PERCENTAGE',
  'FIXED_CENTS',
]);

const VALID_RESTOCKING_SCOPES = new Set<RestockingFeeScope>([
  'PER_RETURN',
  'PER_ITEM',
]);

const VALID_RESOLUTIONS = new Set<ResolutionType>([
  'INSTANT_EXCHANGE',
  'STORE_CREDIT',
  'ORIGINAL_REFUND',
]);

const VALID_REASONS = new Set<ReturnReason>([
  'SIZE_TOO_SMALL',
  'SIZE_TOO_LARGE',
  'STYLE_NOT_AS_EXPECTED',
  'CHANGED_MIND',
  'DAMAGED',
  'DEFECTIVE',
  'WRONG_ITEM',
  'OTHER',
]);

const VALID_RMA_STATUSES = new Set<RmaStatus>([
  'REQUESTED',
  'APPROVED',
  'IN_TRANSIT',
  'RECEIVED',
  'RESOLVED',
  'REJECTED',
  'CANCELLED',
]);

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function sanitizePolicyPatch(
  existing: ReturnPolicyConfig,
  patch: Partial<ReturnPolicyConfig> | undefined,
): ReturnPolicyConfig {
  if (!patch || typeof patch !== 'object') return existing;

  const fallbackAnchors: FallbackWindowAnchor[] = Array.isArray(patch.fallbackAnchors)
    ? patch.fallbackAnchors.filter((a): a is FallbackWindowAnchor =>
        VALID_FALLBACK_ANCHORS.has(a as FallbackWindowAnchor),
      )
    : existing.fallbackAnchors;

  const categoryWindowOverrides: CategoryWindowRule[] = Array.isArray(
    patch.categoryWindowOverrides,
  )
    ? patch.categoryWindowOverrides
        .filter(
          (r): r is CategoryWindowRule =>
            Boolean(r) &&
            (r.matchType === 'category' || r.matchType === 'tag') &&
            typeof r.matchValue === 'string' &&
            r.matchValue.trim().length > 0 &&
            typeof r.windowDays === 'number' &&
            Number.isFinite(r.windowDays) &&
            r.windowDays >= 0 &&
            r.windowDays <= 365,
        )
        .slice(0, 50)
        .map((r) => ({
          matchType: r.matchType,
          matchValue: r.matchValue.trim().slice(0, 64),
          windowDays: Math.trunc(r.windowDays),
        }))
    : existing.categoryWindowOverrides;

  return {
    defaultWindowDays: Math.trunc(
      clampNumber(patch.defaultWindowDays, 1, 365, existing.defaultWindowDays),
    ),
    windowAnchor:
      patch.windowAnchor && VALID_WINDOW_ANCHORS.has(patch.windowAnchor)
        ? patch.windowAnchor
        : existing.windowAnchor,
    fallbackAnchors,
    finalSaleTags: Array.isArray(patch.finalSaleTags)
      ? normalizeTagsList(patch.finalSaleTags.map((s) => String(s).slice(0, 64))).slice(0, 50)
      : existing.finalSaleTags,
    excludedCategories: Array.isArray(patch.excludedCategories)
      ? normalizeTagsList(patch.excludedCategories.map((s) => String(s).slice(0, 64))).slice(0, 50)
      : existing.excludedCategories,
    categoryWindowOverrides,
    restockingFeeType:
      patch.restockingFeeType && VALID_RESTOCKING_TYPES.has(patch.restockingFeeType)
        ? patch.restockingFeeType
        : existing.restockingFeeType,
    restockingFeePercent: clampNumber(
      patch.restockingFeePercent,
      0,
      100,
      existing.restockingFeePercent,
    ),
    restockingFeeFixedCents: Math.trunc(
      clampNumber(patch.restockingFeeFixedCents, 0, 100_000, existing.restockingFeeFixedCents),
    ),
    restockingFeeScope:
      patch.restockingFeeScope && VALID_RESTOCKING_SCOPES.has(patch.restockingFeeScope)
        ? patch.restockingFeeScope
        : existing.restockingFeeScope,
    waiveRestockingOnExchange:
      typeof patch.waiveRestockingOnExchange === 'boolean'
        ? patch.waiveRestockingOnExchange
        : existing.waiveRestockingOnExchange,
    waiveRestockingOnStoreCredit:
      typeof patch.waiveRestockingOnStoreCredit === 'boolean'
        ? patch.waiveRestockingOnStoreCredit
        : existing.waiveRestockingOnStoreCredit,
    waiveRestockingForDefective:
      typeof patch.waiveRestockingForDefective === 'boolean'
        ? patch.waiveRestockingForDefective
        : existing.waiveRestockingForDefective,
    bonusStoreCreditPercent: clampNumber(
      patch.bonusStoreCreditPercent,
      0,
      50,
      existing.bonusStoreCreditPercent,
    ),
    autoApproveKeepItemThresholdCents: Math.trunc(
      clampNumber(
        patch.autoApproveKeepItemThresholdCents,
        0,
        50_000,
        existing.autoApproveKeepItemThresholdCents,
      ),
    ),
    allowInstantExchange:
      typeof patch.allowInstantExchange === 'boolean'
        ? patch.allowInstantExchange
        : existing.allowInstantExchange,
    allowStoreCredit:
      typeof patch.allowStoreCredit === 'boolean'
        ? patch.allowStoreCredit
        : existing.allowStoreCredit,
    allowOriginalRefund:
      typeof patch.allowOriginalRefund === 'boolean'
        ? patch.allowOriginalRefund
        : existing.allowOriginalRefund,
  };
}

function resolveShopDomain(raw: string | undefined, fallback: string): string | null {
  if (raw === undefined || raw.trim() === '') {
    return normalizeShopifyShopDomain(fallback);
  }
  return normalizeShopifyShopDomain(raw);
}

export function createServer(options: CreateServerOptions): ServerBundle {
  const { config } = options;
  const ledger =
    options.ledger ??
    new RmaLedger(config.databasePath, config.portalLookupSecret);

  // Ensure default demo shop exists (dev sandbox on Pro for local UI walkthrough)
  ledger.ensureShop(config.defaultShopDomain, { plan: 'pro', isDevStore: true });

  const webhookProcessor = new ShopifyWebhookProcessor(ledger);
  const app = Fastify({ logger: false });

  // Preserve exact raw bytes on JSON payloads for Shopify HMAC-SHA256 verification
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (req: FastifyRequest, body: Buffer, done) => {
      req.rawBody = body;
      if (body.length === 0) {
        done(null, {});
        return;
      }
      try {
        const parsed = JSON.parse(body.toString('utf8'));
        done(null, parsed);
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    return payload;
  });

  // --- Health Check ---
  app.get('/health', async () => ({
    status: 'ok',
    service: 'fairreturn-shopify',
    features: [
      'delivery-date-return-window',
      'instant-variant-exchange',
      'bonus-store-credit',
      'sqlite-wal-rma-state-machine',
      'shopify-hmac-webhooks',
      'gdpr-compliance',
      'csv-formula-injection-protection',
    ],
    timestamp: new Date().toISOString(),
  }));

  // --- Merchant Polaris Admin Dashboard (/) ---
  app.get('/', async (req, reply) => {
    const q = req.query as { shop?: string };
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const shop = ledger.ensureShop(shopDomain);
    return reply
      .header('Content-Type', 'text/html; charset=utf-8')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors https://*.myshopify.com https://admin.shopify.com 'self';",
      )
      .send(renderMerchantDashboardHtml(shop));
  });

  // --- Buyer Self-Service Return Portal (/portal & Shopify App Proxy /apps/returns) ---
  const renderPortalHandler = async (
    req: FastifyRequest,
    reply: import('fastify').FastifyReply,
    requireProxySignature: boolean,
  ) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    if (requireProxySignature) {
      if (!q.signature || !verifyShopifyAppProxySignature(q, config.shopifyApiSecret)) {
        return reply
          .code(401)
          .send({ ok: false, error: 'Missing or invalid Shopify App Proxy signature' });
      }
    }
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const shop = ledger.ensureShop(shopDomain);
    return reply
      .header('Content-Type', 'text/html; charset=utf-8')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors https://*.myshopify.com 'self';",
      )
      .send(renderBuyerPortalHtml(shop));
  };

  app.get('/portal', async (req, reply) => renderPortalHandler(req, reply, false));
  app.get('/apps/returns', async (req, reply) => renderPortalHandler(req, reply, true));

  // --- Shopify Webhooks (Mandatory Real HMAC-SHA256 Verification on rawBody) ---
  const handleSignedWebhook = async (
    req: FastifyRequest,
    forcedTopic?: string,
  ): Promise<{ statusCode: number; body: Record<string, unknown> }> => {
    const hmacHeader = req.headers['x-shopify-hmac-sha256'] as string | undefined;
    const topic =
      forcedTopic ?? (req.headers['x-shopify-topic'] as string | undefined) ?? '';
    const rawShopHeader =
      (req.headers['x-shopify-shop-domain'] as string | undefined) ??
      ((req.body as Record<string, unknown> | undefined)?.shop_domain as string | undefined);
    const shopDomain =
      resolveShopDomain(rawShopHeader, config.defaultShopDomain) ??
      config.defaultShopDomain;

    const rawBody = req.rawBody ?? Buffer.alloc(0);

    if (!verifyShopifyWebhookHmac(rawBody, hmacHeader, config.shopifyApiSecret)) {
      return {
        statusCode: 401,
        body: {
          ok: false,
          error: 'Invalid or missing X-Shopify-Hmac-Sha256 signature',
        },
      };
    }

    const outcome = await webhookProcessor.handleWebhook(topic, shopDomain, req.body);
    // Shopify Webhooks contract: ALWAYS acknowledge valid HMAC deliveries with HTTP 200
    // (including QUOTA_EXCEEDED — NEVER return 402!) so Shopify never auto-deletes webhook subscriptions.
    return {
      statusCode: 200,
      body: outcome as unknown as Record<string, unknown>,
    };
  };

  app.post('/webhooks/shopify', async (req, reply) => {
    const res = await handleSignedWebhook(req);
    return reply.code(res.statusCode).send(res.body);
  });

  app.post('/webhooks/compliance', async (req, reply) => {
    const res = await handleSignedWebhook(req);
    return reply.code(res.statusCode).send(res.body);
  });

  const explicitTopics = [
    'orders/create',
    'fulfillments/update',
    'returns/request',
    'app/uninstalled',
    'customers/data_request',
    'customers/redact',
    'shop/redact',
  ];
  for (const topic of explicitTopics) {
    app.post(`/webhooks/${topic}`, async (req, reply) => {
      const res = await handleSignedWebhook(req, topic);
      return reply.code(res.statusCode).send(res.body);
    });
  }

  // --- Buyer Self-Service Portal APIs (Anti-Order-Enumeration) ---

  app.post('/api/portal/lookup', async (req, reply) => {
    const body = (req.body ?? {}) as {
      shop?: string;
      orderNumber?: string;
      email?: string;
    };
    const shopDomain = resolveShopDomain(body.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const result = ledger.lookupOrderForPortal({
      shopDomain,
      orderNumber: String(body.orderNumber ?? ''),
      email: String(body.email ?? ''),
    });
    if (!result.ok) {
      return reply.code(404).send({ ok: false, error: result.error });
    }
    return result;
  });

  app.post('/api/portal/quote', async (req, reply) => {
    const body = (req.body ?? {}) as {
      shop?: string;
      orderNumber?: string;
      email?: string;
      items?: CreateRmaLineRequest[];
      reason?: ReturnReason;
    };
    const shopDomain = resolveShopDomain(body.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const reason: ReturnReason =
      body.reason && VALID_REASONS.has(body.reason) ? body.reason : 'OTHER';

    const sanitizedItems: CreateRmaLineRequest[] = Array.isArray(body.items)
      ? body.items
          .filter((it): it is CreateRmaLineRequest => Boolean(it && typeof it === 'object'))
          .map((it) => ({
            lineItemId: String(it.lineItemId ?? ''),
            quantity: typeof it.quantity === 'number' ? it.quantity : Number.NaN,
            ...(typeof it.exchangeVariantId === 'string' && it.exchangeVariantId.trim()
              ? { exchangeVariantId: it.exchangeVariantId.trim() }
              : {}),
          }))
      : [];

    const result = ledger.quotePortalResolution({
      shopDomain,
      orderNumber: String(body.orderNumber ?? ''),
      email: String(body.email ?? ''),
      items: sanitizedItems,
      reason,
    });
    if (!result.ok) {
      return reply.code(result.statusCode).send({
        ok: false,
        code: result.code,
        error: result.error,
        ...(result.denials ? { denials: result.denials } : {}),
      });
    }
    return result;
  });

  app.post('/api/portal/returns', async (req, reply) => {
    const body = (req.body ?? {}) as {
      shop?: string;
      orderNumber?: string;
      email?: string;
      items?: CreateRmaLineRequest[];
      resolutionType?: ResolutionType;
      reason?: ReturnReason;
      customerNote?: string;
    };
    const shopDomain = resolveShopDomain(body.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const resolutionType = body.resolutionType;
    if (!resolutionType || !VALID_RESOLUTIONS.has(resolutionType)) {
      return reply.code(400).send({
        ok: false,
        code: 'INVALID_RESOLUTION',
        error:
          'resolutionType must be INSTANT_EXCHANGE, STORE_CREDIT, or ORIGINAL_REFUND',
      });
    }
    const reason: ReturnReason =
      body.reason && VALID_REASONS.has(body.reason) ? body.reason : 'OTHER';

    const sanitizedItems: CreateRmaLineRequest[] = Array.isArray(body.items)
      ? body.items
          .filter((it): it is CreateRmaLineRequest => Boolean(it && typeof it === 'object'))
          .map((it) => ({
            lineItemId: String(it.lineItemId ?? ''),
            quantity: typeof it.quantity === 'number' ? it.quantity : Number.NaN,
            ...(typeof it.exchangeVariantId === 'string' && it.exchangeVariantId.trim()
              ? { exchangeVariantId: it.exchangeVariantId.trim() }
              : {}),
          }))
      : [];

    try {
      const rma = ledger.createRmaForPortalBuyer({
        shopDomain,
        orderNumber: String(body.orderNumber ?? ''),
        email: String(body.email ?? ''),
        items: sanitizedItems,
        resolutionType,
        reason,
        customerNote: body.customerNote,
      });
      return reply.code(201).send({ ok: true, rma });
    } catch (err) {
      if (err instanceof OrderNotFoundError) {
        return reply.code(404).send({ ok: false, error: err.message });
      }
      if (err instanceof QuotaExceededError) {
        return reply.code(402).send({
          ok: false,
          code: 'QUOTA_EXCEEDED',
          error: err.message,
        });
      }
      if (err instanceof ReturnEligibilityError) {
        return reply.code(422).send({
          ok: false,
          code: err.code,
          error: err.message,
          denials: err.denials,
        });
      }
      throw err;
    }
  });

  // --- Merchant Admin REST APIs ---

  app.get('/api/shop', async (req, reply) => {
    const q = req.query as { shop?: string };
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const shop = ledger.ensureShop(shopDomain);
    const usedRmas = ledger.getMonthlyRmaCount(shopDomain);
    const quota = checkRmaQuota(shop, usedRmas);
    const analytics = ledger.getRetentionAnalytics(shopDomain);
    return {
      shop: { ...shop, accessToken: undefined },
      quota,
      analytics,
      plans: PLAN_DEFINITIONS,
    };
  });

  app.put('/api/shop', async (req, reply) => {
    const q = req.query as { shop?: string };
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const existing = ledger.ensureShop(shopDomain);
    const rawBody = (req.body ?? {}) as Record<string, unknown>;

    // Security: strictly block any attempt to self-upgrade plan / spoof dev store / inject accessToken
    const attemptedPrivileged = Object.keys(rawBody).filter((k) =>
      PRIVILEGED_SHOP_FIELDS.has(k),
    );
    if (attemptedPrivileged.length > 0) {
      return reply.code(403).send({
        ok: false,
        code: 'PRIVILEGED_FIELD_FORBIDDEN',
        error: `Modification of privileged fields (${attemptedPrivileged.join(', ')}) is forbidden on PUT /api/shop. Plan upgrades must go through Shopify Billing API.`,
      });
    }

    const patch = rawBody as {
      brandName?: unknown;
      supportEmail?: unknown;
      portalAccentColor?: unknown;
      policy?: Partial<ReturnPolicyConfig>;
    };

    const nextPolicy = sanitizePolicyPatch(existing.policy, patch.policy);
    if (
      patch.policy?.categoryWindowOverrides &&
      nextPolicy.categoryWindowOverrides.length > 0 &&
      !canUseMultiRuleOverrides(existing).allowed
    ) {
      return reply.code(403).send({
        ok: false,
        code: 'PLAN_FEATURE_LOCKED',
        error: canUseMultiRuleOverrides(existing).reason,
      });
    }

    // Strict whitelist assignment — billing/auth fields remain server-owned and immutable
    const updated: ShopSettings = {
      shopDomain: existing.shopDomain,
      plan: existing.plan,
      isDevStore: existing.isDevStore,
      accessToken: existing.accessToken,
      billingSubscriptionId: existing.billingSubscriptionId,
      billingStatus: existing.billingStatus,
      installedAt: existing.installedAt,
      uninstalledAt: existing.uninstalledAt,
      updatedAt: existing.updatedAt,
      brandName:
        typeof patch.brandName === 'string' && patch.brandName.trim().length > 0
          ? patch.brandName.trim().slice(0, 120)
          : existing.brandName,
      supportEmail:
        typeof patch.supportEmail === 'string' && patch.supportEmail.trim().length > 0
          ? patch.supportEmail.trim().slice(0, 120)
          : existing.supportEmail,
      portalAccentColor: sanitizeHexColor(
        patch.portalAccentColor,
        existing.portalAccentColor,
      ),
      policy: nextPolicy,
    };

    const saved = ledger.upsertShop(updated);
    return {
      ok: true,
      shop: { ...saved, accessToken: undefined },
    };
  });

  app.get('/api/rmas', async (req, reply) => {
    const q = req.query as { shop?: string };
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    ledger.ensureShop(shopDomain);
    const rmas = ledger.listRmas(shopDomain);
    const analytics = ledger.getRetentionAnalytics(shopDomain);
    return { rmas, analytics };
  });

  app.get('/api/rmas/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { shop?: string };
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const rma = ledger.getRmaById(id, shopDomain);
    if (!rma) {
      return reply.code(404).send({ ok: false, error: 'RMA not found' });
    }
    const events = ledger.getRmaEvents(rma.id);
    return { ok: true, rma, events };
  });

  app.post('/api/rmas/:id/transition', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { shop?: string };
    const body = (req.body ?? {}) as {
      shop?: string;
      toStatus?: RmaStatus;
      actor?: string;
      note?: string;
      trackingNumber?: string;
      carrier?: string;
    };
    const shopDomain = resolveShopDomain(
      q.shop ?? body.shop,
      config.defaultShopDomain,
    );
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    if (!body.toStatus || !VALID_RMA_STATUSES.has(body.toStatus)) {
      return reply.code(400).send({
        ok: false,
        error: 'Valid toStatus is required',
      });
    }
    try {
      const rma = ledger.transitionRmaStatus({
        rmaId: id,
        shopDomain,
        toStatus: body.toStatus,
        actor: body.actor,
        note: body.note,
        trackingNumber: body.trackingNumber,
        carrier: body.carrier,
      });
      return { ok: true, rma, events: ledger.getRmaEvents(rma.id) };
    } catch (err) {
      if (err instanceof InvalidTransitionError) {
        return reply.code(409).send({
          ok: false,
          code: 'INVALID_TRANSITION',
          error: err.message,
        });
      }
      if (err instanceof Error && err.message === 'RMA_NOT_FOUND') {
        return reply.code(404).send({ ok: false, error: 'RMA not found' });
      }
      throw err;
    }
  });

  app.get('/api/analytics', async (req, reply) => {
    const q = req.query as { shop?: string };
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    ledger.ensureShop(shopDomain);
    return {
      ok: true,
      shopDomain,
      analytics: ledger.getRetentionAnalytics(shopDomain),
    };
  });

  app.get('/api/orders', async (req, reply) => {
    const q = req.query as { shop?: string };
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    ledger.ensureShop(shopDomain);
    return { ok: true, orders: ledger.listOrders(shopDomain) };
  });

  // Seed realistic delivered apparel order for instant local walkthrough
  app.post('/api/demo/seed-order', async (req, reply) => {
    const q = req.query as { shop?: string };
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const now = new Date();
    const created = new Date(now.getTime() - 12 * 86_400_000).toISOString();
    const fulfilled = new Date(now.getTime() - 10 * 86_400_000).toISOString();
    const delivered = new Date(now.getTime() - 5 * 86_400_000).toISOString();
    const suffix = Math.floor(1000 + Math.random() * 9000);

    const order = ledger.upsertShopifyOrder(shopDomain, {
      id: `demo-${Date.now()}-${suffix}`,
      name: `#${suffix}`,
      email: 'alex.buyer@atelier-demo.example',
      currency: 'USD',
      created_at: created,
      financial_status: 'paid',
      fulfillment_status: 'fulfilled',
      customer: {
        id: '9001001',
        email: 'alex.buyer@atelier-demo.example',
        first_name: 'Alex',
        last_name: 'Morgan',
      },
      shipping_lines: [{ price: '12.00' }],
      line_items: [
        {
          id: `li-hoodie-${suffix}`,
          product_id: 'prod-101',
          variant_id: 'var-hoodie-m',
          title: 'Merino Wool Everyday Hoodie',
          variant_title: 'Charcoal / M',
          sku: 'MWH-CHR-M',
          product_type: 'apparel',
          tags: ['bestseller', 'winter'],
          price: '120.00',
          quantity: 1,
          fulfillment_status: 'fulfilled',
          exchange_variants: [
            {
              variantId: 'var-hoodie-s',
              title: 'Charcoal / S',
              sku: 'MWH-CHR-S',
              unitPriceCents: 12000,
              inventoryQuantity: 6,
            },
            {
              variantId: 'var-hoodie-l',
              title: 'Charcoal / L',
              sku: 'MWH-CHR-L',
              unitPriceCents: 12000,
              inventoryQuantity: 8,
            },
            {
              variantId: 'var-hoodie-xl-cashmere',
              title: 'Cashmere Blend / XL',
              sku: 'MWH-CSH-XL',
              unitPriceCents: 14500,
              inventoryQuantity: 3,
            },
          ],
        },
        {
          id: `li-beanie-${suffix}`,
          product_id: 'prod-102',
          variant_id: 'var-beanie-os',
          title: 'Ribbed Knit Beanie',
          variant_title: 'Navy / One Size',
          sku: 'RKB-NVY-OS',
          product_type: 'accessories',
          tags: ['final-sale', 'clearance'],
          price: '24.00',
          quantity: 1,
          fulfillment_status: 'fulfilled',
        },
      ],
      fulfillments: [
        {
          id: `ful-${suffix}`,
          status: 'success',
          shipment_status: 'delivered',
          created_at: fulfilled,
          updated_at: delivered,
          delivered_at: delivered,
          line_items: [
            { id: `li-hoodie-${suffix}`, quantity: 1 },
            { id: `li-beanie-${suffix}`, quantity: 1 },
          ],
        },
      ],
    });

    return { ok: true, order };
  });

  // --- Pro CSV Analytics Export (CSV Formula Injection Defense + Sanitized Content-Disposition) ---
  app.get('/api/export/returns.csv', async (req, reply) => {
    const q = req.query as { shop?: string };
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const shop = ledger.ensureShop(shopDomain);
    const entitlement = canExportReturnsCsv(shop);
    if (!entitlement.allowed) {
      return reply.code(403).send({
        ok: false,
        code: 'PLAN_FEATURE_LOCKED',
        error: entitlement.reason,
      });
    }

    const rmas = ledger.listRmas(shopDomain, 10_000);
    const exported = generateReturnsCsv(shopDomain, rmas);
    const safeFilename = sanitizeDownloadFilename(exported.filename);

    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${safeFilename}"`)
      .send(exported.csv);
  });

  // --- Shopify GraphQL Billing API Subscription Flow ---
  app.post('/api/billing/subscribe', async (req, reply) => {
    const body = (req.body ?? {}) as { shop?: string; plan?: PlanTier };
    const shopDomain = resolveShopDomain(body.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const planTier = body.plan;
    if (planTier !== 'starter' && planTier !== 'pro') {
      return reply.code(400).send({
        ok: false,
        error: 'Paid plan must be "starter" ($19/mo) or "pro" ($49/mo)',
      });
    }
    const shop = ledger.ensureShop(shopDomain);
    try {
      const sub = await createShopifySubscription({
        shop,
        planTier,
        appUrl: config.appUrl,
        apiVersion: config.shopifyApiVersion,
        fetchFn: options.billingFetchFn,
      });
      ledger.recordPendingSubscription(shopDomain, planTier, sub.subscriptionId);
      return sub;
    } catch (err) {
      if (err instanceof BillingAccessTokenRequiredError) {
        return reply.code(403).send({
          ok: false,
          code: 'BILLING_TOKEN_REQUIRED',
          error: err.message,
        });
      }
      throw err;
    }
  });

  app.get('/api/billing/callback', async (req, reply) => {
    const q = req.query as { shop?: string; plan?: PlanTier; charge_id?: string };
    const shopDomain = resolveShopDomain(q.shop, config.defaultShopDomain);
    if (!shopDomain) {
      return reply.code(400).send({ ok: false, error: 'Invalid shop domain' });
    }
    const plan = q.plan;
    const chargeId = q.charge_id?.trim();

    if ((plan !== 'starter' && plan !== 'pro') || !chargeId) {
      return reply.code(400).send({
        ok: false,
        error: 'Missing valid plan and charge_id',
      });
    }

    if (!ledger.hasPendingSubscription(shopDomain, plan, chargeId)) {
      return reply.code(403).send({
        ok: false,
        code: 'UNVERIFIED_SUBSCRIPTION',
        error:
          'Invalid, expired, or unverified Shopify Billing charge_id for this shop and plan.',
      });
    }

    const shop = ledger.ensureShop(shopDomain);
    const verification = await verifyShopifySubscriptionActive({
      shop,
      subscriptionId: chargeId,
      apiVersion: config.shopifyApiVersion,
      fetchFn: options.billingFetchFn,
    });
    if (!verification.verified) {
      return reply.code(403).send({
        ok: false,
        code: 'UNVERIFIED_SUBSCRIPTION',
        status: verification.status,
        error:
          verification.reason ??
          'Shopify Billing subscription has not been confirmed as ACTIVE.',
      });
    }

    const activated = ledger.activateVerifiedSubscription(
      shopDomain,
      plan,
      chargeId,
    );
    if (!activated) {
      return reply.code(403).send({
        ok: false,
        code: 'UNVERIFIED_SUBSCRIPTION',
        error:
          'Invalid, expired, or unverified Shopify Billing charge_id for this shop and plan.',
      });
    }

    return {
      ok: true,
      shopDomain,
      activePlan: activated.plan,
      subscriptionId: activated.billingSubscriptionId,
    };
  });

  return { app, ledger };
}
