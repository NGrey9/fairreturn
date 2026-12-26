import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createServer, type ServerBundle } from '../src/server/app.js';
import { createShopifySubscription } from '../src/shopify/billing.js';
import {
  computeShopifyAppProxySignature,
  computeShopifyWebhookHmac,
} from '../src/shopify/hmac.js';

const bundles: ServerBundle[] = [];

function createTestServer(
  overrides: Record<string, string> = {},
  billingFetchFn?: typeof fetch,
): ServerBundle {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    SHOPIFY_API_SECRET: 'test_super_secret_hmac_key',
    DEFAULT_SHOP_DOMAIN: 'demo-fashion.myshopify.com',
    APP_URL: 'https://fairreturn.test',
    ...overrides,
  });
  const bundle = createServer({ config, billingFetchFn });
  bundles.push(bundle);
  return bundle;
}

afterEach(async () => {
  while (bundles.length > 0) {
    const b = bundles.pop()!;
    await b.app.close();
    b.ledger.close();
  }
});

describe('FairReturn Shopify Server E2E, Security & Live Smoke Tests', () => {
  it('verifies Shopify HMAC-SHA256 on rawBody (401 on invalid, 200 on valid), updates deliveredAt, and returns 200 even on QUOTA_EXCEEDED', async () => {
    const { app, ledger } = createTestServer();
    const secret = 'test_super_secret_hmac_key';
    const shopDomain = 'quota-shop.myshopify.com';
    // Free tier non-dev store: strictly 15 RMAs/month
    ledger.ensureShop(shopDomain, { plan: 'free', isDevStore: false });

    const now = new Date();
    const orderPayload = {
      id: 777001,
      name: '#7771',
      email: 'sophia@buyer.invalid',
      currency: 'USD',
      created_at: new Date(now.getTime() - 40 * 86_400_000).toISOString(), // 40 days ago (expired if using created_at!)
      shipping_lines: [{ price: '10.00' }],
      line_items: [
        {
          id: 888001,
          title: 'Silk Midi Dress',
          variant_title: 'Emerald / S',
          price: '160.00',
          quantity: 20,
        },
      ],
    };
    const rawOrderBody = JSON.stringify(orderPayload);

    // 1. Missing/Invalid HMAC -> 401
    const badHmacResp = await app.inject({
      method: 'POST',
      url: '/webhooks/shopify',
      headers: {
        'content-type': 'application/json',
        'x-shopify-topic': 'orders/create',
        'x-shopify-shop-domain': shopDomain,
        'x-shopify-hmac-sha256': 'tampered-hmac-signature',
      },
      payload: rawOrderBody,
    });
    expect(badHmacResp.statusCode).toBe(401);

    // 2. Valid HMAC orders/create -> 200
    const goodOrderResp = await app.inject({
      method: 'POST',
      url: '/webhooks/shopify',
      headers: {
        'content-type': 'application/json',
        'x-shopify-topic': 'orders/create',
        'x-shopify-shop-domain': shopDomain,
        'x-shopify-hmac-sha256': computeShopifyWebhookHmac(rawOrderBody, secret),
      },
      payload: rawOrderBody,
    });
    expect(goodOrderResp.statusCode).toBe(200);
    expect(goodOrderResp.json().action).toBe('ORDER_SYNCED');

    // 3. Valid HMAC fulfillments/update with shipment_status=delivered -> sets deliveredAt (5 days ago)
    const deliveredIso = new Date(now.getTime() - 5 * 86_400_000).toISOString();
    const fulPayload = {
      id: 999001,
      order_id: 777001,
      status: 'success',
      shipment_status: 'delivered',
      created_at: new Date(now.getTime() - 8 * 86_400_000).toISOString(),
      updated_at: deliveredIso,
      delivered_at: deliveredIso,
      line_items: [{ id: 888001, quantity: 20 }],
    };
    const rawFulBody = JSON.stringify(fulPayload);
    const fulResp = await app.inject({
      method: 'POST',
      url: '/webhooks/shopify',
      headers: {
        'content-type': 'application/json',
        'x-shopify-topic': 'fulfillments/update',
        'x-shopify-shop-domain': shopDomain,
        'x-shopify-hmac-sha256': computeShopifyWebhookHmac(rawFulBody, secret),
      },
      payload: rawFulBody,
    });
    expect(fulResp.statusCode).toBe(200);
    expect(fulResp.json().action).toBe('FULFILLMENT_DELIVERY_UPDATED');
    expect(fulResp.json().details.deliveredAt).toBe(deliveredIso);

    // Because deliveredAt is 5 days ago, order IS eligible even though created_at was 40 days ago!
    const lookupResp = await app.inject({
      method: 'POST',
      url: '/api/portal/lookup',
      payload: { shop: shopDomain, orderNumber: '#7771', email: 'sophia@buyer.invalid' },
    });
    expect(lookupResp.statusCode).toBe(200);
    expect(lookupResp.json().order.items[0].eligibility.eligible).toBe(true);
    expect(lookupResp.json().order.items[0].eligibility.anchorUsed).toBe('DELIVERED_AT');

    // 4. Fill up all 15 RMAs allowed on Free tier
    for (let i = 0; i < 15; i++) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/portal/returns',
        payload: {
          shop: shopDomain,
          orderNumber: '#7771',
          email: 'sophia@buyer.invalid',
          items: [{ lineItemId: '888001', quantity: 1 }],
          resolutionType: 'STORE_CREDIT',
          reason: 'SIZE_TOO_SMALL',
        },
      });
      expect(r.statusCode).toBe(201);
    }

    // 16th via Portal API returns 402 QUOTA_EXCEEDED
    const portalQuotaResp = await app.inject({
      method: 'POST',
      url: '/api/portal/returns',
      payload: {
        shop: shopDomain,
        orderNumber: '#7771',
        email: 'sophia@buyer.invalid',
        items: [{ lineItemId: '888001', quantity: 1 }],
        resolutionType: 'STORE_CREDIT',
        reason: 'SIZE_TOO_SMALL',
      },
    });
    expect(portalQuotaResp.statusCode).toBe(402);
    expect(portalQuotaResp.json().code).toBe('QUOTA_EXCEEDED');

    // 16th via Shopify HMAC Webhook (returns/request) MUST ALWAYS return HTTP 200 (NEVER 402!)
    const returnWebhookPayload = JSON.stringify({
      id: 555016,
      order_id: 777001,
      resolution_type: 'STORE_CREDIT',
      reason: 'SIZE_TOO_SMALL',
      return_line_items: [{ line_item_id: 888001, quantity: 1 }],
    });
    const webhookQuotaResp = await app.inject({
      method: 'POST',
      url: '/webhooks/shopify',
      headers: {
        'content-type': 'application/json',
        'x-shopify-topic': 'returns/request',
        'x-shopify-shop-domain': shopDomain,
        'x-shopify-hmac-sha256': computeShopifyWebhookHmac(returnWebhookPayload, secret),
      },
      payload: returnWebhookPayload,
    });
    expect(webhookQuotaResp.statusCode).toBe(200);
    expect(webhookQuotaResp.json().ok).toBe(false);
    expect(webhookQuotaResp.json().action).toBe('QUOTA_EXCEEDED');
  });

  it('handles app/uninstalled and all 3 mandatory GDPR compliance webhooks with real redaction', async () => {
    const { app, ledger } = createTestServer();
    const secret = 'test_super_secret_hmac_key';
    const shopDomain = 'gdpr-store.myshopify.com';
    ledger.ensureShop(shopDomain, { plan: 'starter', isDevStore: false });
    ledger.setShopBillingState(shopDomain, { accessToken: 'fairreturn_test_oauth_token_123' });

    const now = new Date();
    const order = ledger.upsertShopifyOrder(shopDomain, {
      id: '9001',
      name: '#9001',
      email: 'gdpr.user@buyer.invalid',
      currency: 'USD',
      created_at: new Date(now.getTime() - 4 * 86_400_000).toISOString(),
      customer: { id: 'cust-gdpr-1', email: 'gdpr.user@buyer.invalid', first_name: 'Maria', last_name: 'Silva' },
      line_items: [{ id: 'li-g1', title: 'Wool Scarf', price: '65.00', quantity: 1, fulfillment_status: 'fulfilled' }],
      fulfillments: [
        {
          id: 'fg-1',
          status: 'success',
          shipment_status: 'delivered',
          delivered_at: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
          line_items: [{ id: 'li-g1', quantity: 1 }],
        },
      ],
    });
    ledger.createRmaAtomic({
      shopDomain,
      orderId: order.id,
      items: [{ lineItemId: order.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'CHANGED_MIND',
      customerNote: 'Please send to my personal phone 555-0199',
    });

    const postSigned = async (url: string, topic: string, bodyObj: unknown) => {
      const raw = JSON.stringify(bodyObj);
      return app.inject({
        method: 'POST',
        url,
        headers: {
          'content-type': 'application/json',
          'x-shopify-topic': topic,
          'x-shopify-shop-domain': shopDomain,
          'x-shopify-hmac-sha256': computeShopifyWebhookHmac(raw, secret),
        },
        payload: raw,
      });
    };

    // 1. customers/data_request
    const dataReq = await postSigned('/webhooks/compliance', 'customers/data_request', {
      shop_domain: shopDomain,
      customer: { id: 'cust-gdpr-1', email: 'gdpr.user@buyer.invalid' },
      orders_requested: ['9001'],
    });
    expect(dataReq.statusCode).toBe(200);
    expect(dataReq.json().action).toBe('GDPR_DATA_REQUEST_FULFILLED');
    expect(dataReq.json().details.matchedOrdersCount).toBe(1);
    expect(dataReq.json().details.matchedRmasCount).toBe(1);

    // 2. customers/redact -> scrubs email, name & customer_note while retaining aggregate RMA count
    const custRedact = await postSigned('/webhooks/compliance', 'customers/redact', {
      shop_domain: shopDomain,
      customer: { id: 'cust-gdpr-1', email: 'gdpr.user@buyer.invalid' },
      orders_to_redact: ['9001'],
    });
    expect(custRedact.statusCode).toBe(200);
    expect(custRedact.json().action).toBe('GDPR_CUSTOMER_REDACTED');
    expect(custRedact.json().details.redactedOrders).toBe(1);
    expect(custRedact.json().details.redactedRmas).toBe(1);

    const rmaAfter = ledger.listRmas(shopDomain)[0]!;
    expect(rmaAfter.customerEmail).toBe('redacted@gdpr.invalid');
    expect(rmaAfter.customerName).toBe('REDACTED');
    expect(rmaAfter.customerNote).toBeNull();

    // Verify gdpr_requests table itself retains ZERO plaintext customer email or customer_id
    const gdprRows = ledger.listGdprRequests(shopDomain);
    expect(gdprRows.length).toBeGreaterThanOrEqual(2);
    for (const row of gdprRows) {
      expect(row.customerEmail).toBeNull();
      expect(row.customerId).toBeNull();
      expect(row.summaryJson).not.toContain('gdpr.user@buyer.invalid');
      expect(row.summaryJson).not.toContain('cust-gdpr-1');
    }

    // 3. app/uninstalled -> wipes accessToken
    const uninstalled = await postSigned('/webhooks/shopify', 'app/uninstalled', {
      shop_domain: shopDomain,
    });
    expect(uninstalled.statusCode).toBe(200);
    expect(uninstalled.json().action).toBe('SHOP_UNINSTALLED');
    expect(ledger.getShop(shopDomain)?.accessToken).toBeUndefined();
    expect(ledger.getShop(shopDomain)?.uninstalledAt).toBeTruthy();

    // 4. shop/redact -> purges all shop data completely
    const shopRedact = await postSigned('/webhooks/compliance', 'shop/redact', {
      shop_domain: shopDomain,
    });
    expect(shopRedact.statusCode).toBe(200);
    expect(shopRedact.json().action).toBe('GDPR_SHOP_REDACTED');
    expect(shopRedact.json().details.shopDeleted).toBe(true);
    expect(ledger.getShop(shopDomain)).toBeNull();
    expect(ledger.listOrders(shopDomain)).toHaveLength(0);
    expect(ledger.listRmas(shopDomain)).toHaveLength(0);
  });

  it('defeats 20 concurrent HTTP double-return requests atomically (strictly 1 succeeds, 19 rejected)', async () => {
    const { app, ledger } = createTestServer();
    const shopDomain = 'concurrent.myshopify.com';
    ledger.ensureShop(shopDomain, { plan: 'pro', isDevStore: true });

    const now = new Date();
    const order = ledger.upsertShopifyOrder(shopDomain, {
      id: 'ord-conc-1',
      name: '#5050',
      email: 'fast@buyer.invalid',
      currency: 'USD',
      created_at: new Date(now.getTime() - 4 * 86_400_000).toISOString(),
      line_items: [
        {
          id: 'li-only-one',
          title: 'Cashmere Coat',
          price: '320.00',
          quantity: 1,
          fulfillment_status: 'fulfilled',
        },
      ],
      fulfillments: [
        {
          id: 'f-c1',
          status: 'success',
          shipment_status: 'delivered',
          delivered_at: new Date(now.getTime() - 1 * 86_400_000).toISOString(),
          line_items: [{ id: 'li-only-one', quantity: 1 }],
        },
      ],
    });

    const lineItemId = order.lineItems[0]!.id;
    const requests = Array.from({ length: 20 }, () =>
      app.inject({
        method: 'POST',
        url: '/api/portal/returns',
        payload: {
          shop: shopDomain,
          orderNumber: '#5050',
          email: 'fast@buyer.invalid',
          items: [{ lineItemId, quantity: 1 }],
          resolutionType: 'STORE_CREDIT',
          reason: 'SIZE_TOO_LARGE',
        },
      }),
    );

    const responses = await Promise.all(requests);
    const createdCount = responses.filter((r) => r.statusCode === 201).length;
    const rejectedCount = responses.filter((r) => r.statusCode === 422).length;

    expect(createdCount).toBe(1);
    expect(rejectedCount).toBe(19);
    expect(ledger.listRmas(shopDomain)).toHaveLength(1);
  });

  it('blocks PUT /api/shop bypass, blocks LOCAL_SIMULATION on non-dev stores, verifies Shopify Billing ACTIVE status, and gates Pro CSV export', async () => {
    let remoteSubscriptionStatus = 'PENDING';
    const createdSubId = 'gid://shopify/AppSubscription/999000123';

    const mockShopifyBillingFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      expect(url).toBe('https://billing-test.myshopify.com/admin/api/2026-01/graphql.json');
      const reqBody = JSON.parse(String(init?.body ?? '{}')) as {
        query: string;
        variables?: Record<string, unknown>;
      };

      if (reqBody.query.includes('appSubscriptionCreate')) {
        return new Response(
          JSON.stringify({
            data: {
              appSubscriptionCreate: {
                userErrors: [],
                confirmationUrl: 'https://billing-test.myshopify.com/admin/charges/999000123/confirm',
                appSubscription: {
                  id: createdSubId,
                  name: 'FairReturn Pro Flat',
                  status: 'PENDING',
                  test: false,
                  trialDays: 14,
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (reqBody.query.includes('AppSubscriptionStatus')) {
        return new Response(
          JSON.stringify({
            data: {
              node: {
                id: createdSubId,
                name: 'FairReturn Pro Flat',
                status: remoteSubscriptionStatus,
                test: false,
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404 });
    };

    const { app, ledger } = createTestServer({}, mockShopifyBillingFetch);
    const shopDomain = 'billing-test.myshopify.com';
    ledger.ensureShop(shopDomain, { plan: 'free', isDevStore: false });

    // 1. Attempt self-upgrade bypass on PUT /api/shop -> MUST be 403
    for (const maliciousPatch of [
      { plan: 'pro', brandName: 'Hacked' },
      { isDevStore: true },
      { accessToken: 'fairreturn_injected_token' },
      { billingStatus: 'ACTIVE' },
    ]) {
      const bypass = await app.inject({
        method: 'PUT',
        url: `/api/shop?shop=${shopDomain}`,
        payload: maliciousPatch,
      });
      expect(bypass.statusCode).toBe(403);
      expect(bypass.json().code).toBe('PRIVILEGED_FIELD_FORBIDDEN');
    }
    expect(ledger.getShop(shopDomain)?.plan).toBe('free');
    expect(ledger.getShop(shopDomain)?.isDevStore).toBe(false);
    expect(ledger.getShop(shopDomain)?.accessToken).toBeUndefined();

    // 2. Non-dev store WITHOUT accessToken cannot self-upgrade via LOCAL_SIMULATION -> 403
    const noTokenSub = await app.inject({
      method: 'POST',
      url: '/api/billing/subscribe',
      payload: { shop: shopDomain, plan: 'pro' },
    });
    expect(noTokenSub.statusCode).toBe(403);
    expect(noTokenSub.json().code).toBe('BILLING_TOKEN_REQUIRED');

    // Free plan cannot export CSV (403)
    const csvFree = await app.inject({
      method: 'GET',
      url: `/api/export/returns.csv?shop=${shopDomain}`,
    });
    expect(csvFree.statusCode).toBe(403);

    // 3. Production store WITH Shopify accessToken creates PENDING subscription via GraphQL
    ledger.setShopBillingState(shopDomain, { accessToken: 'fairreturn_test_prod_token' });
    const subResp = await app.inject({
      method: 'POST',
      url: '/api/billing/subscribe',
      payload: { shop: shopDomain, plan: 'pro' },
    });
    expect(subResp.statusCode).toBe(200);
    const subBody = subResp.json();
    expect(subBody.mode).toBe('SHOPIFY_GRAPHQL');
    expect(subBody.subscriptionId).toBe(createdSubId);
    expect(
      subBody.graphqlPayload.variables.lineItems[0].plan.appRecurringPricingDetails.price
        .amount,
    ).toBe(49);

    // 4. Forged charge_id -> 403
    const forgedCb = await app.inject({
      method: 'GET',
      url: `/api/billing/callback?shop=${shopDomain}&plan=pro&charge_id=forged-id`,
    });
    expect(forgedCb.statusCode).toBe(403);

    // 5. Premature callback while Shopify reports PENDING -> MUST be 403 (prevents free Pro self-upgrade!)
    remoteSubscriptionStatus = 'PENDING';
    const pendingCb = await app.inject({
      method: 'GET',
      url: `/api/billing/callback?shop=${shopDomain}&plan=pro&charge_id=${encodeURIComponent(createdSubId)}`,
    });
    expect(pendingCb.statusCode).toBe(403);
    expect(pendingCb.json().code).toBe('UNVERIFIED_SUBSCRIPTION');
    expect(pendingCb.json().status).toBe('PENDING');
    expect(ledger.getShop(shopDomain)?.plan).toBe('free');

    // 6. Declined charge on Shopify -> MUST be 403
    remoteSubscriptionStatus = 'DECLINED';
    const declinedCb = await app.inject({
      method: 'GET',
      url: `/api/billing/callback?shop=${shopDomain}&plan=pro&charge_id=${encodeURIComponent(createdSubId)}`,
    });
    expect(declinedCb.statusCode).toBe(403);
    expect(declinedCb.json().status).toBe('DECLINED');
    expect(ledger.getShop(shopDomain)?.plan).toBe('free');

    // 7. Once merchant approves on Shopify (status === ACTIVE) -> callback activates Pro!
    remoteSubscriptionStatus = 'ACTIVE';
    const activeCb = await app.inject({
      method: 'GET',
      url: `/api/billing/callback?shop=${shopDomain}&plan=pro&charge_id=${encodeURIComponent(createdSubId)}`,
    });
    expect(activeCb.statusCode).toBe(200);
    expect(activeCb.json().activePlan).toBe('pro');

    // Replay of already-activated callback -> 403
    const replayCb = await app.inject({
      method: 'GET',
      url: `/api/billing/callback?shop=${shopDomain}&plan=pro&charge_id=${encodeURIComponent(createdSubId)}`,
    });
    expect(replayCb.statusCode).toBe(403);

    // Now Pro CSV export succeeds with sanitized Content-Disposition header
    const csvPro = await app.inject({
      method: 'GET',
      url: `/api/export/returns.csv?shop=${shopDomain}`,
    });
    expect(csvPro.statusCode).toBe(200);
    expect(csvPro.headers['content-type']).toContain('text/csv');
    expect(csvPro.headers['content-disposition']).toMatch(
      /^attachment; filename="[A-Za-z0-9._-]+\.csv"$/,
    );

    // 8. Dev sandbox store (isDevStore: true) without accessToken still supports LOCAL_SIMULATION
    const devShop = 'sandbox-dev.myshopify.com';
    ledger.ensureShop(devShop, { plan: 'free', isDevStore: true });
    const devSub = await app.inject({
      method: 'POST',
      url: '/api/billing/subscribe',
      payload: { shop: devShop, plan: 'starter' },
    });
    expect(devSub.statusCode).toBe(200);
    expect(devSub.json().mode).toBe('LOCAL_SIMULATION');
    const devCb = await app.inject({
      method: 'GET',
      url: `/api/billing/callback?shop=${devShop}&plan=starter&charge_id=${encodeURIComponent(devSub.json().subscriptionId)}`,
    });
    expect(devCb.statusCode).toBe(200);
    expect(devCb.json().activePlan).toBe('starter');
  });

  it('prevents Stored/Reflected XSS, CSS injection, and has ZERO inline onclick handlers on / and /portal', async () => {
    const { app, ledger } = createTestServer();
    const shopDomain = 'xss-store.myshopify.com';
    ledger.ensureShop(shopDomain, { plan: 'pro', isDevStore: true });

    // Inject XSS & CSS injection payloads into merchant settings
    const saveResp = await app.inject({
      method: 'PUT',
      url: `/api/shop?shop=${shopDomain}`,
      payload: {
        brandName: '<img src=x onerror=alert(1)></script><script>alert(2)</script>',
        supportEmail: '"><svg onload=alert(3)>@buyer.invalid',
        portalAccentColor: 'red;background:url(javascript:alert(1))',
      },
    });
    expect(saveResp.statusCode).toBe(200);
    expect(saveResp.json().shop.portalAccentColor).toBe('#008060'); // fell back to safe hex

    // Inspect both Merchant Admin (/) and Buyer Portal (/portal) HTML
    for (const route of [`/?shop=${shopDomain}`, `/portal?shop=${shopDomain}`]) {
      const resp = await app.inject({ method: 'GET', url: route });
      expect(resp.statusCode).toBe(200);
      const html = resp.body;

      // Raw unescaped payloads must NEVER appear
      expect(html).not.toContain('<img src=x onerror=alert(1)>');
      expect(html).not.toContain('<script>alert(2)</script>');
      expect(html).not.toContain('<svg onload=alert(3)>');
      expect(html).not.toContain('javascript:alert(1)');

      // Escaped HTML entity appears safely
      expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');

      // ZERO inline event handlers (`onclick=`, `onchange=`, `onsubmit=`, `onerror=`, `onload=`) on any real HTML tag
      const htmlWithoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, '');
      expect(htmlWithoutScripts).not.toMatch(/<[a-z][^>]*\bon[a-z]+\s*=/i);
      expect(htmlWithoutScripts).not.toMatch(/\bonclick\s*=/i);
      expect(htmlWithoutScripts).not.toMatch(/\bonchange\s*=/i);
      expect(htmlWithoutScripts).not.toMatch(/\bonsubmit\s*=/i);
    }

    // Invalid / SSRF shop domains rejected with 400 (blocks reflected XSS, DB pollution & SSRF)
    for (const badDomain of [
      '<script>alert(1)</script>',
      '169.254.169.254',
      'evil.com',
      'foo.myshopify.com.evil.com',
      'localhost',
      'sub.domain.myshopify.com',
    ]) {
      const encoded = encodeURIComponent(badDomain);
      const rPortal = await app.inject({ method: 'GET', url: `/portal?shop=${encoded}` });
      expect(rPortal.statusCode).toBe(400);
      const rShop = await app.inject({ method: 'GET', url: `/api/shop?shop=${encoded}` });
      expect(rShop.statusCode).toBe(400);
    }

    // Direct createShopifySubscription SSRF guard never invokes fetch for non-myshopify.com domain
    let fetchCalled = false;
    await expect(
      createShopifySubscription({
        shop: {
          ...ledger.ensureShop(shopDomain),
          shopDomain: '169.254.169.254',
          accessToken: 'fairreturn_test_ssrf_token',
        },
        planTier: 'pro',
        appUrl: 'https://fairreturn.test',
        apiVersion: '2026-01',
        fetchFn: async () => {
          fetchCalled = true;
          return new Response('{}');
        },
      }),
    ).rejects.toThrow(/myshopify\.com/i);
    expect(fetchCalled).toBe(false);

    // Shopify App Proxy /apps/returns ALWAYS requires valid signature (missing -> 401, invalid -> 401, valid -> 200)
    const missingProxySig = await app.inject({
      method: 'GET',
      url: `/apps/returns?shop=${shopDomain}`,
    });
    expect(missingProxySig.statusCode).toBe(401);

    const badProxy = await app.inject({
      method: 'GET',
      url: `/apps/returns?shop=${shopDomain}&timestamp=1700000000&signature=bad`,
    });
    expect(badProxy.statusCode).toBe(401);

    const proxyParams = {
      shop: shopDomain,
      path_prefix: '/apps/returns',
      timestamp: '1700000000',
    };
    const validSig = computeShopifyAppProxySignature(
      proxyParams,
      'test_super_secret_hmac_key',
    );
    const goodProxy = await app.inject({
      method: 'GET',
      url: `/apps/returns?shop=${shopDomain}&path_prefix=%2Fapps%2Freturns&timestamp=1700000000&signature=${validSig}`,
    });
    expect(goodProxy.statusCode).toBe(200);
    expect(goodProxy.body).toContain('Self-Service Returns');
  });

  it('passes anti-order-enumeration check over HTTP on /api/portal/lookup', async () => {
    const { app, ledger } = createTestServer();
    const shopDomain = 'demo-fashion.myshopify.com';
    ledger.upsertShopifyOrder(shopDomain, {
      id: 'ord-e1',
      name: '#1111',
      email: 'owner@buyer.invalid',
      currency: 'USD',
      created_at: new Date().toISOString(),
      line_items: [{ id: 'li-e1', title: 'Hat', price: '30.00', quantity: 1 }],
    });

    const wrongEmailResp = await app.inject({
      method: 'POST',
      url: '/api/portal/lookup',
      payload: { shop: shopDomain, orderNumber: '#1111', email: 'wrong@buyer.invalid' },
    });
    const missingOrderResp = await app.inject({
      method: 'POST',
      url: '/api/portal/lookup',
      payload: { shop: shopDomain, orderNumber: '#9999', email: 'wrong@buyer.invalid' },
    });

    expect(wrongEmailResp.statusCode).toBe(404);
    expect(missingOrderResp.statusCode).toBe(404);
    expect(wrongEmailResp.body).toBe(missingOrderResp.body);
  });

  it('completes a real live TCP HTTP smoke test (listen + real fetch across Admin, Portal, RMA & CSV)', async () => {
    const { app } = createTestServer();
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    // 1. Health & UI pages
    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);
    expect((await health.json()).service).toBe('fairreturn-shopify');

    const adminHtml = await fetch(`${baseUrl}/`);
    expect(adminHtml.status).toBe(200);
    expect(await adminHtml.text()).toContain('FairReturn');

    const portalHtml = await fetch(`${baseUrl}/portal`);
    expect(portalHtml.status).toBe(200);
    expect(await portalHtml.text()).toContain('Bonus Store Credit');

    // 2. Seed delivered demo order
    const seedResp = await fetch(`${baseUrl}/api/demo/seed-order`, {
      method: 'POST',
    });
    expect(seedResp.status).toBe(200);
    const seeded = (await seedResp.json()).order;
    const hoodieLine = seeded.lineItems.find((li: { title: string }) =>
      li.title.includes('Hoodie'),
    );
    const beanieLine = seeded.lineItems.find((li: { title: string }) =>
      li.title.includes('Beanie'),
    );

    // 3. Buyer looks up order on portal (Hoodie eligible, Final-Sale Beanie ineligible)
    const lookup = await fetch(`${baseUrl}/api/portal/lookup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderNumber: seeded.orderName,
        email: seeded.customerEmail,
      }),
    });
    expect(lookup.status).toBe(200);
    const lookupJson = await lookup.json();
    const lookedHoodie = lookupJson.order.items.find(
      (i: { lineItemId: string }) => i.lineItemId === hoodieLine.id,
    );
    const lookedBeanie = lookupJson.order.items.find(
      (i: { lineItemId: string }) => i.lineItemId === beanieLine.id,
    );
    expect(lookedHoodie.eligibility.eligible).toBe(true);
    expect(lookedBeanie.eligibility.eligible).toBe(false);

    // 4. Buyer gets live 3-way resolution quote & submits Bonus Store Credit RMA
    const quoteResp = await fetch(`${baseUrl}/api/portal/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderNumber: seeded.orderName,
        email: seeded.customerEmail,
        items: [{ lineItemId: hoodieLine.id, quantity: 1 }],
        reason: 'SIZE_TOO_SMALL',
      }),
    });
    expect(quoteResp.status).toBe(200);
    const quoteJson = await quoteResp.json();
    // $120 Hoodie + 10% bonus = $132 store credit (excludes $12 shipping!)
    expect(quoteJson.comparison.bonusStoreCredit.totalStoreCreditCents).toBe(13200);

    const createResp = await fetch(`${baseUrl}/api/portal/returns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderNumber: seeded.orderName,
        email: seeded.customerEmail,
        items: [{ lineItemId: hoodieLine.id, quantity: 1 }],
        resolutionType: 'STORE_CREDIT',
        reason: 'SIZE_TOO_SMALL',
        customerNote: '=1+1 formula note',
      }),
    });
    expect(createResp.status).toBe(201);
    const createdRma = (await createResp.json()).rma;
    expect(createdRma.rmaNumber).toMatch(/^RMA-\d{4}-00001$/);
    expect(createdRma.storeCreditTotalCents).toBe(13200);

    // 5. Merchant approves & resolves RMA
    for (const toStatus of ['APPROVED', 'RECEIVED', 'RESOLVED']) {
      const tr = await fetch(`${baseUrl}/api/rmas/${createdRma.id}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toStatus }),
      });
      expect(tr.status).toBe(200);
    }

    // 6. Check Retained Revenue Analytics & Sanitized CSV Export
    const analytics = await (await fetch(`${baseUrl}/api/analytics`)).json();
    expect(analytics.analytics.retainedRevenueCents).toBe(12000);
    expect(analytics.analytics.retentionRatePercent).toBe(100);

    const csvResp = await fetch(`${baseUrl}/api/export/returns.csv`);
    expect(csvResp.status).toBe(200);
    const csvText = await csvResp.text();
    expect(csvText).toContain('"\'=1+1 formula note"');
  });
});
