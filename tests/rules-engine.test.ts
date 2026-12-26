import { describe, expect, it } from 'vitest';
import {
  calculateRestockingFeeCents,
  createDefaultReturnPolicy,
  evaluateLineItemEligibility,
} from '../src/core/rules-engine.js';
import type { OrderLineItemRecord, OrderRecord } from '../src/types/return.js';

function makeOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  return {
    id: 'ord-1',
    shopDomain: 'test.myshopify.com',
    shopifyOrderId: '10001',
    orderName: '#1001',
    normalizedOrderNumber: '1001',
    customerId: 'cust-1',
    customerEmail: 'buyer@atelier-demo.example',
    customerName: 'Alex Buyer',
    currency: 'USD',
    shippingCents: 1200,
    createdAt: '2026-12-01T10:00:00.000Z',
    fulfilledAt: '2026-12-05T14:00:00.000Z',
    deliveredAt: '2026-12-10T16:30:00.000Z',
    financialStatus: 'paid',
    fulfillmentStatus: 'fulfilled',
    lineItems: [],
    updatedAt: '2026-12-10T16:30:00.000Z',
    ...overrides,
  };
}

function makeLineItem(
  overrides: Partial<OrderLineItemRecord> = {},
): OrderLineItemRecord {
  return {
    id: 'li-1',
    orderId: 'ord-1',
    shopDomain: 'test.myshopify.com',
    shopifyLineItemId: '5001',
    productId: 'prod-1',
    variantId: 'var-1',
    title: 'Merino Wool Hoodie',
    variantTitle: 'Black / M',
    sku: 'MWH-BLK-M',
    productType: 'apparel',
    tags: ['winter', 'bestseller'],
    unitPriceCents: 12000,
    discountPerUnitCents: 0,
    quantityOrdered: 2,
    quantityFulfilled: 2,
    fulfilledAt: '2026-12-05T14:00:00.000Z',
    deliveredAt: '2026-12-10T16:30:00.000Z',
    exchangeVariants: [],
    ...overrides,
  };
}

describe('Delivery-Date Return Eligibility Engine', () => {
  it('anchors return window on exact deliveredAt — eligible on exact last day (day 30) and rejected 1 day past (day 31)', () => {
    const policy = createDefaultReturnPolicy(); // 30 days from DELIVERED_AT
    const order = makeOrder(); // created Dec 1, delivered Dec 10 -> deadline Jan 9, 2027
    const item = makeLineItem();

    // Exact last day (day 30 from Dec 10 = 2027-01-09, even at 23:59:59Z; already 39 days after createdAt!)
    const onLastDay = evaluateLineItemEligibility({
      order,
      item,
      alreadyReturnedQty: 0,
      requestedQty: 1,
      policy,
      now: new Date('2027-01-09T23:59:59.000Z'),
    });
    expect(onLastDay.eligible).toBe(true);
    expect(onLastDay.anchorUsed).toBe('DELIVERED_AT');
    expect(onLastDay.deadlineDateUtc).toBe('2027-01-09');
    expect(onLastDay.daysSinceAnchor).toBe(30);
    expect(onLastDay.daysRemaining).toBe(0);
    expect(onLastDay.daysOverdue).toBe(0);

    // 1 day past deadline (day 31 = 2027-01-10T00:00:01Z)
    const oneDayPast = evaluateLineItemEligibility({
      order,
      item,
      alreadyReturnedQty: 0,
      requestedQty: 1,
      policy,
      now: new Date('2027-01-10T00:00:01.000Z'),
    });
    expect(oneDayPast.eligible).toBe(false);
    expect(oneDayPast.daysOverdue).toBe(1);
    expect(oneDayPast.denials.some((d) => d.code === 'RETURN_WINDOW_EXPIRED')).toBe(
      true,
    );
  });

  it('falls back cleanly to fulfilledAt or createdAt when deliveredAt is absent, or blocks if strict', () => {
    const orderNoDelivery = makeOrder({ deliveredAt: null });
    const itemNoDelivery = makeLineItem({ deliveredAt: null });

    const fallbackPolicy = createDefaultReturnPolicy();
    const resFallback = evaluateLineItemEligibility({
      order: orderNoDelivery,
      item: itemNoDelivery,
      alreadyReturnedQty: 0,
      requestedQty: 1,
      policy: fallbackPolicy,
      now: new Date('2027-01-04T12:00:00.000Z'), // day 30 from fulfilledAt Dec 5
    });
    expect(resFallback.eligible).toBe(true);
    expect(resFallback.anchorUsed).toBe('FULFILLED_AT');

    // Strict delivery-only policy (no fallbacks)
    const strictPolicy = {
      ...createDefaultReturnPolicy(),
      fallbackAnchors: [],
    };
    const resStrict = evaluateLineItemEligibility({
      order: orderNoDelivery,
      item: itemNoDelivery,
      alreadyReturnedQty: 0,
      requestedQty: 1,
      policy: strictPolicy,
      now: new Date('2026-12-12T12:00:00.000Z'),
    });
    expect(resStrict.eligible).toBe(false);
    expect(resStrict.denials.some((d) => d.code === 'NOT_YET_DELIVERED')).toBe(true);
  });

  it('enforces final-sale tags and excluded product categories (case-insensitive)', () => {
    const policy = createDefaultReturnPolicy();
    const order = makeOrder();

    const finalSaleRes = evaluateLineItemEligibility({
      order,
      item: makeLineItem({ tags: ['Summer', 'Final-Sale'] }),
      alreadyReturnedQty: 0,
      requestedQty: 1,
      policy,
      now: new Date('2026-12-15T10:00:00.000Z'),
    });
    expect(finalSaleRes.eligible).toBe(false);
    expect(finalSaleRes.denials.some((d) => d.code === 'FINAL_SALE_TAG')).toBe(true);

    const clearanceRes = evaluateLineItemEligibility({
      order,
      item: makeLineItem({ tags: ['CLEARANCE'] }),
      alreadyReturnedQty: 0,
      requestedQty: 1,
      policy,
      now: new Date('2026-12-15T10:00:00.000Z'),
    });
    expect(clearanceRes.eligible).toBe(false);
    expect(clearanceRes.denials.some((d) => d.code === 'FINAL_SALE_TAG')).toBe(true);

    const excludedCatRes = evaluateLineItemEligibility({
      order,
      item: makeLineItem({ productType: 'Intimates' }),
      alreadyReturnedQty: 0,
      requestedQty: 1,
      policy,
      now: new Date('2026-12-15T10:00:00.000Z'),
    });
    expect(excludedCatRes.eligible).toBe(false);
    expect(excludedCatRes.denials.some((d) => d.code === 'EXCLUDED_CATEGORY')).toBe(
      true,
    );
  });

  it('applies category and tag-specific return window overrides', () => {
    const policy = {
      ...createDefaultReturnPolicy(),
      defaultWindowDays: 30,
      categoryWindowOverrides: [
        { matchType: 'category' as const, matchValue: 'electronics', windowDays: 14 },
        { matchType: 'tag' as const, matchValue: 'holiday-extended', windowDays: 60 },
      ],
    };
    const order = makeOrder(); // delivered Dec 10

    const elecDay15 = evaluateLineItemEligibility({
      order,
      item: makeLineItem({ productType: 'Electronics' }),
      alreadyReturnedQty: 0,
      requestedQty: 1,
      policy,
      now: new Date('2026-12-25T10:00:00.000Z'), // day 15 > 14
    });
    expect(elecDay15.eligible).toBe(false);
    expect(elecDay15.windowDays).toBe(14);
    expect(elecDay15.denials.some((d) => d.code === 'RETURN_WINDOW_EXPIRED')).toBe(
      true,
    );

    const holidayDay45 = evaluateLineItemEligibility({
      order,
      item: makeLineItem({ tags: ['holiday-extended'] }),
      alreadyReturnedQty: 0,
      requestedQty: 1,
      policy,
      now: new Date('2027-01-24T10:00:00.000Z'), // day 45 <= 60
    });
    expect(holidayDay45.eligible).toBe(true);
    expect(holidayDay45.windowDays).toBe(60);
    expect(holidayDay45.daysRemaining).toBe(15);
  });

  it('prevents double-return fraud via strict quantity ceiling (qty <= fulfilled - alreadyReturned)', () => {
    const policy = createDefaultReturnPolicy();
    const order = makeOrder();
    const item = makeLineItem({ quantityOrdered: 3, quantityFulfilled: 3 });

    const validPartial = evaluateLineItemEligibility({
      order,
      item,
      alreadyReturnedQty: 2,
      requestedQty: 1,
      policy,
      now: new Date('2026-12-15T10:00:00.000Z'),
    });
    expect(validPartial.eligible).toBe(true);
    expect(validPartial.returnableQuantity).toBe(1);

    const exceedsQty = evaluateLineItemEligibility({
      order,
      item,
      alreadyReturnedQty: 2,
      requestedQty: 2,
      policy,
      now: new Date('2026-12-15T10:00:00.000Z'),
    });
    expect(exceedsQty.eligible).toBe(false);
    expect(
      exceedsQty.denials.some((d) => d.code === 'EXCEEDS_RETURNABLE_QUANTITY'),
    ).toBe(true);

    const alreadyAll = evaluateLineItemEligibility({
      order,
      item,
      alreadyReturnedQty: 3,
      requestedQty: 1,
      policy,
      now: new Date('2026-12-15T10:00:00.000Z'),
    });
    expect(alreadyAll.eligible).toBe(false);
    expect(
      alreadyAll.denials.some((d) => d.code === 'ALREADY_FULLY_RETURNED'),
    ).toBe(true);
  });

  it('computes exact integer-cent restocking fees (BigInt half-up) and respects waiver flags', () => {
    const pctPolicy = {
      ...createDefaultReturnPolicy(),
      restockingFeeType: 'PERCENTAGE' as const,
      restockingFeePercent: 10,
      waiveRestockingOnExchange: true,
      waiveRestockingOnStoreCredit: true,
      waiveRestockingForDefective: true,
    };

    // 1005 cents * 10% = 100.5 -> exact half-up 101 cents
    expect(
      calculateRestockingFeeCents({
        eligibleMerchandiseSubtotalCents: 1005,
        totalRequestedQty: 1,
        reason: 'CHANGED_MIND',
        policy: pctPolicy,
        resolutionType: 'ORIGINAL_REFUND',
      }),
    ).toBe(101);

    // Waived on Store Credit & Instant Exchange & Defective
    expect(
      calculateRestockingFeeCents({
        eligibleMerchandiseSubtotalCents: 12000,
        totalRequestedQty: 1,
        reason: 'CHANGED_MIND',
        policy: pctPolicy,
        resolutionType: 'STORE_CREDIT',
      }),
    ).toBe(0);
    expect(
      calculateRestockingFeeCents({
        eligibleMerchandiseSubtotalCents: 12000,
        totalRequestedQty: 1,
        reason: 'DAMAGED',
        policy: pctPolicy,
        resolutionType: 'ORIGINAL_REFUND',
      }),
    ).toBe(0);

    // Fixed per-item restocking fee clamped at merchandise subtotal
    const fixedPolicy = {
      ...createDefaultReturnPolicy(),
      restockingFeeType: 'FIXED_CENTS' as const,
      restockingFeeFixedCents: 450,
      restockingFeeScope: 'PER_ITEM' as const,
    };
    expect(
      calculateRestockingFeeCents({
        eligibleMerchandiseSubtotalCents: 2000,
        totalRequestedQty: 3,
        reason: 'SIZE_TOO_SMALL',
        policy: fixedPolicy,
        resolutionType: 'ORIGINAL_REFUND',
      }),
    ).toBe(1350);
    expect(
      calculateRestockingFeeCents({
        eligibleMerchandiseSubtotalCents: 500,
        totalRequestedQty: 3,
        reason: 'SIZE_TOO_SMALL',
        policy: fixedPolicy,
        resolutionType: 'ORIGINAL_REFUND',
      }),
    ).toBe(500); // clamped
  });
});
