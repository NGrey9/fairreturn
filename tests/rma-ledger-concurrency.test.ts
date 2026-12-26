import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GENERIC_PORTAL_LOOKUP_ERROR,
  InvalidTransitionError,
  ReturnEligibilityError,
  RmaLedger,
} from '../src/core/rma-ledger.js';

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fairreturn-test-'));
  tempDirs.push(dir);
  return path.join(dir, 'fairreturn.sqlite');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore transient Windows file handle cleanup
    }
  }
});

describe('RMA Ledger State Machine & SQLite WAL Concurrency', () => {
  it('enforces strict RMA state transitions and releases quantity/inventory on REJECTED or CANCELLED', () => {
    const dbPath = createTempDbPath();
    const ledger = new RmaLedger(dbPath, 'secret-key');
    const shopDomain = 'atelier.myshopify.com';
    ledger.ensureShop(shopDomain, { plan: 'pro', isDevStore: true });

    const now = new Date();
    const delivered = new Date(now.getTime() - 3 * 86_400_000).toISOString();

    const order = ledger.upsertShopifyOrder(shopDomain, {
      id: 'ord-sm-1',
      name: '#2001',
      email: 'claire@buyer.invalid',
      currency: 'USD',
      created_at: new Date(now.getTime() - 7 * 86_400_000).toISOString(),
      line_items: [
        {
          id: 'li-coat',
          title: 'Trench Coat',
          variant_title: 'Camel / M',
          price: '200.00',
          quantity: 1,
          fulfillment_status: 'fulfilled',
          exchange_variants: [
            {
              variantId: 'var-coat-l',
              title: 'Camel / L',
              sku: 'TC-CML-L',
              unitPriceCents: 20000,
              inventoryQuantity: 1,
            },
          ],
        },
      ],
      fulfillments: [
        {
          id: 'f-1',
          status: 'success',
          shipment_status: 'delivered',
          delivered_at: delivered,
          line_items: [{ id: 'li-coat', quantity: 1 }],
        },
      ],
    });

    const lineId = order.lineItems[0]!.id;

    // Create Instant Exchange RMA (consumes the 1 unit & reserves last Size L)
    const rma1 = ledger.createRmaAtomic({
      shopDomain,
      orderId: order.id,
      items: [{ lineItemId: lineId, quantity: 1, exchangeVariantId: 'var-coat-l' }],
      resolutionType: 'INSTANT_EXCHANGE',
      reason: 'SIZE_TOO_SMALL',
    });
    expect(rma1.status).toBe('REQUESTED');

    // Second RMA for same item blocked immediately
    expect(() =>
      ledger.createRmaAtomic({
        shopDomain,
        orderId: order.id,
        items: [{ lineItemId: lineId, quantity: 1 }],
        resolutionType: 'STORE_CREDIT',
        reason: 'CHANGED_MIND',
      }),
    ).toThrow(ReturnEligibilityError);

    // Invalid jump REQUESTED -> RESOLVED must throw InvalidTransitionError
    expect(() =>
      ledger.transitionRmaStatus({
        rmaId: rma1.id,
        shopDomain,
        toStatus: 'RESOLVED',
      }),
    ).toThrow(InvalidTransitionError);

    // Cancel RMA -> releases returned quantity AND restores Size L inventory!
    const cancelled = ledger.transitionRmaStatus({
      rmaId: rma1.id,
      shopDomain,
      toStatus: 'CANCELLED',
      note: 'Buyer changed mind',
    });
    expect(cancelled.status).toBe('CANCELLED');

    // Terminal state CANCELLED cannot transition further
    expect(() =>
      ledger.transitionRmaStatus({
        rmaId: rma1.id,
        shopDomain,
        toStatus: 'APPROVED',
      }),
    ).toThrow(InvalidTransitionError);

    // Now buyer can submit a fresh exchange for Size L and walk full happy path to RESOLVED
    const rma2 = ledger.createRmaAtomic({
      shopDomain,
      orderId: order.id,
      items: [{ lineItemId: lineId, quantity: 1, exchangeVariantId: 'var-coat-l' }],
      resolutionType: 'INSTANT_EXCHANGE',
      reason: 'SIZE_TOO_SMALL',
    });
    const approved = ledger.transitionRmaStatus({
      rmaId: rma2.id,
      shopDomain,
      toStatus: 'APPROVED',
    });
    const inTransit = ledger.transitionRmaStatus({
      rmaId: approved.id,
      shopDomain,
      toStatus: 'IN_TRANSIT',
      trackingNumber: '1Z999AA10123456784',
      carrier: 'UPS',
    });
    const received = ledger.transitionRmaStatus({
      rmaId: inTransit.id,
      shopDomain,
      toStatus: 'RECEIVED',
    });
    const resolved = ledger.transitionRmaStatus({
      rmaId: received.id,
      shopDomain,
      toStatus: 'RESOLVED',
    });

    expect(resolved.status).toBe('RESOLVED');
    expect(resolved.resolvedAt).toBeTruthy();
    expect(resolved.trackingNumber).toBe('1Z999AA10123456784');
    expect(resolved.carrier).toBe('UPS');

    // Terminal state RESOLVED cannot transition
    expect(() =>
      ledger.transitionRmaStatus({
        rmaId: resolved.id,
        shopDomain,
        toStatus: 'REJECTED',
      }),
    ).toThrow(InvalidTransitionError);

    const events = ledger.getRmaEvents(resolved.id);
    expect(events.map((e) => e.toStatus)).toEqual([
      'REQUESTED',
      'APPROVED',
      'IN_TRANSIT',
      'RECEIVED',
      'RESOLVED',
    ]);

    ledger.close();
  });

  it('prevents double-return race conditions across two independent SQLite WAL connections', () => {
    const dbPath = createTempDbPath();
    const ledgerA = new RmaLedger(dbPath, 'secret-key');
    const ledgerB = new RmaLedger(dbPath, 'secret-key');
    const shopDomain = 'race.myshopify.com';
    ledgerA.ensureShop(shopDomain, { plan: 'pro', isDevStore: true });

    const now = new Date();
    const order = ledgerA.upsertShopifyOrder(shopDomain, {
      id: 'ord-race-1',
      name: '#3001',
      email: 'race@buyer.invalid',
      currency: 'USD',
      created_at: new Date(now.getTime() - 5 * 86_400_000).toISOString(),
      line_items: [
        {
          id: 'li-sneaker',
          title: 'Runner Sneaker',
          price: '150.00',
          quantity: 1,
          fulfillment_status: 'fulfilled',
        },
      ],
      fulfillments: [
        {
          id: 'f-race',
          status: 'success',
          shipment_status: 'delivered',
          delivered_at: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
          line_items: [{ id: 'li-sneaker', quantity: 1 }],
        },
      ],
    });

    const lineId = order.lineItems[0]!.id;
    let successes = 0;
    let failures = 0;

    // Interleaved attempts from two independent connections on the same SQLite WAL file
    for (const conn of [ledgerA, ledgerB, ledgerA, ledgerB]) {
      try {
        conn.createRmaAtomic({
          shopDomain,
          orderId: order.id,
          items: [{ lineItemId: lineId, quantity: 1 }],
          resolutionType: 'STORE_CREDIT',
          reason: 'SIZE_TOO_LARGE',
        });
        successes += 1;
      } catch (err) {
        expect(err).toBeInstanceOf(ReturnEligibilityError);
        failures += 1;
      }
    }

    expect(successes).toBe(1);
    expect(failures).toBe(3);
    expect(ledgerA.listRmas(shopDomain).length).toBe(1);

    // Also blocks duplicate lineItemId trick inside a single request payload
    const order2 = ledgerA.upsertShopifyOrder(shopDomain, {
      id: 'ord-race-2',
      name: '#3002',
      email: 'race@buyer.invalid',
      currency: 'USD',
      created_at: new Date(now.getTime() - 5 * 86_400_000).toISOString(),
      line_items: [
        {
          id: 'li-dup',
          title: 'Limited Hat',
          price: '40.00',
          quantity: 1,
          fulfillment_status: 'fulfilled',
        },
      ],
      fulfillments: [
        {
          id: 'f-race-2',
          status: 'success',
          shipment_status: 'delivered',
          delivered_at: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
          line_items: [{ id: 'li-dup', quantity: 1 }],
        },
      ],
    });
    expect(() =>
      ledgerA.createRmaAtomic({
        shopDomain,
        orderId: order2.id,
        items: [
          { lineItemId: order2.lineItems[0]!.id, quantity: 1 },
          { lineItemId: order2.lineItems[0]!.id, quantity: 1 },
        ],
        resolutionType: 'STORE_CREDIT',
        reason: 'CHANGED_MIND',
      }),
    ).toThrow(ReturnEligibilityError);

    ledgerA.close();
    ledgerB.close();
  });

  it('prevents order enumeration by returning identical generic errors for nonexistent orders vs wrong emails', () => {
    const ledger = new RmaLedger(':memory:', 'portal-hmac-secret');
    const shopDomain = 'enum.myshopify.com';
    ledger.ensureShop(shopDomain);
    ledger.upsertShopifyOrder(shopDomain, {
      id: 'ord-secret',
      name: '#4001',
      email: 'real.owner@buyer.invalid',
      currency: 'USD',
      created_at: new Date().toISOString(),
      line_items: [{ id: 'li-1', title: 'Shirt', price: '50.00', quantity: 1 }],
    });

    const wrongEmail = ledger.lookupOrderForPortal({
      shopDomain,
      orderNumber: '#4001',
      email: 'attacker@buyer.invalid',
    });
    const nonexistentOrder = ledger.lookupOrderForPortal({
      shopDomain,
      orderNumber: '#9999',
      email: 'attacker@buyer.invalid',
    });
    const wrongShop = ledger.lookupOrderForPortal({
      shopDomain: 'other-shop.myshopify.com',
      orderNumber: '#4001',
      email: 'real.owner@buyer.invalid',
    });

    expect(wrongEmail).toEqual({ ok: false, error: GENERIC_PORTAL_LOOKUP_ERROR });
    expect(nonexistentOrder).toEqual({ ok: false, error: GENERIC_PORTAL_LOOKUP_ERROR });
    expect(wrongShop).toEqual({ ok: false, error: GENERIC_PORTAL_LOOKUP_ERROR });

    // Valid normalized match (without leading '#', mixed-case email) succeeds
    const valid = ledger.lookupOrderForPortal({
      shopDomain,
      orderNumber: '4001',
      email: '  REAL.OWNER@BUYER.INVALID ',
    });
    expect(valid.ok).toBe(true);

    ledger.close();
  });

  it('isolates per-shop RMA sequence numbers so multiple shops can each create RMA-YYYY-00001 without colliding', () => {
    const dbPath = createTempDbPath();
    const ledger = new RmaLedger(dbPath, 'secret-key');
    const shopA = 'shop-a.myshopify.com';
    const shopB = 'shop-b.myshopify.com';
    ledger.ensureShop(shopA, { plan: 'pro', isDevStore: true });
    ledger.ensureShop(shopB, { plan: 'pro', isDevStore: true });

    const now = new Date();
    const delivered = new Date(now.getTime() - 2 * 86_400_000).toISOString();

    const makeDeliveredOrder = (shopDomain: string, suffix: string) =>
      ledger.upsertShopifyOrder(shopDomain, {
        id: `ord-${suffix}`,
        name: `#${suffix}`,
        email: `buyer-${suffix}@buyer.invalid`,
        currency: 'USD',
        created_at: new Date(now.getTime() - 5 * 86_400_000).toISOString(),
        line_items: [
          {
            id: `li-${suffix}`,
            title: 'Oxford Shirt',
            price: '80.00',
            quantity: 1,
            fulfillment_status: 'fulfilled',
          },
        ],
        fulfillments: [
          {
            id: `f-${suffix}`,
            status: 'success',
            shipment_status: 'delivered',
            delivered_at: delivered,
            line_items: [{ id: `li-${suffix}`, quantity: 1 }],
          },
        ],
      });

    const ordA = makeDeliveredOrder(shopA, '101');
    const ordB = makeDeliveredOrder(shopB, '202');

    const rmaA = ledger.createRmaAtomic({
      shopDomain: shopA,
      orderId: ordA.id,
      items: [{ lineItemId: ordA.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'SIZE_TOO_SMALL',
    });
    const rmaB = ledger.createRmaAtomic({
      shopDomain: shopB,
      orderId: ordB.id,
      items: [{ lineItemId: ordB.lineItems[0]!.id, quantity: 1 }],
      resolutionType: 'STORE_CREDIT',
      reason: 'SIZE_TOO_LARGE',
    });

    const year = now.getUTCFullYear();
    expect(rmaA.rmaNumber).toBe(`RMA-${year}-00001`);
    expect(rmaB.rmaNumber).toBe(`RMA-${year}-00001`);
    expect(rmaA.id).not.toBe(rmaB.id);

    ledger.close();
  });
});
