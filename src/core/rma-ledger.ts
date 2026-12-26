import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ExchangeVariantOption,
  OrderLineItemRecord,
  OrderRecord,
  PlanTier,
  ResolutionType,
  ReturnPolicyConfig,
  ReturnReason,
  RmaEventRecord,
  RmaItemRecord,
  RmaRecord,
  RmaStatus,
  ShopSettings,
  ShopifyFulfillmentWebhookPayload,
  ShopifyOrderWebhookPayload,
} from '../types/return.js';
import { divideBigIntHalfUp, toCents } from './money.js';
import {
  createDefaultReturnPolicy,
  evaluateLineItemEligibility,
  getNetUnitPriceCents,
  normalizeTagsList,
  type EligibilityDenial,
  type LineItemEligibilityResult,
} from './rules-engine.js';
import {
  compareResolutions,
  computeRetentionAnalytics,
  type ResolutionComparison,
  type RetentionAnalyticsReport,
} from './resolution-engine.js';
import { checkRmaQuota } from '../shopify/billing.js';

export const GENERIC_PORTAL_LOOKUP_ERROR =
  'We could not find an eligible order matching those details. Please check your order number and email address.';

export const ALLOWED_RMA_TRANSITIONS: Record<RmaStatus, readonly RmaStatus[]> = {
  REQUESTED: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['IN_TRANSIT', 'RECEIVED', 'CANCELLED'],
  IN_TRANSIT: ['RECEIVED', 'CANCELLED'],
  RECEIVED: ['RESOLVED', 'REJECTED'],
  RESOLVED: [],
  REJECTED: [],
  CANCELLED: [],
};

export class ReturnEligibilityError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly denials: EligibilityDenial[] = [],
  ) {
    super(message);
    this.name = 'ReturnEligibilityError';
  }
}

export class InvalidTransitionError extends Error {
  constructor(
    public readonly fromStatus: RmaStatus,
    public readonly toStatus: RmaStatus,
  ) {
    super(
      `Invalid RMA state transition: ${fromStatus} -> ${toStatus} is not permitted.`,
    );
    this.name = 'InvalidTransitionError';
  }
}

export class QuotaExceededError extends Error {
  constructor(
    message: string,
    public readonly used: number,
    public readonly limit: number,
  ) {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

export class OrderNotFoundError extends Error {
  constructor(message = GENERIC_PORTAL_LOOKUP_ERROR) {
    super(message);
    this.name = 'OrderNotFoundError';
  }
}

export interface CreateRmaLineRequest {
  lineItemId: string;
  quantity: number;
  exchangeVariantId?: string;
}

export interface PortalLookupOrderView {
  orderId: string;
  orderName: string;
  currency: string;
  createdAt: string;
  fulfilledAt: string | null;
  deliveredAt: string | null;
  shippingCents: number;
  policySummary: {
    defaultWindowDays: number;
    windowAnchor: ReturnPolicyConfig['windowAnchor'];
    bonusStoreCreditPercent: number;
    restockingFeeType: ReturnPolicyConfig['restockingFeeType'];
    restockingFeePercent: number;
    restockingFeeFixedCents: number;
    allowInstantExchange: boolean;
    allowStoreCredit: boolean;
    allowOriginalRefund: boolean;
  };
  items: Array<{
    lineItemId: string;
    shopifyLineItemId: string;
    title: string;
    variantTitle: string | null;
    sku: string | null;
    productType: string | null;
    tags: string[];
    unitPriceCents: number;
    netUnitPriceCents: number;
    exchangeVariants: ExchangeVariantOption[];
    eligibility: LineItemEligibilityResult;
  }>;
  existingRmas: Array<{
    id: string;
    rmaNumber: string;
    status: RmaStatus;
    resolutionType: ResolutionType;
    createdAt: string;
    merchandiseSubtotalCents: number;
    storeCreditTotalCents: number;
    refundAmountCents: number;
    amountToCollectCents: number;
  }>;
}

export function normalizeOrderNumber(raw: string): string {
  return raw.trim().replace(/^#+/, '').toUpperCase();
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function createDefaultShopSettings(
  shopDomain: string,
  options?: { plan?: PlanTier; isDevStore?: boolean },
): ShopSettings {
  const now = new Date().toISOString();
  return {
    shopDomain,
    plan: options?.plan ?? 'free',
    isDevStore: options?.isDevStore ?? false,
    brandName: 'Atelier FairReturn Store',
    supportEmail: 'returns@atelier-demo.example',
    portalAccentColor: '#008060',
    policy: createDefaultReturnPolicy(),
    installedAt: now,
    uninstalledAt: null,
    updatedAt: now,
  };
}

export class RmaLedger {
  private readonly db: DatabaseSync;
  private readonly portalLookupSecret: string;
  private readonly dummyEmailDigest: Buffer;

  constructor(databasePath: string, portalLookupSecret = 'fairreturn-lookup-key') {
    if (databasePath !== ':memory:') {
      fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    }
    this.db = new DatabaseSync(databasePath);
    this.portalLookupSecret = portalLookupSecret;
    this.dummyEmailDigest = crypto
      .createHmac('sha256', this.portalLookupSecret)
      .update('__fairreturn_nonexistent_order_sentinel__')
      .digest();

    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS shops (
        shop_domain TEXT PRIMARY KEY,
        plan TEXT NOT NULL DEFAULT 'free',
        is_dev_store INTEGER NOT NULL DEFAULT 0,
        access_token TEXT,
        billing_subscription_id TEXT,
        billing_status TEXT,
        brand_name TEXT NOT NULL,
        support_email TEXT NOT NULL,
        portal_accent_color TEXT NOT NULL DEFAULT '#008060',
        policy_json TEXT NOT NULL,
        installed_at TEXT NOT NULL,
        uninstalled_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS billing_subscriptions (
        subscription_id TEXT PRIMARY KEY,
        shop_domain TEXT NOT NULL,
        plan TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        activated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        shop_domain TEXT NOT NULL,
        shopify_order_id TEXT NOT NULL,
        order_name TEXT NOT NULL,
        normalized_order_number TEXT NOT NULL,
        customer_id TEXT,
        customer_email TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'USD',
        shipping_cents INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        fulfilled_at TEXT,
        delivered_at TEXT,
        financial_status TEXT NOT NULL DEFAULT 'paid',
        fulfillment_status TEXT NOT NULL DEFAULT 'unfulfilled',
        raw_json TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE(shop_domain, shopify_order_id)
      );

      CREATE INDEX IF NOT EXISTS idx_orders_lookup
        ON orders(shop_domain, normalized_order_number);

      CREATE TABLE IF NOT EXISTS order_line_items (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        shop_domain TEXT NOT NULL,
        shopify_line_item_id TEXT NOT NULL,
        product_id TEXT,
        variant_id TEXT,
        title TEXT NOT NULL,
        variant_title TEXT,
        sku TEXT,
        product_type TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        unit_price_cents INTEGER NOT NULL,
        discount_per_unit_cents INTEGER NOT NULL DEFAULT 0,
        quantity_ordered INTEGER NOT NULL,
        quantity_fulfilled INTEGER NOT NULL DEFAULT 0,
        fulfilled_at TEXT,
        delivered_at TEXT,
        exchange_variants_json TEXT NOT NULL DEFAULT '[]',
        UNIQUE(order_id, shopify_line_item_id)
      );

      CREATE TABLE IF NOT EXISTS rma_counters (
        shop_domain TEXT NOT NULL,
        year INTEGER NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(shop_domain, year)
      );

      CREATE TABLE IF NOT EXISTS rmas (
        id TEXT PRIMARY KEY,
        rma_number TEXT NOT NULL,
        shop_domain TEXT NOT NULL,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        shopify_order_id TEXT NOT NULL,
        order_name TEXT NOT NULL,
        customer_id TEXT,
        customer_email TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'USD',
        status TEXT NOT NULL,
        resolution_type TEXT NOT NULL,
        reason TEXT NOT NULL,
        customer_note TEXT,
        merchandise_subtotal_cents INTEGER NOT NULL,
        restocking_fee_cents INTEGER NOT NULL,
        bonus_credit_cents INTEGER NOT NULL,
        store_credit_total_cents INTEGER NOT NULL,
        exchange_target_subtotal_cents INTEGER NOT NULL,
        exchange_price_diff_cents INTEGER NOT NULL,
        amount_to_collect_cents INTEGER NOT NULL,
        refund_amount_cents INTEGER NOT NULL,
        retained_revenue_cents INTEGER NOT NULL,
        upsell_revenue_cents INTEGER NOT NULL,
        keep_the_item INTEGER NOT NULL DEFAULT 0,
        tracking_number TEXT,
        carrier TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        resolved_at TEXT,
        UNIQUE(shop_domain, rma_number)
      );

      CREATE INDEX IF NOT EXISTS idx_rmas_shop_created
        ON rmas(shop_domain, created_at);
      CREATE INDEX IF NOT EXISTS idx_rmas_order
        ON rmas(shop_domain, order_id);

      CREATE TABLE IF NOT EXISTS rma_items (
        id TEXT PRIMARY KEY,
        rma_id TEXT NOT NULL REFERENCES rmas(id) ON DELETE CASCADE,
        order_line_item_id TEXT NOT NULL REFERENCES order_line_items(id) ON DELETE CASCADE,
        shopify_line_item_id TEXT NOT NULL,
        title TEXT NOT NULL,
        variant_title TEXT,
        sku TEXT,
        quantity INTEGER NOT NULL,
        unit_net_price_cents INTEGER NOT NULL,
        line_subtotal_cents INTEGER NOT NULL,
        exchange_variant_id TEXT,
        exchange_variant_title TEXT,
        exchange_unit_price_cents INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_rma_items_line
        ON rma_items(order_line_item_id);

      CREATE TABLE IF NOT EXISTS rma_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        rma_id TEXT NOT NULL REFERENCES rmas(id) ON DELETE CASCADE,
        shop_domain TEXT NOT NULL,
        from_status TEXT,
        to_status TEXT NOT NULL,
        actor TEXT NOT NULL,
        note TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS gdpr_requests (
        id TEXT PRIMARY KEY,
        shop_domain TEXT NOT NULL,
        topic TEXT NOT NULL,
        customer_id TEXT,
        customer_email TEXT,
        status TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  /**
   * Executes a synchronous callback inside an atomic SQLite `BEGIN IMMEDIATE` write transaction.
   * Retries transient SQLITE_BUSY lock contentions cleanly across concurrent DB connections.
   */
  private runImmediateTx<T>(fn: () => T): T {
    const maxAttempts = 12;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let begun = false;
      try {
        this.db.exec('BEGIN IMMEDIATE');
        begun = true;
        const result = fn();
        this.db.exec('COMMIT');
        return result;
      } catch (err) {
        if (begun) {
          try {
            this.db.exec('ROLLBACK');
          } catch {
            // ignore rollback error when already rolled back
          }
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (
          (msg.includes('SQLITE_BUSY') || msg.includes('database is locked')) &&
          attempt < maxAttempts - 1
        ) {
          continue;
        }
        throw err;
      }
    }
    throw new Error('Failed to acquire SQLite write lock after retries');
  }

  // --- Shop & Policy Management ---

  ensureShop(
    shopDomain: string,
    defaults?: { plan?: PlanTier; isDevStore?: boolean },
  ): ShopSettings {
    const existing = this.getShop(shopDomain);
    if (existing) return existing;
    const created = createDefaultShopSettings(shopDomain, defaults);
    this.upsertShop(created);
    return created;
  }

  getShop(shopDomain: string): ShopSettings | null {
    const row = this.db
      .prepare('SELECT * FROM shops WHERE shop_domain = ?')
      .get(shopDomain) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapShopRow(row);
  }

  upsertShop(shop: ShopSettings): ShopSettings {
    const updatedAt = new Date().toISOString();
    const record: ShopSettings = { ...shop, updatedAt };
    this.db
      .prepare(
        `INSERT INTO shops (
          shop_domain, plan, is_dev_store, access_token, billing_subscription_id,
          billing_status, brand_name, support_email, portal_accent_color, policy_json,
          installed_at, uninstalled_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(shop_domain) DO UPDATE SET
          plan = excluded.plan,
          is_dev_store = excluded.is_dev_store,
          access_token = excluded.access_token,
          billing_subscription_id = excluded.billing_subscription_id,
          billing_status = excluded.billing_status,
          brand_name = excluded.brand_name,
          support_email = excluded.support_email,
          portal_accent_color = excluded.portal_accent_color,
          policy_json = excluded.policy_json,
          uninstalled_at = excluded.uninstalled_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.shopDomain,
        record.plan,
        record.isDevStore ? 1 : 0,
        record.accessToken ?? null,
        record.billingSubscriptionId ?? null,
        record.billingStatus ?? null,
        record.brandName,
        record.supportEmail,
        record.portalAccentColor,
        JSON.stringify(record.policy),
        record.installedAt,
        record.uninstalledAt ?? null,
        record.updatedAt,
      );
    return record;
  }

  recordPendingSubscription(
    shopDomain: string,
    plan: Exclude<PlanTier, 'free'>,
    subscriptionId: string,
  ): void {
    this.ensureShop(shopDomain);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO billing_subscriptions (
          subscription_id, shop_domain, plan, status, created_at, activated_at
        ) VALUES (?, ?, ?, 'PENDING', ?, NULL)`,
      )
      .run(subscriptionId, shopDomain, plan, now);
  }

  hasPendingSubscription(
    shopDomain: string,
    plan: Exclude<PlanTier, 'free'>,
    chargeId: string,
  ): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS ok FROM billing_subscriptions
         WHERE subscription_id = ? AND shop_domain = ? AND plan = ? AND status = 'PENDING'`,
      )
      .get(chargeId, shopDomain, plan) as { ok: number } | undefined;
    return Boolean(row?.ok);
  }

  activateVerifiedSubscription(
    shopDomain: string,
    plan: Exclude<PlanTier, 'free'>,
    chargeId: string,
  ): ShopSettings | null {
    return this.runImmediateTx(() => {
      const pending = this.db
        .prepare(
          `SELECT * FROM billing_subscriptions
           WHERE subscription_id = ? AND shop_domain = ? AND plan = ? AND status = 'PENDING'`,
        )
        .get(chargeId, shopDomain, plan) as Record<string, unknown> | undefined;

      if (!pending) {
        return null;
      }

      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE billing_subscriptions SET status = 'ACTIVE', activated_at = ?
           WHERE subscription_id = ?`,
        )
        .run(now, chargeId);

      const shop = this.ensureShop(shopDomain);
      return this.upsertShop({
        ...shop,
        plan,
        billingSubscriptionId: chargeId,
        billingStatus: 'ACTIVE',
      });
    });
  }

  setShopBillingState(
    shopDomain: string,
    updates: { plan?: PlanTier; isDevStore?: boolean; accessToken?: string },
  ): ShopSettings {
    const shop = this.ensureShop(shopDomain);
    return this.upsertShop({
      ...shop,
      ...(updates.plan !== undefined ? { plan: updates.plan } : {}),
      ...(updates.isDevStore !== undefined ? { isDevStore: updates.isDevStore } : {}),
      ...(updates.accessToken !== undefined ? { accessToken: updates.accessToken } : {}),
    });
  }

  markShopUninstalled(shopDomain: string): void {
    const existing = this.getShop(shopDomain);
    if (!existing) return;
    this.upsertShop({
      ...existing,
      accessToken: undefined,
      billingStatus: 'CANCELLED',
      uninstalledAt: new Date().toISOString(),
    });
  }

  private mapShopRow(row: Record<string, unknown>): ShopSettings {
    const defaults = createDefaultReturnPolicy();
    let parsedPolicy: Partial<ReturnPolicyConfig> = {};
    try {
      parsedPolicy = JSON.parse(String(row.policy_json || '{}')) as Partial<ReturnPolicyConfig>;
    } catch {
      parsedPolicy = {};
    }
    return {
      shopDomain: String(row.shop_domain),
      plan: (String(row.plan) as PlanTier) || 'free',
      isDevStore: Number(row.is_dev_store) === 1,
      ...(row.access_token ? { accessToken: String(row.access_token) } : {}),
      ...(row.billing_subscription_id
        ? { billingSubscriptionId: String(row.billing_subscription_id) }
        : {}),
      ...(row.billing_status ? { billingStatus: String(row.billing_status) } : {}),
      brandName: String(row.brand_name),
      supportEmail: String(row.support_email),
      portalAccentColor: String(row.portal_accent_color || '#008060'),
      policy: { ...defaults, ...parsedPolicy },
      installedAt: String(row.installed_at),
      uninstalledAt: row.uninstalled_at ? String(row.uninstalled_at) : null,
      updatedAt: String(row.updated_at),
    };
  }

  // --- Orders & Fulfillments Ingestion ---

  upsertShopifyOrder(
    shopDomain: string,
    payload: ShopifyOrderWebhookPayload,
  ): OrderRecord {
    return this.runImmediateTx(() => {
      this.ensureShop(shopDomain);
      const shopifyOrderId = String(payload.id);
      const now = new Date().toISOString();

      const existingOrderRow = this.db
        .prepare(
          'SELECT id, fulfilled_at, delivered_at FROM orders WHERE shop_domain = ? AND shopify_order_id = ?',
        )
        .get(shopDomain, shopifyOrderId) as
        | { id: string; fulfilled_at: string | null; delivered_at: string | null }
        | undefined;

      const orderId = existingOrderRow?.id ?? crypto.randomUUID();
      const orderName =
        payload.name?.trim() ||
        (payload.order_number !== undefined ? `#${payload.order_number}` : `#${shopifyOrderId}`);
      const normalizedNumber = normalizeOrderNumber(orderName);
      const customerEmail = normalizeEmail(
        payload.contact_email || payload.email || payload.customer?.email || '',
      );
      const customerName =
        [payload.customer?.first_name, payload.customer?.last_name]
          .filter(Boolean)
          .join(' ')
          .trim() || 'Shopify Customer';
      const customerId =
        payload.customer?.id !== undefined ? String(payload.customer.id) : null;
      const rawCurrency = (payload.currency || 'USD').trim().toUpperCase();
      const currency = /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : 'USD';
      const shippingCents = (payload.shipping_lines ?? []).reduce((sum, sl) => {
        const amt = sl.discounted_price ?? sl.price ?? 0;
        return sum + toCents(amt);
      }, 0);
      const createdAt = payload.created_at || now;

      // Aggregate fulfillment & delivery timestamps per line item from embedded fulfillments
      const itemFulfillmentMap = new Map<
        string,
        { qty: number; fulfilledAt: string | null; deliveredAt: string | null }
      >();
      let orderFulfilledAt: string | null = existingOrderRow?.fulfilled_at ?? null;
      let orderDeliveredAt: string | null = existingOrderRow?.delivered_at ?? null;

      for (const ful of payload.fulfillments ?? []) {
        if (ful.status && ful.status.toLowerCase() === 'cancelled') continue;
        const fTime = ful.created_at || ful.updated_at || now;
        const isDelivered =
          ful.shipment_status?.toLowerCase() === 'delivered' || Boolean(ful.delivered_at);
        const dTime = isDelivered ? (ful.delivered_at || ful.updated_at || fTime) : null;

        if (!orderFulfilledAt || fTime > orderFulfilledAt) orderFulfilledAt = fTime;
        if (dTime && (!orderDeliveredAt || dTime > orderDeliveredAt)) orderDeliveredAt = dTime;

        for (const fli of ful.line_items ?? []) {
          const key = String(fli.id);
          const prev = itemFulfillmentMap.get(key) ?? {
            qty: 0,
            fulfilledAt: null,
            deliveredAt: null,
          };
          prev.qty += Math.max(0, Math.trunc(fli.quantity ?? 0));
          if (!prev.fulfilledAt || fTime > prev.fulfilledAt) prev.fulfilledAt = fTime;
          if (dTime && (!prev.deliveredAt || dTime > prev.deliveredAt)) {
            prev.deliveredAt = dTime;
          }
          itemFulfillmentMap.set(key, prev);
        }
      }

      const fulfillmentStatus =
        payload.fulfillment_status ||
        (orderDeliveredAt ? 'fulfilled' : orderFulfilledAt ? 'partial' : 'unfulfilled');

      this.db
        .prepare(
          `INSERT INTO orders (
            id, shop_domain, shopify_order_id, order_name, normalized_order_number,
            customer_id, customer_email, customer_name, currency, shipping_cents,
            created_at, fulfilled_at, delivered_at, financial_status, fulfillment_status,
            raw_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(shop_domain, shopify_order_id) DO UPDATE SET
            order_name = excluded.order_name,
            normalized_order_number = excluded.normalized_order_number,
            customer_id = COALESCE(excluded.customer_id, orders.customer_id),
            customer_email = CASE WHEN excluded.customer_email <> '' THEN excluded.customer_email ELSE orders.customer_email END,
            customer_name = excluded.customer_name,
            currency = excluded.currency,
            shipping_cents = excluded.shipping_cents,
            fulfilled_at = COALESCE(excluded.fulfilled_at, orders.fulfilled_at),
            delivered_at = COALESCE(excluded.delivered_at, orders.delivered_at),
            financial_status = excluded.financial_status,
            fulfillment_status = excluded.fulfillment_status,
            raw_json = excluded.raw_json,
            updated_at = excluded.updated_at`,
        )
        .run(
          orderId,
          shopDomain,
          shopifyOrderId,
          orderName,
          normalizedNumber,
          customerId,
          customerEmail,
          customerName,
          currency,
          shippingCents,
          createdAt,
          orderFulfilledAt,
          orderDeliveredAt,
          payload.financial_status || 'paid',
          fulfillmentStatus,
          JSON.stringify(payload),
          now,
        );

      for (const li of payload.line_items ?? []) {
        const shopifyLineItemId = String(li.id);
        const existingLi = this.db
          .prepare(
            `SELECT id, quantity_fulfilled, fulfilled_at, delivered_at, exchange_variants_json
             FROM order_line_items WHERE order_id = ? AND shopify_line_item_id = ?`,
          )
          .get(orderId, shopifyLineItemId) as
          | {
              id: string;
              quantity_fulfilled: number;
              fulfilled_at: string | null;
              delivered_at: string | null;
              exchange_variants_json: string;
            }
          | undefined;

        const lineId = existingLi?.id ?? crypto.randomUUID();
        const qtyOrdered = Math.max(1, Math.trunc(li.quantity));
        const unitPriceCents = toCents(li.price);

        // Compute total line discount from discount_allocations or total_discount
        let totalDiscountCents = 0;
        if (li.discount_allocations && li.discount_allocations.length > 0) {
          totalDiscountCents = li.discount_allocations.reduce(
            (sum, d) => sum + toCents(d.amount ?? 0),
            0,
          );
        } else if (li.total_discount !== undefined) {
          totalDiscountCents = toCents(li.total_discount);
        }
        const discountPerUnitCents =
          totalDiscountCents > 0
            ? Number(divideBigIntHalfUp(BigInt(totalDiscountCents), BigInt(qtyOrdered)))
            : 0;

        const fulInfo = itemFulfillmentMap.get(shopifyLineItemId);
        let qtyFulfilled = existingLi?.quantity_fulfilled ?? 0;
        if (fulInfo && fulInfo.qty > 0) {
          qtyFulfilled = Math.min(qtyOrdered, Math.max(qtyFulfilled, fulInfo.qty));
        } else if (li.fulfillment_status === 'fulfilled') {
          qtyFulfilled = qtyOrdered;
        } else if (typeof li.fulfillable_quantity === 'number') {
          qtyFulfilled = Math.max(
            qtyFulfilled,
            Math.max(0, qtyOrdered - Math.trunc(li.fulfillable_quantity)),
          );
        }

        const liFulfilledAt =
          fulInfo?.fulfilledAt ??
          existingLi?.fulfilled_at ??
          (qtyFulfilled > 0 ? orderFulfilledAt : null);
        const liDeliveredAt =
          fulInfo?.deliveredAt ??
          existingLi?.delivered_at ??
          (qtyFulfilled > 0 ? orderDeliveredAt : null);

        const tags = normalizeTagsList(li.tags);
        const exchangeVariantsJson =
          li.exchange_variants !== undefined
            ? JSON.stringify(li.exchange_variants)
            : (existingLi?.exchange_variants_json ?? '[]');

        this.db
          .prepare(
            `INSERT INTO order_line_items (
              id, order_id, shop_domain, shopify_line_item_id, product_id, variant_id,
              title, variant_title, sku, product_type, tags_json,
              unit_price_cents, discount_per_unit_cents, quantity_ordered, quantity_fulfilled,
              fulfilled_at, delivered_at, exchange_variants_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(order_id, shopify_line_item_id) DO UPDATE SET
              title = excluded.title,
              variant_title = excluded.variant_title,
              sku = excluded.sku,
              product_type = excluded.product_type,
              tags_json = excluded.tags_json,
              unit_price_cents = excluded.unit_price_cents,
              discount_per_unit_cents = excluded.discount_per_unit_cents,
              quantity_ordered = excluded.quantity_ordered,
              quantity_fulfilled = MAX(order_line_items.quantity_fulfilled, excluded.quantity_fulfilled),
              fulfilled_at = COALESCE(excluded.fulfilled_at, order_line_items.fulfilled_at),
              delivered_at = COALESCE(excluded.delivered_at, order_line_items.delivered_at),
              exchange_variants_json = excluded.exchange_variants_json`,
          )
          .run(
            lineId,
            orderId,
            shopDomain,
            shopifyLineItemId,
            li.product_id !== undefined ? String(li.product_id) : null,
            li.variant_id !== undefined ? String(li.variant_id) : null,
            li.title,
            li.variant_title ?? null,
            li.sku ?? null,
            li.product_type ?? null,
            JSON.stringify(tags),
            unitPriceCents,
            discountPerUnitCents,
            qtyOrdered,
            qtyFulfilled,
            liFulfilledAt,
            liDeliveredAt,
            exchangeVariantsJson,
          );
      }

      const synced = this.getOrderByIdInternal(orderId);
      if (!synced) {
        throw new Error('Order failed to persist');
      }
      return synced;
    });
  }

  /**
   * Processes Shopify `fulfillments/update` webhook, capturing authoritative carrier `deliveredAt`
   * timestamps so the Delivery-Date Return Window starts on actual delivery day.
   */
  applyFulfillmentUpdate(
    shopDomain: string,
    payload: ShopifyFulfillmentWebhookPayload,
  ): {
    updated: boolean;
    orderId?: string;
    deliveredAt?: string | null;
    reason?: string;
  } {
    return this.runImmediateTx(() => {
      const shopifyOrderId = String(payload.order_id);
      const orderRow = this.db
        .prepare(
          'SELECT id, fulfilled_at, delivered_at FROM orders WHERE shop_domain = ? AND shopify_order_id = ?',
        )
        .get(shopDomain, shopifyOrderId) as
        | { id: string; fulfilled_at: string | null; delivered_at: string | null }
        | undefined;

      if (!orderRow) {
        return {
          updated: false,
          reason: `Order ${shopifyOrderId} not synced yet`,
        };
      }

      if (payload.status?.toLowerCase() === 'cancelled') {
        return {
          updated: false,
          orderId: orderRow.id,
          deliveredAt: orderRow.delivered_at,
          reason: 'Ignored cancelled fulfillment',
        };
      }

      const now = new Date().toISOString();
      const deliveredEvent = (payload.events ?? []).find(
        (ev) => ev.status?.toLowerCase() === 'delivered',
      );
      const isDelivered =
        payload.shipment_status?.toLowerCase() === 'delivered' ||
        Boolean(payload.delivered_at) ||
        Boolean(deliveredEvent);

      const fulfilledAt =
        payload.created_at || payload.updated_at || orderRow.fulfilled_at || now;
      const deliveredAt = isDelivered
        ? payload.delivered_at ||
          deliveredEvent?.happened_at ||
          payload.updated_at ||
          now
        : orderRow.delivered_at;

      this.db
        .prepare(
          `UPDATE orders
           SET fulfilled_at = COALESCE(?, fulfilled_at),
               delivered_at = COALESCE(?, delivered_at),
               fulfillment_status = 'fulfilled',
               updated_at = ?
           WHERE id = ?`,
        )
        .run(fulfilledAt, deliveredAt, now, orderRow.id);

      const fulItems = payload.line_items ?? [];
      if (fulItems.length > 0) {
        for (const fli of fulItems) {
          const shopifyLineId = String(fli.id);
          const qty = Math.max(0, Math.trunc(fli.quantity ?? 0));
          this.db
            .prepare(
              `UPDATE order_line_items
               SET quantity_fulfilled = MIN(quantity_ordered, MAX(quantity_fulfilled, ?)),
                   fulfilled_at = COALESCE(?, fulfilled_at),
                   delivered_at = COALESCE(?, delivered_at)
               WHERE order_id = ? AND shopify_line_item_id = ?`,
            )
            .run(
              qty > 0 ? qty : 1,
              fulfilledAt,
              deliveredAt,
              orderRow.id,
              shopifyLineId,
            );
        }
      } else {
        // Whole-order fulfillment/delivery update
        this.db
          .prepare(
            `UPDATE order_line_items
             SET quantity_fulfilled = quantity_ordered,
                 fulfilled_at = COALESCE(?, fulfilled_at),
                 delivered_at = COALESCE(?, delivered_at)
             WHERE order_id = ?`,
          )
          .run(fulfilledAt, deliveredAt, orderRow.id);
      }

      return {
        updated: true,
        orderId: orderRow.id,
        deliveredAt,
      };
    });
  }

  listOrders(shopDomain: string, limit = 100): OrderRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM orders WHERE shop_domain = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(shopDomain, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.hydrateOrder(r));
  }

  getOrderByShopifyId(shopDomain: string, shopifyOrderId: string): OrderRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM orders WHERE shop_domain = ? AND shopify_order_id = ?',
      )
      .get(shopDomain, shopifyOrderId) as Record<string, unknown> | undefined;
    return row ? this.hydrateOrder(row) : null;
  }

  private getOrderByIdInternal(orderId: string): OrderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM orders WHERE id = ?')
      .get(orderId) as Record<string, unknown> | undefined;
    return row ? this.hydrateOrder(row) : null;
  }

  private hydrateOrder(row: Record<string, unknown>): OrderRecord {
    const orderId = String(row.id);
    const liRows = this.db
      .prepare('SELECT * FROM order_line_items WHERE order_id = ? ORDER BY rowid ASC')
      .all(orderId) as Array<Record<string, unknown>>;

    const lineItems: OrderLineItemRecord[] = liRows.map((li) => ({
      id: String(li.id),
      orderId: String(li.order_id),
      shopDomain: String(li.shop_domain),
      shopifyLineItemId: String(li.shopify_line_item_id),
      productId: li.product_id ? String(li.product_id) : null,
      variantId: li.variant_id ? String(li.variant_id) : null,
      title: String(li.title),
      variantTitle: li.variant_title ? String(li.variant_title) : null,
      sku: li.sku ? String(li.sku) : null,
      productType: li.product_type ? String(li.product_type) : null,
      tags: JSON.parse(String(li.tags_json || '[]')) as string[],
      unitPriceCents: Number(li.unit_price_cents),
      discountPerUnitCents: Number(li.discount_per_unit_cents),
      quantityOrdered: Number(li.quantity_ordered),
      quantityFulfilled: Number(li.quantity_fulfilled),
      fulfilledAt: li.fulfilled_at ? String(li.fulfilled_at) : null,
      deliveredAt: li.delivered_at ? String(li.delivered_at) : null,
      exchangeVariants: JSON.parse(
        String(li.exchange_variants_json || '[]'),
      ) as ExchangeVariantOption[],
    }));

    return {
      id: orderId,
      shopDomain: String(row.shop_domain),
      shopifyOrderId: String(row.shopify_order_id),
      orderName: String(row.order_name),
      normalizedOrderNumber: String(row.normalized_order_number),
      customerId: row.customer_id ? String(row.customer_id) : null,
      customerEmail: String(row.customer_email),
      customerName: String(row.customer_name),
      currency: String(row.currency),
      shippingCents: Number(row.shipping_cents),
      createdAt: String(row.created_at),
      fulfilledAt: row.fulfilled_at ? String(row.fulfilled_at) : null,
      deliveredAt: row.delivered_at ? String(row.delivered_at) : null,
      financialStatus: String(row.financial_status),
      fulfillmentStatus: String(row.fulfillment_status),
      lineItems,
      updatedAt: String(row.updated_at),
    };
  }

  // --- Anti-Order-Enumeration Constant-Time Buyer Ownership Verification ---

  private computeEmailDigest(normalizedEmail: string): Buffer {
    return crypto
      .createHmac('sha256', this.portalLookupSecret)
      .update(normalizedEmail)
      .digest();
  }

  /**
   * Verifies `(orderNumber + email)` ownership in constant time without leaking whether
   * an order number exists or belongs to someone else.
   */
  verifyOrderOwnership(
    shopDomain: string,
    orderNumber: string,
    email: string,
  ): OrderRecord | null {
    const normOrder = normalizeOrderNumber(orderNumber);
    const normEmail = normalizeEmail(email);

    const row = normOrder
      ? (this.db
          .prepare(
            `SELECT * FROM orders
             WHERE shop_domain = ? AND normalized_order_number = ?
             LIMIT 1`,
          )
          .get(shopDomain, normOrder) as Record<string, unknown> | undefined)
      : undefined;

    const storedEmail = row ? normalizeEmail(String(row.customer_email || '')) : '';
    const submittedDigest = this.computeEmailDigest(normEmail);
    const storedDigest =
      row && storedEmail && storedEmail !== 'redacted@gdpr.invalid'
        ? this.computeEmailDigest(storedEmail)
        : this.dummyEmailDigest;

    // Always run timingSafeEqual over 32-byte digests regardless of whether the order exists
    const matched = crypto.timingSafeEqual(submittedDigest, storedDigest);
    if (!row || !storedEmail || !normEmail || storedEmail === 'redacted@gdpr.invalid' || !matched) {
      return null;
    }

    return this.hydrateOrder(row);
  }

  getAlreadyReturnedQuantity(shopDomain: string, orderLineItemId: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(ri.quantity), 0) AS qty
         FROM rma_items ri
         INNER JOIN rmas r ON r.id = ri.rma_id
         WHERE r.shop_domain = ?
           AND ri.order_line_item_id = ?
           AND r.status NOT IN ('REJECTED', 'CANCELLED')`,
      )
      .get(shopDomain, orderLineItemId) as { qty: number } | undefined;
    return Number(row?.qty ?? 0);
  }

  lookupOrderForPortal(params: {
    shopDomain: string;
    orderNumber: string;
    email: string;
    now?: Date;
  }): { ok: true; order: PortalLookupOrderView } | { ok: false; error: string } {
    const shop = this.ensureShop(params.shopDomain);
    const order = this.verifyOrderOwnership(
      params.shopDomain,
      params.orderNumber,
      params.email,
    );
    if (!order) {
      return { ok: false, error: GENERIC_PORTAL_LOOKUP_ERROR };
    }

    const now = params.now ?? new Date();
    const items = order.lineItems.map((item) => {
      const alreadyReturnedQty = this.getAlreadyReturnedQuantity(
        params.shopDomain,
        item.id,
      );
      const eligibility = evaluateLineItemEligibility({
        order,
        item,
        alreadyReturnedQty,
        policy: shop.policy,
        now,
      });
      return {
        lineItemId: item.id,
        shopifyLineItemId: item.shopifyLineItemId,
        title: item.title,
        variantTitle: item.variantTitle,
        sku: item.sku,
        productType: item.productType,
        tags: item.tags,
        unitPriceCents: item.unitPriceCents,
        netUnitPriceCents: getNetUnitPriceCents(item),
        exchangeVariants: item.exchangeVariants,
        eligibility,
      };
    });

    const existingRmas = this.listRmasByOrder(params.shopDomain, order.id).map(
      (r) => ({
        id: r.id,
        rmaNumber: r.rmaNumber,
        status: r.status,
        resolutionType: r.resolutionType,
        createdAt: r.createdAt,
        merchandiseSubtotalCents: r.merchandiseSubtotalCents,
        storeCreditTotalCents: r.storeCreditTotalCents,
        refundAmountCents: r.refundAmountCents,
        amountToCollectCents: r.amountToCollectCents,
      }),
    );

    return {
      ok: true,
      order: {
        orderId: order.id,
        orderName: order.orderName,
        currency: order.currency,
        createdAt: order.createdAt,
        fulfilledAt: order.fulfilledAt,
        deliveredAt: order.deliveredAt,
        shippingCents: order.shippingCents,
        policySummary: {
          defaultWindowDays: shop.policy.defaultWindowDays,
          windowAnchor: shop.policy.windowAnchor,
          bonusStoreCreditPercent: shop.policy.bonusStoreCreditPercent,
          restockingFeeType: shop.policy.restockingFeeType,
          restockingFeePercent: shop.policy.restockingFeePercent,
          restockingFeeFixedCents: shop.policy.restockingFeeFixedCents,
          allowInstantExchange: shop.policy.allowInstantExchange,
          allowStoreCredit: shop.policy.allowStoreCredit,
          allowOriginalRefund: shop.policy.allowOriginalRefund,
        },
        items,
        existingRmas,
      },
    };
  }

  quotePortalResolution(params: {
    shopDomain: string;
    orderNumber: string;
    email: string;
    items: CreateRmaLineRequest[];
    reason: ReturnReason;
    now?: Date;
  }):
    | { ok: true; comparison: ResolutionComparison }
    | { ok: false; statusCode: number; code: string; error: string; denials?: EligibilityDenial[] } {
    const shop = this.ensureShop(params.shopDomain);
    const order = this.verifyOrderOwnership(
      params.shopDomain,
      params.orderNumber,
      params.email,
    );
    if (!order) {
      return {
        ok: false,
        statusCode: 404,
        code: 'ORDER_NOT_FOUND',
        error: GENERIC_PORTAL_LOOKUP_ERROR,
      };
    }

    if (!Array.isArray(params.items) || params.items.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        code: 'NO_ITEMS_SELECTED',
        error: 'Please select at least one item to return or exchange.',
      };
    }

    const seenLineIds = new Set<string>();
    const resolutionInputs: Array<{
      lineItemId: string;
      title: string;
      variantTitle: string | null;
      quantity: number;
      netUnitPriceCents: number;
      selectedExchangeVariant?: ExchangeVariantOption | null;
    }> = [];

    for (const reqItem of params.items) {
      if (seenLineIds.has(reqItem.lineItemId)) {
        return {
          ok: false,
          statusCode: 400,
          code: 'DUPLICATE_LINE_ITEM',
          error: 'Duplicate line item detected in return request.',
        };
      }
      seenLineIds.add(reqItem.lineItemId);

      const line = order.lineItems.find(
        (li) =>
          li.id === reqItem.lineItemId ||
          li.shopifyLineItemId === reqItem.lineItemId,
      );
      if (!line) {
        return {
          ok: false,
          statusCode: 400,
          code: 'LINE_ITEM_NOT_FOUND',
          error: 'Requested line item does not belong to this order.',
        };
      }

      const alreadyReturnedQty = this.getAlreadyReturnedQuantity(
        params.shopDomain,
        line.id,
      );
      const elig = evaluateLineItemEligibility({
        order,
        item: line,
        alreadyReturnedQty,
        requestedQty: reqItem.quantity,
        policy: shop.policy,
        now: params.now,
      });

      if (!elig.eligible) {
        return {
          ok: false,
          statusCode: 422,
          code: elig.denials[0]?.code ?? 'INELIGIBLE',
          error: elig.denials.map((d) => d.message).join(' '),
          denials: elig.denials,
        };
      }

      const selectedVariant = reqItem.exchangeVariantId
        ? line.exchangeVariants.find((v) => v.variantId === reqItem.exchangeVariantId) ?? null
        : null;

      resolutionInputs.push({
        lineItemId: line.id,
        title: line.title,
        variantTitle: line.variantTitle,
        quantity: reqItem.quantity,
        netUnitPriceCents: elig.netUnitPriceCents,
        selectedExchangeVariant: selectedVariant,
      });
    }

    const comparison = compareResolutions({
      items: resolutionInputs,
      policy: shop.policy,
      reason: params.reason,
      currency: order.currency,
      originalShippingCents: order.shippingCents,
    });

    return { ok: true, comparison };
  }

  // --- Atomic RMA Creation & Strict State Machine ---

  getMonthlyRmaCount(shopDomain: string, yearMonth?: string): number {
    const ym = yearMonth ?? new Date().toISOString().slice(0, 7);
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM rmas
         WHERE shop_domain = ?
           AND substr(created_at, 1, 7) = ?
           AND status <> 'CANCELLED'`,
      )
      .get(shopDomain, ym) as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  /**
   * Atomically validates return eligibility, quantity ceilings, exchange stock, and plan quota
   * inside a SQLite `BEGIN IMMEDIATE` write lock to eliminate double-return race conditions.
   */
  createRmaAtomic(params: {
    shopDomain: string;
    orderId: string;
    items: CreateRmaLineRequest[];
    resolutionType: ResolutionType;
    reason: ReturnReason;
    customerNote?: string;
    actor?: string;
    now?: Date;
  }): RmaRecord {
    return this.runImmediateTx(() => {
      const shop = this.ensureShop(params.shopDomain);
      const nowDate = params.now ?? new Date();
      const nowIso = nowDate.toISOString();

      // 1. Enforce plan RMA quota atomically
      const monthlyUsed = this.getMonthlyRmaCount(
        params.shopDomain,
        nowIso.slice(0, 7),
      );
      const quota = checkRmaQuota(shop, monthlyUsed);
      if (!quota.allowed) {
        throw new QuotaExceededError(
          quota.reason ?? 'Monthly RMA quota exceeded',
          monthlyUsed,
          quota.plan.monthlyRmaLimit ?? 0,
        );
      }

      // 2. Validate order exists for this shop
      const order = this.getOrderByIdInternal(params.orderId);
      if (!order || order.shopDomain !== params.shopDomain) {
        throw new OrderNotFoundError();
      }

      if (!Array.isArray(params.items) || params.items.length === 0) {
        throw new ReturnEligibilityError(
          'At least one item must be selected for return.',
          'NO_ITEMS_SELECTED',
        );
      }

      // 3. Re-evaluate eligibility & anti-double-return ceiling UNDER BEGIN IMMEDIATE lock
      const seenLineIds = new Set<string>();
      const preparedItems: Array<{
        line: OrderLineItemRecord;
        quantity: number;
        netUnitPriceCents: number;
        selectedVariant: ExchangeVariantOption | null;
      }> = [];

      for (const reqItem of params.items) {
        const line = order.lineItems.find(
          (li) =>
            li.id === reqItem.lineItemId ||
            li.shopifyLineItemId === reqItem.lineItemId,
        );
        if (!line) {
          throw new ReturnEligibilityError(
            'Requested line item does not belong to this order.',
            'LINE_ITEM_NOT_FOUND',
          );
        }
        if (seenLineIds.has(line.id)) {
          throw new ReturnEligibilityError(
            'Duplicate line item detected in return request.',
            'DUPLICATE_LINE_ITEM',
          );
        }
        seenLineIds.add(line.id);

        const alreadyReturnedQty = this.getAlreadyReturnedQuantity(
          params.shopDomain,
          line.id,
        );
        const elig = evaluateLineItemEligibility({
          order,
          item: line,
          alreadyReturnedQty,
          requestedQty: reqItem.quantity,
          policy: shop.policy,
          now: nowDate,
        });

        if (!elig.eligible) {
          throw new ReturnEligibilityError(
            elig.denials.map((d) => d.message).join(' '),
            elig.denials[0]?.code ?? 'INELIGIBLE',
            elig.denials,
          );
        }

        let selectedVariant: ExchangeVariantOption | null = null;
        if (params.resolutionType === 'INSTANT_EXCHANGE') {
          if (!reqItem.exchangeVariantId) {
            throw new ReturnEligibilityError(
              `Please select a replacement variant for "${line.title}".`,
              'MISSING_EXCHANGE_VARIANT',
            );
          }
          selectedVariant =
            line.exchangeVariants.find(
              (v) => v.variantId === reqItem.exchangeVariantId,
            ) ?? null;
          if (!selectedVariant) {
            throw new ReturnEligibilityError(
              `Selected exchange variant "${reqItem.exchangeVariantId}" is not available for "${line.title}".`,
              'INVALID_EXCHANGE_VARIANT',
            );
          }
          if (selectedVariant.inventoryQuantity < reqItem.quantity) {
            throw new ReturnEligibilityError(
              `Replacement variant "${selectedVariant.title}" has insufficient stock (${selectedVariant.inventoryQuantity} available, ${reqItem.quantity} requested).`,
              'VARIANT_OUT_OF_STOCK',
            );
          }
        }

        preparedItems.push({
          line,
          quantity: reqItem.quantity,
          netUnitPriceCents: elig.netUnitPriceCents,
          selectedVariant,
        });
      }

      // 4. Compute exact integer-cent resolution figures
      const comparison = compareResolutions({
        items: preparedItems.map((p) => ({
          lineItemId: p.line.id,
          title: p.line.title,
          variantTitle: p.line.variantTitle,
          quantity: p.quantity,
          netUnitPriceCents: p.netUnitPriceCents,
          selectedExchangeVariant: p.selectedVariant,
        })),
        policy: shop.policy,
        reason: params.reason,
        currency: order.currency,
        originalShippingCents: order.shippingCents,
      });

      let restockingFeeCents = 0;
      let bonusCreditCents = 0;
      let storeCreditTotalCents = 0;
      let exchangeTargetSubtotalCents = 0;
      let exchangePriceDiffCents = 0;
      let amountToCollectCents = 0;
      let refundAmountCents = 0;
      let retainedRevenueCents = 0;
      let upsellRevenueCents = 0;

      if (params.resolutionType === 'INSTANT_EXCHANGE') {
        if (!comparison.instantExchange.available) {
          throw new ReturnEligibilityError(
            comparison.instantExchange.unavailableReason ??
              'Instant exchange is not available.',
            'RESOLUTION_UNAVAILABLE',
          );
        }
        restockingFeeCents = comparison.instantExchange.restockingFeeCents;
        exchangeTargetSubtotalCents =
          comparison.instantExchange.exchangeTargetSubtotalCents;
        exchangePriceDiffCents = comparison.instantExchange.priceDifferenceCents;
        amountToCollectCents = comparison.instantExchange.amountToCollectCents;
        refundAmountCents = comparison.instantExchange.amountToRefundCents;
        retainedRevenueCents =
          comparison.instantExchange.originalValueRetainedCents;
        upsellRevenueCents = comparison.instantExchange.upsellRevenueCents;
      } else if (params.resolutionType === 'STORE_CREDIT') {
        if (!comparison.bonusStoreCredit.available) {
          throw new ReturnEligibilityError(
            comparison.bonusStoreCredit.unavailableReason ??
              'Store credit is not available.',
            'RESOLUTION_UNAVAILABLE',
          );
        }
        restockingFeeCents = comparison.bonusStoreCredit.restockingFeeCents;
        bonusCreditCents = comparison.bonusStoreCredit.bonusCreditCents;
        storeCreditTotalCents = comparison.bonusStoreCredit.totalStoreCreditCents;
        retainedRevenueCents = comparison.bonusStoreCredit.retainedRevenueCents;
      } else {
        if (!comparison.originalRefund.available) {
          throw new ReturnEligibilityError(
            comparison.originalRefund.unavailableReason ??
              'Original payment refund is not available.',
            'RESOLUTION_UNAVAILABLE',
          );
        }
        restockingFeeCents = comparison.originalRefund.restockingFeeCents;
        refundAmountCents = comparison.originalRefund.netRefundCents;
        retainedRevenueCents = 0;
      }

      // 5. Atomically reserve exchange variant inventory
      if (params.resolutionType === 'INSTANT_EXCHANGE') {
        for (const p of preparedItems) {
          if (!p.selectedVariant) continue;
          const updatedVariants = p.line.exchangeVariants.map((v) =>
            v.variantId === p.selectedVariant!.variantId
              ? { ...v, inventoryQuantity: Math.max(0, v.inventoryQuantity - p.quantity) }
              : v,
          );
          this.db
            .prepare(
              'UPDATE order_line_items SET exchange_variants_json = ? WHERE id = ?',
            )
            .run(JSON.stringify(updatedVariants), p.line.id);
        }
      }

      // 6. Allocate gap-free sequential RMA number per shop & year
      const year = nowDate.getUTCFullYear();
      this.db
        .prepare(
          `INSERT INTO rma_counters (shop_domain, year, last_seq) VALUES (?, ?, 1)
           ON CONFLICT(shop_domain, year) DO UPDATE SET last_seq = last_seq + 1`,
        )
        .run(params.shopDomain, year);
      const seqRow = this.db
        .prepare(
          'SELECT last_seq FROM rma_counters WHERE shop_domain = ? AND year = ?',
        )
        .get(params.shopDomain, year) as { last_seq: number };
      const rmaNumber = `RMA-${year}-${String(seqRow.last_seq).padStart(5, '0')}`;

      const rmaId = crypto.randomUUID();
      const cleanedNote = params.customerNote
        ? String(params.customerNote).trim().slice(0, 1000)
        : null;

      this.db
        .prepare(
          `INSERT INTO rmas (
            id, rma_number, shop_domain, order_id, shopify_order_id, order_name,
            customer_id, customer_email, customer_name, currency, status,
            resolution_type, reason, customer_note,
            merchandise_subtotal_cents, restocking_fee_cents, bonus_credit_cents,
            store_credit_total_cents, exchange_target_subtotal_cents, exchange_price_diff_cents,
            amount_to_collect_cents, refund_amount_cents, retained_revenue_cents,
            upsell_revenue_cents, keep_the_item, tracking_number, carrier,
            created_at, updated_at, resolved_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'REQUESTED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL)`,
        )
        .run(
          rmaId,
          rmaNumber,
          params.shopDomain,
          order.id,
          order.shopifyOrderId,
          order.orderName,
          order.customerId,
          order.customerEmail,
          order.customerName,
          order.currency,
          params.resolutionType,
          params.reason,
          cleanedNote,
          comparison.eligibleMerchandiseSubtotalCents,
          restockingFeeCents,
          bonusCreditCents,
          storeCreditTotalCents,
          exchangeTargetSubtotalCents,
          exchangePriceDiffCents,
          amountToCollectCents,
          refundAmountCents,
          retainedRevenueCents,
          upsellRevenueCents,
          comparison.keepTheItemSuggested ? 1 : 0,
          nowIso,
          nowIso,
        );

      for (const p of preparedItems) {
        this.db
          .prepare(
            `INSERT INTO rma_items (
              id, rma_id, order_line_item_id, shopify_line_item_id,
              title, variant_title, sku, quantity, unit_net_price_cents, line_subtotal_cents,
              exchange_variant_id, exchange_variant_title, exchange_unit_price_cents
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            crypto.randomUUID(),
            rmaId,
            p.line.id,
            p.line.shopifyLineItemId,
            p.line.title,
            p.line.variantTitle,
            p.line.sku,
            p.quantity,
            p.netUnitPriceCents,
            p.netUnitPriceCents * p.quantity,
            p.selectedVariant?.variantId ?? null,
            p.selectedVariant?.title ?? null,
            p.selectedVariant?.unitPriceCents ?? null,
          );
      }

      this.db
        .prepare(
          `INSERT INTO rma_events (
            rma_id, shop_domain, from_status, to_status, actor, note, metadata_json, created_at
          ) VALUES (?, ?, NULL, 'REQUESTED', ?, ?, ?, ?)`,
        )
        .run(
          rmaId,
          params.shopDomain,
          params.actor || 'buyer_portal',
          cleanedNote,
          JSON.stringify({
            resolutionType: params.resolutionType,
            reason: params.reason,
            merchandiseSubtotalCents: comparison.eligibleMerchandiseSubtotalCents,
          }),
          nowIso,
        );

      const created = this.getRmaByIdInternal(rmaId);
      if (!created) throw new Error('Failed to load created RMA');
      return created;
    });
  }

  /**
   * Buyer-authenticated wrapper: verifies `(orderNumber + email)` in constant time BEFORE atomic RMA creation.
   */
  createRmaForPortalBuyer(params: {
    shopDomain: string;
    orderNumber: string;
    email: string;
    items: CreateRmaLineRequest[];
    resolutionType: ResolutionType;
    reason: ReturnReason;
    customerNote?: string;
    now?: Date;
  }): RmaRecord {
    const order = this.verifyOrderOwnership(
      params.shopDomain,
      params.orderNumber,
      params.email,
    );
    if (!order) {
      throw new OrderNotFoundError();
    }
    return this.createRmaAtomic({
      shopDomain: params.shopDomain,
      orderId: order.id,
      items: params.items,
      resolutionType: params.resolutionType,
      reason: params.reason,
      customerNote: params.customerNote,
      actor: 'buyer_portal',
      now: params.now,
    });
  }

  /**
   * Transitions an RMA along the strict state machine (`REQUESTED -> APPROVED -> IN_TRANSIT -> RECEIVED -> RESOLVED`,
   * or `REJECTED / CANCELLED`) atomically inside `BEGIN IMMEDIATE`.
   */
  transitionRmaStatus(params: {
    rmaId: string;
    shopDomain?: string;
    toStatus: RmaStatus;
    actor?: string;
    note?: string;
    trackingNumber?: string;
    carrier?: string;
  }): RmaRecord {
    return this.runImmediateTx(() => {
      const rma = this.getRmaByIdInternal(params.rmaId);
      if (!rma || (params.shopDomain && rma.shopDomain !== params.shopDomain)) {
        throw new Error('RMA_NOT_FOUND');
      }

      const allowed = ALLOWED_RMA_TRANSITIONS[rma.status];
      if (!allowed.includes(params.toStatus)) {
        throw new InvalidTransitionError(rma.status, params.toStatus);
      }

      const now = new Date().toISOString();
      const resolvedAt = params.toStatus === 'RESOLVED' ? now : rma.resolvedAt;
      const trackingNumber =
        params.trackingNumber !== undefined
          ? params.trackingNumber.trim().slice(0, 128) || null
          : rma.trackingNumber;
      const carrier =
        params.carrier !== undefined
          ? params.carrier.trim().slice(0, 64) || null
          : rma.carrier;

      this.db
        .prepare(
          `UPDATE rmas
           SET status = ?,
               tracking_number = ?,
               carrier = ?,
               updated_at = ?,
               resolved_at = ?
           WHERE id = ?`,
        )
        .run(params.toStatus, trackingNumber, carrier, now, resolvedAt, rma.id);

      // Restore reserved exchange variant inventory if an exchange RMA is rejected or cancelled
      if (
        rma.resolutionType === 'INSTANT_EXCHANGE' &&
        (params.toStatus === 'REJECTED' || params.toStatus === 'CANCELLED')
      ) {
        for (const item of rma.items) {
          if (!item.exchangeVariantId) continue;
          const liRow = this.db
            .prepare(
              'SELECT exchange_variants_json FROM order_line_items WHERE id = ?',
            )
            .get(item.orderLineItemId) as
            | { exchange_variants_json: string }
            | undefined;
          if (!liRow) continue;
          const variants = JSON.parse(
            liRow.exchange_variants_json || '[]',
          ) as ExchangeVariantOption[];
          const restored = variants.map((v) =>
            v.variantId === item.exchangeVariantId
              ? { ...v, inventoryQuantity: v.inventoryQuantity + item.quantity }
              : v,
          );
          this.db
            .prepare(
              'UPDATE order_line_items SET exchange_variants_json = ? WHERE id = ?',
            )
            .run(JSON.stringify(restored), item.orderLineItemId);
        }
      }

      this.db
        .prepare(
          `INSERT INTO rma_events (
            rma_id, shop_domain, from_status, to_status, actor, note, metadata_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          rma.id,
          rma.shopDomain,
          rma.status,
          params.toStatus,
          params.actor || 'merchant_admin',
          params.note ? params.note.trim().slice(0, 500) : null,
          JSON.stringify({
            ...(trackingNumber ? { trackingNumber } : {}),
            ...(carrier ? { carrier } : {}),
          }),
          now,
        );

      const updated = this.getRmaByIdInternal(rma.id);
      if (!updated) throw new Error('RMA_NOT_FOUND');
      return updated;
    });
  }

  getRmaById(rmaId: string, shopDomain?: string): RmaRecord | null {
    const rma = this.getRmaByIdInternal(rmaId);
    if (!rma) return null;
    if (shopDomain && rma.shopDomain !== shopDomain) return null;
    return rma;
  }

  getRmaEvents(rmaId: string): RmaEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM rma_events WHERE rma_id = ? ORDER BY id ASC')
      .all(rmaId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      rmaId: String(r.rma_id),
      shopDomain: String(r.shop_domain),
      fromStatus: r.from_status ? (String(r.from_status) as RmaStatus) : null,
      toStatus: String(r.to_status) as RmaStatus,
      actor: String(r.actor),
      note: r.note ? String(r.note) : null,
      metadata: JSON.parse(String(r.metadata_json || '{}')) as Record<
        string,
        unknown
      >,
      createdAt: String(r.created_at),
    }));
  }

  listRmas(shopDomain: string, limit = 500): RmaRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM rmas WHERE shop_domain = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(shopDomain, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.hydrateRma(r));
  }

  listRmasByOrder(shopDomain: string, orderId: string): RmaRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM rmas WHERE shop_domain = ? AND order_id = ? ORDER BY created_at DESC`,
      )
      .all(shopDomain, orderId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.hydrateRma(r));
  }

  getRetentionAnalytics(shopDomain: string): RetentionAnalyticsReport {
    const rmas = this.listRmas(shopDomain, 10_000);
    return computeRetentionAnalytics(rmas);
  }

  private getRmaByIdInternal(rmaId: string): RmaRecord | null {
    const row = this.db
      .prepare('SELECT * FROM rmas WHERE id = ?')
      .get(rmaId) as Record<string, unknown> | undefined;
    return row ? this.hydrateRma(row) : null;
  }

  private hydrateRma(row: Record<string, unknown>): RmaRecord {
    const rmaId = String(row.id);
    const itemRows = this.db
      .prepare('SELECT * FROM rma_items WHERE rma_id = ? ORDER BY rowid ASC')
      .all(rmaId) as Array<Record<string, unknown>>;

    const items: RmaItemRecord[] = itemRows.map((ir) => ({
      id: String(ir.id),
      rmaId: String(ir.rma_id),
      orderLineItemId: String(ir.order_line_item_id),
      shopifyLineItemId: String(ir.shopify_line_item_id),
      title: String(ir.title),
      variantTitle: ir.variant_title ? String(ir.variant_title) : null,
      sku: ir.sku ? String(ir.sku) : null,
      quantity: Number(ir.quantity),
      unitNetPriceCents: Number(ir.unit_net_price_cents),
      lineSubtotalCents: Number(ir.line_subtotal_cents),
      exchangeVariantId: ir.exchange_variant_id
        ? String(ir.exchange_variant_id)
        : null,
      exchangeVariantTitle: ir.exchange_variant_title
        ? String(ir.exchange_variant_title)
        : null,
      exchangeUnitPriceCents:
        ir.exchange_unit_price_cents !== null &&
        ir.exchange_unit_price_cents !== undefined
          ? Number(ir.exchange_unit_price_cents)
          : null,
    }));

    return {
      id: rmaId,
      rmaNumber: String(row.rma_number),
      shopDomain: String(row.shop_domain),
      orderId: String(row.order_id),
      shopifyOrderId: String(row.shopify_order_id),
      orderName: String(row.order_name),
      customerId: row.customer_id ? String(row.customer_id) : null,
      customerEmail: String(row.customer_email),
      customerName: String(row.customer_name),
      currency: String(row.currency),
      status: String(row.status) as RmaStatus,
      resolutionType: String(row.resolution_type) as ResolutionType,
      reason: String(row.reason) as ReturnReason,
      customerNote: row.customer_note ? String(row.customer_note) : null,
      merchandiseSubtotalCents: Number(row.merchandise_subtotal_cents),
      restockingFeeCents: Number(row.restocking_fee_cents),
      bonusCreditCents: Number(row.bonus_credit_cents),
      storeCreditTotalCents: Number(row.store_credit_total_cents),
      exchangeTargetSubtotalCents: Number(row.exchange_target_subtotal_cents),
      exchangePriceDiffCents: Number(row.exchange_price_diff_cents),
      amountToCollectCents: Number(row.amount_to_collect_cents),
      refundAmountCents: Number(row.refund_amount_cents),
      retainedRevenueCents: Number(row.retained_revenue_cents),
      upsellRevenueCents: Number(row.upsell_revenue_cents),
      keepTheItem: Number(row.keep_the_item) === 1,
      trackingNumber: row.tracking_number ? String(row.tracking_number) : null,
      carrier: row.carrier ? String(row.carrier) : null,
      items,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    };
  }

  // --- Mandatory Shopify GDPR Compliance Handlers ---

  handleCustomerDataRequest(params: {
    shopDomain: string;
    customerId?: string;
    customerEmail?: string;
    ordersRequested?: Array<string | number>;
  }): Record<string, unknown> {
    const email = params.customerEmail
      ? normalizeEmail(params.customerEmail)
      : null;
    const customerId = params.customerId ? String(params.customerId) : null;
    const orderIds = (params.ordersRequested ?? []).map((id) => String(id));

    const matchedOrders = this.listOrders(params.shopDomain, 10_000).filter(
      (o) =>
        (customerId && o.customerId === customerId) ||
        (email && normalizeEmail(o.customerEmail) === email) ||
        orderIds.includes(o.shopifyOrderId),
    );
    const matchedRmas = this.listRmas(params.shopDomain, 10_000).filter(
      (r) =>
        (customerId && r.customerId === customerId) ||
        (email && normalizeEmail(r.customerEmail) === email) ||
        orderIds.includes(r.shopifyOrderId),
    );

    const summary = {
      shopDomain: params.shopDomain,
      matchedOrdersCount: matchedOrders.length,
      matchedRmasCount: matchedRmas.length,
      orders: matchedOrders.map((o) => ({
        shopifyOrderId: o.shopifyOrderId,
        orderName: o.orderName,
        customerEmail: o.customerEmail,
        deliveredAt: o.deliveredAt,
      })),
      rmas: matchedRmas.map((r) => ({
        rmaNumber: r.rmaNumber,
        orderName: r.orderName,
        status: r.status,
        resolutionType: r.resolutionType,
        createdAt: r.createdAt,
      })),
    };

    const auditSummary = {
      shopDomain: params.shopDomain,
      matchedOrdersCount: matchedOrders.length,
      matchedRmasCount: matchedRmas.length,
    };

    // Never persist raw customer PII in gdpr_requests audit log
    this.db
      .prepare(
        `INSERT INTO gdpr_requests (id, shop_domain, topic, customer_id, customer_email, status, summary_json, created_at)
         VALUES (?, ?, 'customers/data_request', NULL, NULL, 'FULFILLED', ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        params.shopDomain,
        JSON.stringify(auditSummary),
        new Date().toISOString(),
      );

    return summary;
  }

  handleCustomerRedact(params: {
    shopDomain: string;
    customerId?: string;
    customerEmail?: string;
    ordersToRedact?: Array<string | number>;
  }): Record<string, unknown> {
    return this.runImmediateTx(() => {
      const email = params.customerEmail
        ? normalizeEmail(params.customerEmail)
        : null;
      const customerId = params.customerId ? String(params.customerId) : null;
      const orderIds = (params.ordersToRedact ?? []).map((id) => String(id));
      const now = new Date().toISOString();

      let redactedOrders = 0;
      let redactedRmas = 0;

      const orders = this.listOrders(params.shopDomain, 10_000).filter(
        (o) =>
          (customerId && o.customerId === customerId) ||
          (email && normalizeEmail(o.customerEmail) === email) ||
          orderIds.includes(o.shopifyOrderId),
      );

      for (const o of orders) {
        this.db
          .prepare(
            `UPDATE orders
             SET customer_id = NULL,
                 customer_email = 'redacted@gdpr.invalid',
                 customer_name = 'REDACTED',
                 raw_json = NULL,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(now, o.id);
        redactedOrders += 1;
      }

      const rmas = this.listRmas(params.shopDomain, 10_000).filter(
        (r) =>
          (customerId && r.customerId === customerId) ||
          (email && normalizeEmail(r.customerEmail) === email) ||
          orderIds.includes(r.shopifyOrderId),
      );

      for (const r of rmas) {
        this.db
          .prepare(
            `UPDATE rmas
             SET customer_id = NULL,
                 customer_email = 'redacted@gdpr.invalid',
                 customer_name = 'REDACTED',
                 customer_note = NULL,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(now, r.id);
        this.db
          .prepare(
            `UPDATE rma_events
             SET note = NULL
             WHERE rma_id = ? AND shop_domain = ?`,
          )
          .run(r.id, params.shopDomain);
        redactedRmas += 1;
      }

      // Scrub any legacy plaintext PII in gdpr_requests for this customer as well
      if (email || customerId) {
        this.db
          .prepare(
            `UPDATE gdpr_requests
             SET customer_id = NULL, customer_email = NULL
             WHERE shop_domain = ? AND (customer_email = ? OR customer_id = ?)`,
          )
          .run(params.shopDomain, email, customerId);
      }

      const subjectFingerprint = crypto
        .createHash('sha256')
        .update(`${params.shopDomain}|${customerId ?? ''}|${email ?? ''}`)
        .digest('hex')
        .slice(0, 16);

      const summary = {
        shopDomain: params.shopDomain,
        redactedOrders,
        redactedRmas,
        subjectFingerprintSha256Prefix: subjectFingerprint,
      };

      // Strictly zero plaintext PII stored in gdpr_requests
      this.db
        .prepare(
          `INSERT INTO gdpr_requests (id, shop_domain, topic, customer_id, customer_email, status, summary_json, created_at)
           VALUES (?, ?, 'customers/redact', NULL, NULL, 'COMPLETED', ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          params.shopDomain,
          JSON.stringify(summary),
          now,
        );

      return summary;
    });
  }

  listGdprRequests(shopDomain: string): Array<{
    id: string;
    shopDomain: string;
    topic: string;
    customerId: string | null;
    customerEmail: string | null;
    status: string;
    summaryJson: string;
    createdAt: string;
  }> {
    const rows = this.db
      .prepare('SELECT * FROM gdpr_requests WHERE shop_domain = ? ORDER BY created_at ASC')
      .all(shopDomain) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      shopDomain: String(r.shop_domain),
      topic: String(r.topic),
      customerId: r.customer_id ? String(r.customer_id) : null,
      customerEmail: r.customer_email ? String(r.customer_email) : null,
      status: String(r.status),
      summaryJson: String(r.summary_json),
      createdAt: String(r.created_at),
    }));
  }

  handleShopRedact(shopDomain: string): Record<string, unknown> {
    return this.runImmediateTx(() => {
      const orderCount = Number(
        (
          this.db
            .prepare('SELECT COUNT(*) AS cnt FROM orders WHERE shop_domain = ?')
            .get(shopDomain) as { cnt: number }
        ).cnt,
      );
      const rmaCount = Number(
        (
          this.db
            .prepare('SELECT COUNT(*) AS cnt FROM rmas WHERE shop_domain = ?')
            .get(shopDomain) as { cnt: number }
        ).cnt,
      );

      this.db.prepare('DELETE FROM rma_events WHERE shop_domain = ?').run(shopDomain);
      this.db.prepare('DELETE FROM rmas WHERE shop_domain = ?').run(shopDomain);
      this.db.prepare('DELETE FROM orders WHERE shop_domain = ?').run(shopDomain);
      this.db.prepare('DELETE FROM rma_counters WHERE shop_domain = ?').run(shopDomain);
      this.db
        .prepare('DELETE FROM billing_subscriptions WHERE shop_domain = ?')
        .run(shopDomain);
      this.db.prepare('DELETE FROM shops WHERE shop_domain = ?').run(shopDomain);

      const summary = {
        shopDomain,
        purgedOrders: orderCount,
        purgedRmas: rmaCount,
        shopDeleted: true,
      };

      this.db
        .prepare(
          `INSERT INTO gdpr_requests (id, shop_domain, topic, customer_id, customer_email, status, summary_json, created_at)
           VALUES (?, ?, 'shop/redact', NULL, NULL, 'COMPLETED', ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          shopDomain,
          JSON.stringify(summary),
          new Date().toISOString(),
        );

      return summary;
    });
  }
}
