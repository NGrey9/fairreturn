import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createServer, type ServerBundle } from '../src/server/app.js';
import {
  computeShopifyAppProxySignature,
  computeShopifyWebhookHmac,
} from '../src/shopify/hmac.js';

const TEST_HMAC_SECRET = 'fairreturn_adversarial_multitenant_secret';
const SHOP_A = 'tenant-alpha.myshopify.com';
const SHOP_B = 'tenant-beta.myshopify.com';

const bundles: ServerBundle[] = [];

function createMultiTenantServer(billingFetchFn?: typeof fetch): ServerBundle {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    SHOPIFY_API_SECRET: TEST_HMAC_SECRET,
    DEFAULT_SHOP_DOMAIN: 'default-demo.myshopify.com',
    APP_URL: 'https://fairreturn.test',
  });
  const bundle = createServer({ config, billingFetchFn });
  bundles.push(bundle);
  return bundle;
}

function seedDeliveredOrder(
  bundle: ServerBundle,
  shopDomain: string,
  opts: {
    shopifyOrderId: string;
    orderName: string;
    email: string;
    lineItemId: string;
    price?: string;
    quantity?: number;
    deliveredDaysAgo?: number;
    variantStock?: number;
  },
) {
  const now = new Date();
  const createdAt = new Date(now.getTime() - 10 * 86_400_000).toISOString();
  const deliveredAt =
    opts.deliveredDaysAgo !== undefined
      ? new Date(now.getTime() - opts.deliveredDaysAgo * 86_400_000).toISOString()
      : new Date(now.getTime() - 3 * 86_400_000).toISOString();

  return bundle.ledger.upsertShopifyOrder(shopDomain, {
    id: opts.shopifyOrderId,
    name: opts.orderName,
    email: opts.email,
    currency: 'USD',
    created_at: createdAt,
    customer: {
      id: `cust-${opts.shopifyOrderId}`,
      email: opts.email,
      first_name: 'Jordan',
      last_name: 'Lee',
    },
    shipping_lines: [{ price: '10.00' }],
    line_items: [
      {
        id: opts.lineItemId,
        title: 'Selvedge Denim Jacket',
        variant_title: 'Indigo / M',
        sku: 'SDJ-IND-M',
        product_type: 'apparel',
        price: opts.price ?? '150.00',
        quantity: opts.quantity ?? 1,
        fulfillment_status: 'fulfilled',
        exchange_variants: [
          {
            variantId: `var-l-${opts.lineItemId}`,
            title: 'Indigo / L',
            sku: 'SDJ-IND-L',
            unitPriceCents: 15000,
            inventoryQuantity: opts.variantStock ?? 2,
          },
        ],
      },
    ],
    fulfillments: [
      {
        id: `ful-${opts.shopifyOrderId}`,
        status: 'success',
        shipment_status: 'delivered',
        delivered_at: deliveredAt,
        line_items: [{ id: opts.lineItemId, quantity: opts.quantity ?? 1 }],
      },
    ],
  });
}

afterEach(async () => {
  while (bundles.length > 0) {
    const b = bundles.pop()!;
    await b.app.close();
    b.ledger.close();
  }
});

describe('FairReturn — 15 Adversarial Multi-Tenant Security & Isolation Probes', () => {
  it('Probe 01: blocks cross-tenant portal order lookup even with matching order number and buyer email', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });
    seedDeliveredOrder(bundle, SHOP_A, {
      shopifyOrderId: '1001',
      orderName: '#1001',
      email: 'alice@buyer.invalid',
      lineItemId: 'li-a1',
    });

    const respB = await bundle.app.inject({
      method: 'POST',
      url: '/api/portal/lookup',
      payload: { shop: SHOP_B, orderNumber: '#1001', email: 'alice@buyer.invalid' },
    });
    expect(respB.statusCode).toBe(404);
    expect(respB.json().ok).toBe(false);
  });

  it('Probe 02: blocks cross-tenant quote and RMA creation using another tenant lineItemId', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });
    const orderA = seedDeliveredOrder(bundle, SHOP_A, {
      shopifyOrderId: '1002',
      orderName: '#1002',
      email: 'shared@buyer.invalid',
      lineItemId: 'li-alpha-secret',
    });
    seedDeliveredOrder(bundle, SHOP_B, {
      shopifyOrderId: '1002',
      orderName: '#1002',
      email: 'shared@buyer.invalid',
      lineItemId: 'li-beta-own',
    });

    const quoteCross = await bundle.app.inject({
      method: 'POST',
      url: '/api/portal/quote',
      payload: {
        shop: SHOP_B,
        orderNumber: '#1002',
        email: 'shared@buyer.invalid',
        items: [{ lineItemId: orderA.lineItems[0]!.id, quantity: 1 }],
        reason: 'SIZE_TOO_SMALL',
      },
    });
    expect(quoteCross.statusCode).toBe(400);
    expect(quoteCross.json().code).toBe('LINE_ITEM_NOT_FOUND');

    const createCross = await bundle.app.inject({
      method: 'POST',
      url: '/api/portal/returns',
      payload: {
        shop: SHOP_B,
        orderNumber: '#1002',
        email: 'shared@buyer.invalid',
        items: [{ lineItemId: orderA.lineItems[0]!.id, quantity: 1 }],
        resolutionType: 'STORE_CREDIT',
        reason: 'SIZE_TOO_SMALL',
      },
    });
    expect(createCross.statusCode).toBe(422);
    expect(createCross.json().code).toBe('LINE_ITEM_NOT_FOUND');
    expect(bundle.ledger.listRmas(SHOP_A)).toHaveLength(0);
    expect(bundle.ledger.listRmas(SHOP_B)).toHaveLength(0);
  });

  it('Probe 03: blocks cross-tenant GET /api/rmas/:id IDOR enumeration', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });
    const orderA = seedDeliveredOrder(bundle, SHOP_A, {
      shopifyOrderId: '1003',
      orderName: '#1003',
      email: 'owner-a@buyer.invalid',
      lineItemId: 'li-a3',
    });
    const rmaA = bundle.ledger.createRmaAtomic({
      shopDomain: SHOP_A,
      orderId: orderA.id,
      items: [{ lineItemId: orderA.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'SIZE_TOO_SMALL',
    });

    const idorResp = await bundle.app.inject({
      method: 'GET',
      url: `/api/rmas/${rmaA.id}?shop=${SHOP_B}`,
    });
    expect(idorResp.statusCode).toBe(404);
    expect(idorResp.json().ok).toBe(false);
  });

  it('Probe 04: blocks cross-tenant RMA status transition mutation via POST /api/rmas/:id/transition', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });
    const orderA = seedDeliveredOrder(bundle, SHOP_A, {
      shopifyOrderId: '1004',
      orderName: '#1004',
      email: 'owner-a@buyer.invalid',
      lineItemId: 'li-a4',
    });
    const rmaA = bundle.ledger.createRmaAtomic({
      shopDomain: SHOP_A,
      orderId: orderA.id,
      items: [{ lineItemId: orderA.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'SIZE_TOO_LARGE',
    });

    const crossMutate = await bundle.app.inject({
      method: 'POST',
      url: `/api/rmas/${rmaA.id}/transition?shop=${SHOP_B}`,
      payload: { toStatus: 'REJECTED', note: 'cross-tenant sabotage' },
    });
    expect(crossMutate.statusCode).toBe(404);
    expect(bundle.ledger.getRmaById(rmaA.id, SHOP_A)?.status).toBe('REQUESTED');
    expect(bundle.ledger.getRmaEvents(rmaA.id)).toHaveLength(1);
  });

  it('Probe 05: isolates GET /api/rmas and GET /api/analytics revenue metrics strictly per tenant', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });
    const orderA = seedDeliveredOrder(bundle, SHOP_A, {
      shopifyOrderId: '1005',
      orderName: '#1005',
      email: 'vip-a@buyer.invalid',
      lineItemId: 'li-a5',
      price: '250.00',
    });
    bundle.ledger.createRmaAtomic({
      shopDomain: SHOP_A,
      orderId: orderA.id,
      items: [{ lineItemId: orderA.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'STYLE_NOT_AS_EXPECTED',
    });

    const rmasB = await bundle.app.inject({ method: 'GET', url: `/api/rmas?shop=${SHOP_B}` });
    const analyticsB = await bundle.app.inject({ method: 'GET', url: `/api/analytics?shop=${SHOP_B}` });
    expect(rmasB.statusCode).toBe(200);
    expect(rmasB.json().rmas).toHaveLength(0);
    expect(analyticsB.statusCode).toBe(200);
    expect(analyticsB.json().analytics.retainedRevenueCents).toBe(0);
    expect(analyticsB.json().analytics.totalRmas).toBe(0);
  });

  it('Probe 06: isolates Pro CSV export strictly per tenant with zero cross-shop leakage', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });
    const orderA = seedDeliveredOrder(bundle, SHOP_A, {
      shopifyOrderId: '1006',
      orderName: '#1006',
      email: 'confidential-a@buyer.invalid',
      lineItemId: 'li-a6',
    });
    bundle.ledger.createRmaAtomic({
      shopDomain: SHOP_A,
      orderId: orderA.id,
      items: [{ lineItemId: orderA.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'SIZE_TOO_SMALL',
    });

    const csvB = await bundle.app.inject({
      method: 'GET',
      url: `/api/export/returns.csv?shop=${SHOP_B}`,
    });
    expect(csvB.statusCode).toBe(200);
    expect(csvB.body).not.toContain('confidential-a@buyer.invalid');
    expect(csvB.body).not.toContain('#1006');
    expect(csvB.body.trim().split('\r\n')).toHaveLength(1);
  });

  it('Probe 07: isolates per-shop sequential RMA counters without UNIQUE collisions', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });
    const orderA = seedDeliveredOrder(bundle, SHOP_A, {
      shopifyOrderId: '1007',
      orderName: '#1007',
      email: 'a@buyer.invalid',
      lineItemId: 'li-a7',
    });
    const orderB = seedDeliveredOrder(bundle, SHOP_B, {
      shopifyOrderId: '1007',
      orderName: '#1007',
      email: 'b@buyer.invalid',
      lineItemId: 'li-b7',
    });

    const rmaA = bundle.ledger.createRmaAtomic({
      shopDomain: SHOP_A,
      orderId: orderA.id,
      items: [{ lineItemId: orderA.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'SIZE_TOO_SMALL',
    });
    const rmaB = bundle.ledger.createRmaAtomic({
      shopDomain: SHOP_B,
      orderId: orderB.id,
      items: [{ lineItemId: orderB.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'SIZE_TOO_LARGE',
    });

    expect(rmaA.rmaNumber).toMatch(/^RMA-\d{4}-00001$/);
    expect(rmaB.rmaNumber).toBe(rmaA.rmaNumber);
    expect(rmaA.id).not.toBe(rmaB.id);
  });

  it('Probe 08: scopes GDPR customers/redact strictly to target tenant and scrubs rma_events + stores zero raw PII in gdpr_requests', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });

    const sharedEmail = 'shared.customer@buyer.invalid';
    const orderA = seedDeliveredOrder(bundle, SHOP_A, {
      shopifyOrderId: '1008',
      orderName: '#1008',
      email: sharedEmail,
      lineItemId: 'li-a8',
    });
    const orderB = seedDeliveredOrder(bundle, SHOP_B, {
      shopifyOrderId: '1008',
      orderName: '#1008',
      email: sharedEmail,
      lineItemId: 'li-b8',
    });

    const rmaA = bundle.ledger.createRmaAtomic({
      shopDomain: SHOP_A,
      orderId: orderA.id,
      items: [{ lineItemId: orderA.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'OTHER',
      customerNote: 'Private phone 555-0100',
    });
    const rmaB = bundle.ledger.createRmaAtomic({
      shopDomain: SHOP_B,
      orderId: orderB.id,
      items: [{ lineItemId: orderB.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'OTHER',
      customerNote: 'Tenant B note intact',
    });

    const raw = JSON.stringify({
      shop_domain: SHOP_A,
      customer: { id: 'cust-1008', email: sharedEmail },
      orders_to_redact: ['1008'],
    });
    const redactResp = await bundle.app.inject({
      method: 'POST',
      url: '/webhooks/compliance',
      headers: {
        'content-type': 'application/json',
        'x-shopify-topic': 'customers/redact',
        'x-shopify-shop-domain': SHOP_A,
        'x-shopify-hmac-sha256': computeShopifyWebhookHmac(raw, TEST_HMAC_SECRET),
      },
      payload: raw,
    });
    expect(redactResp.statusCode).toBe(200);

    // Shop A fully scrubbed (including rma_events.note) and zero raw PII in gdpr_requests
    const rmaAAfter = bundle.ledger.getRmaById(rmaA.id, SHOP_A)!;
    expect(rmaAAfter.customerEmail).toBe('redacted@gdpr.invalid');
    expect(rmaAAfter.customerNote).toBeNull();
    expect(bundle.ledger.getRmaEvents(rmaA.id).every((e) => e.note === null)).toBe(true);
    for (const row of bundle.ledger.listGdprRequests(SHOP_A)) {
      expect(row.customerEmail).toBeNull();
      expect(row.customerId).toBeNull();
      expect(row.summaryJson).not.toContain(sharedEmail);
      expect(row.summaryJson).not.toContain('cust-1008');
    }

    // Shop B completely unaffected
    const rmaBAfter = bundle.ledger.getRmaById(rmaB.id, SHOP_B)!;
    expect(rmaBAfter.customerEmail).toBe(sharedEmail);
    expect(rmaBAfter.customerNote).toBe('Tenant B note intact');
  });

  it('Probe 09: scopes GDPR shop/redact strictly to target tenant without touching sibling tenants', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'starter', isDevStore: false });
    seedDeliveredOrder(bundle, SHOP_A, {
      shopifyOrderId: '1009',
      orderName: '#1009',
      email: 'a9@buyer.invalid',
      lineItemId: 'li-a9',
    });
    const orderB = seedDeliveredOrder(bundle, SHOP_B, {
      shopifyOrderId: '1009',
      orderName: '#1009',
      email: 'b9@buyer.invalid',
      lineItemId: 'li-b9',
    });
    bundle.ledger.createRmaAtomic({
      shopDomain: SHOP_B,
      orderId: orderB.id,
      items: [{ lineItemId: orderB.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'CHANGED_MIND',
    });

    const raw = JSON.stringify({ shop_domain: SHOP_A });
    const resp = await bundle.app.inject({
      method: 'POST',
      url: '/webhooks/compliance',
      headers: {
        'content-type': 'application/json',
        'x-shopify-topic': 'shop/redact',
        'x-shopify-shop-domain': SHOP_A,
        'x-shopify-hmac-sha256': computeShopifyWebhookHmac(raw, TEST_HMAC_SECRET),
      },
      payload: raw,
    });
    expect(resp.statusCode).toBe(200);
    expect(bundle.ledger.getShop(SHOP_A)).toBeNull();
    expect(bundle.ledger.listOrders(SHOP_A)).toHaveLength(0);

    // Shop B remains completely intact
    expect(bundle.ledger.getShop(SHOP_B)?.plan).toBe('starter');
    expect(bundle.ledger.listOrders(SHOP_B)).toHaveLength(1);
    expect(bundle.ledger.listRmas(SHOP_B)).toHaveLength(1);
  });

  it('Probe 10: blocks cross-tenant Shopify Billing charge_id hijacking on /api/billing/callback', async () => {
    const subId = 'gid://shopify/AppSubscription/888000777';
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { query: string };
      if (body.query.includes('appSubscriptionCreate')) {
        return new Response(
          JSON.stringify({
            data: {
              appSubscriptionCreate: {
                userErrors: [],
                confirmationUrl: `https://${SHOP_A}/admin/charges/888000777/confirm`,
                appSubscription: { id: subId, name: 'FairReturn Pro Flat', status: 'PENDING', test: false, trialDays: 14 },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: { node: { id: subId, name: 'FairReturn Pro Flat', status: 'ACTIVE', test: false } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const bundle = createMultiTenantServer(mockFetch);
    bundle.ledger.ensureShop(SHOP_A, { plan: 'free', isDevStore: false });
    bundle.ledger.setShopBillingState(SHOP_A, { accessToken: 'fairreturn_alpha_oauth_token' });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'free', isDevStore: false });
    bundle.ledger.setShopBillingState(SHOP_B, { accessToken: 'fairreturn_beta_oauth_token' });

    const subA = await bundle.app.inject({
      method: 'POST',
      url: '/api/billing/subscribe',
      payload: { shop: SHOP_A, plan: 'pro' },
    });
    expect(subA.statusCode).toBe(200);

    // Shop B attempts to hijack Shop A's valid pending charge_id -> MUST be 403
    const hijackB = await bundle.app.inject({
      method: 'GET',
      url: `/api/billing/callback?shop=${SHOP_B}&plan=pro&charge_id=${encodeURIComponent(subId)}`,
    });
    expect(hijackB.statusCode).toBe(403);
    expect(hijackB.json().code).toBe('UNVERIFIED_SUBSCRIPTION');
    expect(bundle.ledger.getShop(SHOP_B)?.plan).toBe('free');
    expect(bundle.ledger.getShop(SHOP_A)?.plan).toBe('free');
  });

  it('Probe 11: isolates fulfillments/update webhook delivery timestamps across tenants sharing identical Shopify order IDs', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });

    const oldDate = new Date(Date.now() - 45 * 86_400_000).toISOString();
    bundle.ledger.upsertShopifyOrder(SHOP_A, {
      id: '55555',
      name: '#55555',
      email: 'a11@buyer.invalid',
      currency: 'USD',
      created_at: oldDate,
      line_items: [{ id: 'li-55', title: 'Coat', price: '200.00', quantity: 1 }],
    });
    bundle.ledger.upsertShopifyOrder(SHOP_B, {
      id: '55555',
      name: '#55555',
      email: 'b11@buyer.invalid',
      currency: 'USD',
      created_at: oldDate,
      line_items: [{ id: 'li-55', title: 'Coat', price: '200.00', quantity: 1 }],
    });

    const deliveredNow = new Date().toISOString();
    const raw = JSON.stringify({
      id: 9011,
      order_id: 55555,
      status: 'success',
      shipment_status: 'delivered',
      delivered_at: deliveredNow,
      line_items: [{ id: 'li-55', quantity: 1 }],
    });
    const resp = await bundle.app.inject({
      method: 'POST',
      url: '/webhooks/shopify',
      headers: {
        'content-type': 'application/json',
        'x-shopify-topic': 'fulfillments/update',
        'x-shopify-shop-domain': SHOP_B,
        'x-shopify-hmac-sha256': computeShopifyWebhookHmac(raw, TEST_HMAC_SECRET),
      },
      payload: raw,
    });
    expect(resp.statusCode).toBe(200);
    expect(bundle.ledger.getOrderByShopifyId(SHOP_B, '55555')?.deliveredAt).toBe(deliveredNow);
    expect(bundle.ledger.getOrderByShopifyId(SHOP_A, '55555')?.deliveredAt).toBeNull();
  });

  it('Probe 12: rejects cross-tenant Shopify App Proxy signature replay when shop query parameter is swapped', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'pro', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });

    const validSigForA = computeShopifyAppProxySignature(
      { shop: SHOP_A, path_prefix: '/apps/returns', timestamp: '1766700000' },
      TEST_HMAC_SECRET,
    );

    // Valid for Shop A -> 200
    const okA = await bundle.app.inject({
      method: 'GET',
      url: `/apps/returns?shop=${SHOP_A}&path_prefix=%2Fapps%2Freturns&timestamp=1766700000&signature=${validSigForA}`,
    });
    expect(okA.statusCode).toBe(200);

    // Replayed against Shop B -> 401
    const replayB = await bundle.app.inject({
      method: 'GET',
      url: `/apps/returns?shop=${SHOP_B}&path_prefix=%2Fapps%2Freturns&timestamp=1766700000&signature=${validSigForA}`,
    });
    expect(replayB.statusCode).toBe(401);
  });

  it('Probe 13: isolates app/uninstalled token revocation strictly to the uninstalled tenant', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'starter', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'starter', isDevStore: false });
    bundle.ledger.setShopBillingState(SHOP_A, { accessToken: 'fairreturn_alpha_live_token' });
    bundle.ledger.setShopBillingState(SHOP_B, { accessToken: 'fairreturn_beta_live_token' });

    const raw = JSON.stringify({ shop_domain: SHOP_A });
    const resp = await bundle.app.inject({
      method: 'POST',
      url: '/webhooks/shopify',
      headers: {
        'content-type': 'application/json',
        'x-shopify-topic': 'app/uninstalled',
        'x-shopify-shop-domain': SHOP_A,
        'x-shopify-hmac-sha256': computeShopifyWebhookHmac(raw, TEST_HMAC_SECRET),
      },
      payload: raw,
    });
    expect(resp.statusCode).toBe(200);
    expect(bundle.ledger.getShop(SHOP_A)?.accessToken).toBeUndefined();
    expect(bundle.ledger.getShop(SHOP_A)?.uninstalledAt).toBeTruthy();
    expect(bundle.ledger.getShop(SHOP_B)?.accessToken).toBe('fairreturn_beta_live_token');
    expect(bundle.ledger.getShop(SHOP_B)?.uninstalledAt).toBeNull();
  });

  it('Probe 14: blocks cross-tenant shopDomain override, privileged field injection, and SSRF hosts', async () => {
    const bundle = createMultiTenantServer();
    bundle.ledger.ensureShop(SHOP_A, { plan: 'free', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'pro', isDevStore: false });

    const domainOverride = await bundle.app.inject({
      method: 'PUT',
      url: `/api/shop?shop=${SHOP_A}`,
      payload: { shopDomain: SHOP_B, brandName: 'Spoofed' },
    });
    expect(domainOverride.statusCode).toBe(403);
    expect(domainOverride.json().code).toBe('PRIVILEGED_FIELD_FORBIDDEN');
    expect(bundle.ledger.getShop(SHOP_B)?.brandName).not.toBe('Spoofed');

    for (const ssrfHost of [
      '169.254.169.254',
      '127.0.0.1',
      'metadata.google.internal',
      'tenant-alpha.myshopify.com.attacker.invalid',
    ]) {
      const r = await bundle.app.inject({
        method: 'POST',
        url: '/api/billing/subscribe',
        payload: { shop: ssrfHost, plan: 'pro' },
      });
      expect(r.statusCode).toBe(400);
    }
  });

  it('Probe 15: isolates concurrent double-return storms, exchange inventory, and monthly RMA quotas across tenants', async () => {
    const bundle = createMultiTenantServer();
    // Shop A on Free tier (15 RMAs max), Shop B on Free tier (15 RMAs max)
    bundle.ledger.ensureShop(SHOP_A, { plan: 'free', isDevStore: false });
    bundle.ledger.ensureShop(SHOP_B, { plan: 'free', isDevStore: false });

    const orderA = seedDeliveredOrder(bundle, SHOP_A, {
      shopifyOrderId: '1015',
      orderName: '#1015',
      email: 'storm-a@buyer.invalid',
      lineItemId: 'li-a15',
      quantity: 16,
      variantStock: 1,
    });
    const orderB = seedDeliveredOrder(bundle, SHOP_B, {
      shopifyOrderId: '1015',
      orderName: '#1015',
      email: 'calm-b@buyer.invalid',
      lineItemId: 'li-b15',
      quantity: 2,
      variantStock: 1,
    });

    // Exhaust Shop A's 15-RMA monthly quota via rapid concurrent/sequential requests
    for (let i = 0; i < 15; i++) {
      const res = await bundle.app.inject({
        method: 'POST',
        url: '/api/portal/returns',
        payload: {
          shop: SHOP_A,
          orderNumber: '#1015',
          email: 'storm-a@buyer.invalid',
          items: [{ lineItemId: orderA.lineItems[0]!.id, quantity: 1 }],
          resolutionType: 'STORE_CREDIT',
          reason: 'SIZE_TOO_SMALL',
        },
      });
      expect(res.statusCode).toBe(201);
    }
    const overQuotaA = await bundle.app.inject({
      method: 'POST',
      url: '/api/portal/returns',
      payload: {
        shop: SHOP_A,
        orderNumber: '#1015',
        email: 'storm-a@buyer.invalid',
        items: [{ lineItemId: orderA.lineItems[0]!.id, quantity: 1 }],
        resolutionType: 'STORE_CREDIT',
        reason: 'SIZE_TOO_SMALL',
      },
    });
    expect(overQuotaA.statusCode).toBe(402);

    // Shop B's quota and last exchange variant stock remain 100% unaffected -> concurrent storm on Shop B succeeds strictly once
    const stormB = await Promise.all(
      Array.from({ length: 10 }, () =>
        bundle.app.inject({
          method: 'POST',
          url: '/api/portal/returns',
          payload: {
            shop: SHOP_B,
            orderNumber: '#1015',
            email: 'calm-b@buyer.invalid',
            items: [
              {
                lineItemId: orderB.lineItems[0]!.id,
                quantity: 1,
                exchangeVariantId: 'var-l-li-b15',
              },
            ],
            resolutionType: 'INSTANT_EXCHANGE',
            reason: 'SIZE_TOO_SMALL',
          },
        }),
      ),
    );
    expect(stormB.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(stormB.filter((r) => r.statusCode === 422)).toHaveLength(9);
  });
});
