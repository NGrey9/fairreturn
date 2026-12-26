import { describe, expect, it } from 'vitest';
import {
  centsToDecimal,
  computePercentTwoDecimals,
  divideBigIntHalfUp,
  multiplyByPercentHalfUp,
  toCents,
} from '../src/core/money.js';
import {
  compareResolutions,
  computeRetentionAnalytics,
} from '../src/core/resolution-engine.js';
import { createDefaultReturnPolicy } from '../src/core/rules-engine.js';
import type { RmaRecord } from '../src/types/return.js';

describe('Integer-Cent BigInt Money Arithmetic', () => {
  it('eliminates IEEE-754 float drift and rounds exact half-up', () => {
    expect(toCents(19.99)).toBe(1999);
    expect(toCents('19.99')).toBe(1999);
    expect(toCents('1.005')).toBe(101);
    expect(toCents(1.005)).toBe(101);
    expect(toCents('0.145')).toBe(15);
    expect(toCents(0.145)).toBe(15);
    expect(toCents('0.005')).toBe(1);
    expect(toCents('0.004')).toBe(0);
    expect(toCents('.5')).toBe(50);
    expect(toCents('-0.145')).toBe(-15);
    expect(toCents('5e-3')).toBe(1);
    expect(toCents('1.5e2')).toBe(15000);
    expect(toCents('000.145')).toBe(15);
    expect(divideBigIntHalfUp(1n, 2n)).toBe(1n);
    expect(divideBigIntHalfUp(3n, 6n)).toBe(1n);
    expect(divideBigIntHalfUp(1n, 3n)).toBe(0n);
    expect(divideBigIntHalfUp(2n, 3n)).toBe(1n);

    expect(multiplyByPercentHalfUp(1005, 10)).toBe(101); // 100.5 -> 101
    expect(multiplyByPercentHalfUp(999, 10)).toBe(100); // 99.9 -> 100
    expect(multiplyByPercentHalfUp(3333, 15)).toBe(500); // 499.95 -> 500
    expect(multiplyByPercentHalfUp(100, 7.5)).toBe(8); // 7.5 -> 8
    expect(centsToDecimal(11006)).toBe('110.06');
    expect(computePercentTwoDecimals(2, 3)).toBe(66.67);
  });
});

describe('Instant Exchange & Bonus Store Credit Resolution Engine', () => {
  it('calculates Bonus Store Credit strictly on eligible merchandise (NEVER on shipping or restocking fee)', () => {
    const policy = {
      ...createDefaultReturnPolicy(),
      bonusStoreCreditPercent: 10,
      restockingFeeType: 'PERCENTAGE' as const,
      restockingFeePercent: 10,
      waiveRestockingOnStoreCredit: true,
    };

    const cmp = compareResolutions({
      items: [
        {
          lineItemId: 'li-1',
          title: 'Cashmere Sweater',
          variantTitle: 'Cream / M',
          quantity: 1,
          netUnitPriceCents: 10005, // $100.05
        },
      ],
      policy,
      reason: 'SIZE_TOO_SMALL',
      currency: 'USD',
      originalShippingCents: 1500, // $15.00 shipping MUST NOT receive +10% bonus!
    });

    expect(cmp.eligibleMerchandiseSubtotalCents).toBe(10005);
    expect(cmp.originalShippingExcludedCents).toBe(1500);
    expect(cmp.bonusStoreCredit.bonusEligibleBaseCents).toBe(10005);
    // 10005 * 10% = 1000.5 -> exact half-up 1001 cents ($10.01)
    expect(cmp.bonusStoreCredit.bonusCreditCents).toBe(1001);
    expect(cmp.bonusStoreCredit.totalStoreCreditCents).toBe(11006);
    expect(cmp.bonusStoreCredit.retainedRevenueCents).toBe(10005);

    // Original refund has 10% restocking fee: 10005 * 10% = 1001 -> net refund 9004
    expect(cmp.originalRefund.restockingFeeCents).toBe(1001);
    expect(cmp.originalRefund.netRefundCents).toBe(9004);
    expect(cmp.bonusStoreCredit.extraValueOverRefundCents).toBe(11006 - 9004);

    // Also verify if restocking fee is NOT waived on store credit, bonus is NOT calculated on the restocking fee
    const strictCreditCmp = compareResolutions({
      items: [
        {
          lineItemId: 'li-1',
          title: 'Jacket',
          variantTitle: 'M',
          quantity: 1,
          netUnitPriceCents: 10000, // $100.00
        },
      ],
      policy: { ...policy, waiveRestockingOnStoreCredit: false },
      reason: 'CHANGED_MIND',
      currency: 'USD',
      originalShippingCents: 2000,
    });
    // Restocking fee = $10 (1000c) -> eligible base = $90 (9000c) -> +10% bonus = $9 (900c) -> total $99 (9900c)
    expect(strictCreditCmp.bonusStoreCredit.restockingFeeCents).toBe(1000);
    expect(strictCreditCmp.bonusStoreCredit.bonusEligibleBaseCents).toBe(9000);
    expect(strictCreditCmp.bonusStoreCredit.bonusCreditCents).toBe(900);
    expect(strictCreditCmp.bonusStoreCredit.totalStoreCreditCents).toBe(9900);
  });

  it('computes Instant Exchange price differences accurately (even, upsell, downgrade, out-of-stock)', () => {
    const policy = createDefaultReturnPolicy();

    // Even exchange ($120 -> $120)
    const even = compareResolutions({
      items: [
        {
          lineItemId: 'li-1',
          title: 'Hoodie',
          variantTitle: 'M',
          quantity: 1,
          netUnitPriceCents: 12000,
          selectedExchangeVariant: {
            variantId: 'var-l',
            title: 'L',
            sku: 'HD-L',
            unitPriceCents: 12000,
            inventoryQuantity: 5,
          },
        },
      ],
      policy,
      reason: 'SIZE_TOO_SMALL',
    });
    expect(even.instantExchange.available).toBe(true);
    expect(even.instantExchange.priceDifferenceCents).toBe(0);
    expect(even.instantExchange.amountToCollectCents).toBe(0);
    expect(even.instantExchange.amountToRefundCents).toBe(0);
    expect(even.instantExchange.originalValueRetainedCents).toBe(12000);
    expect(even.instantExchange.upsellRevenueCents).toBe(0);

    // Upsell exchange ($120 -> $145)
    const upsell = compareResolutions({
      items: [
        {
          lineItemId: 'li-1',
          title: 'Hoodie',
          variantTitle: 'M',
          quantity: 1,
          netUnitPriceCents: 12000,
          selectedExchangeVariant: {
            variantId: 'var-xl-cashmere',
            title: 'Cashmere XL',
            sku: 'HD-CSH-XL',
            unitPriceCents: 14500,
            inventoryQuantity: 2,
          },
        },
      ],
      policy,
      reason: 'SIZE_TOO_SMALL',
    });
    expect(upsell.instantExchange.priceDifferenceCents).toBe(2500);
    expect(upsell.instantExchange.amountToCollectCents).toBe(2500);
    expect(upsell.instantExchange.amountToRefundCents).toBe(0);
    expect(upsell.instantExchange.originalValueRetainedCents).toBe(12000);
    expect(upsell.instantExchange.upsellRevenueCents).toBe(2500);

    // Lower-priced exchange ($120 -> $95)
    const lower = compareResolutions({
      items: [
        {
          lineItemId: 'li-1',
          title: 'Hoodie',
          variantTitle: 'M',
          quantity: 1,
          netUnitPriceCents: 12000,
          selectedExchangeVariant: {
            variantId: 'var-tee',
            title: 'Cotton Tee L',
            sku: 'CT-L',
            unitPriceCents: 9500,
            inventoryQuantity: 4,
          },
        },
      ],
      policy,
      reason: 'STYLE_NOT_AS_EXPECTED',
    });
    expect(lower.instantExchange.priceDifferenceCents).toBe(-2500);
    expect(lower.instantExchange.amountToCollectCents).toBe(0);
    expect(lower.instantExchange.amountToRefundCents).toBe(2500);
    expect(lower.instantExchange.originalValueRetainedCents).toBe(9500);

    // Out-of-stock variant
    const oos = compareResolutions({
      items: [
        {
          lineItemId: 'li-1',
          title: 'Hoodie',
          variantTitle: 'M',
          quantity: 2,
          netUnitPriceCents: 12000,
          selectedExchangeVariant: {
            variantId: 'var-oos',
            title: 'XXL',
            sku: 'HD-XXL',
            unitPriceCents: 12000,
            inventoryQuantity: 1,
          },
        },
      ],
      policy,
      reason: 'SIZE_TOO_SMALL',
    });
    expect(oos.instantExchange.available).toBe(false);
    expect(oos.instantExchange.allVariantsInStock).toBe(false);
    expect(oos.instantExchange.outOfStockVariantIds).toEqual(['var-oos']);
  });

  it('aggregates Retained Revenue Analytics accurately and excludes REJECTED/CANCELLED RMAs', () => {
    const base: Omit<
      RmaRecord,
      | 'id'
      | 'rmaNumber'
      | 'status'
      | 'resolutionType'
      | 'merchandiseSubtotalCents'
      | 'restockingFeeCents'
      | 'bonusCreditCents'
      | 'storeCreditTotalCents'
      | 'refundAmountCents'
      | 'retainedRevenueCents'
      | 'upsellRevenueCents'
    > = {
      shopDomain: 'demo.myshopify.com',
      orderId: 'o1',
      shopifyOrderId: '1',
      orderName: '#1001',
      customerId: 'c1',
      customerEmail: 'a@b.com',
      customerName: 'A',
      currency: 'USD',
      reason: 'SIZE_TOO_SMALL',
      customerNote: null,
      exchangeTargetSubtotalCents: 0,
      exchangePriceDiffCents: 0,
      amountToCollectCents: 0,
      keepTheItem: false,
      trackingNumber: null,
      carrier: null,
      items: [],
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
      resolvedAt: null,
    };

    const rmas: RmaRecord[] = [
      // 1) Bonus Store Credit ($100 merchandise, +$10 bonus, $100 retained)
      {
        ...base,
        id: '1',
        rmaNumber: 'RMA-2026-00001',
        status: 'RESOLVED',
        resolutionType: 'STORE_CREDIT',
        merchandiseSubtotalCents: 10000,
        restockingFeeCents: 0,
        bonusCreditCents: 1000,
        storeCreditTotalCents: 11000,
        refundAmountCents: 0,
        retainedRevenueCents: 10000,
        upsellRevenueCents: 0,
      },
      // 2) Upsell Instant Exchange ($100 merchandise, +$25 upsell, $100 retained)
      {
        ...base,
        id: '2',
        rmaNumber: 'RMA-2026-00002',
        status: 'APPROVED',
        resolutionType: 'INSTANT_EXCHANGE',
        merchandiseSubtotalCents: 10000,
        restockingFeeCents: 0,
        bonusCreditCents: 0,
        storeCreditTotalCents: 0,
        refundAmountCents: 0,
        retainedRevenueCents: 10000,
        upsellRevenueCents: 2500,
      },
      // 3) Original Refund ($100 merchandise, $10 restocking fee, $90 refunded, $0 retained)
      {
        ...base,
        id: '3',
        rmaNumber: 'RMA-2026-00003',
        status: 'RESOLVED',
        resolutionType: 'ORIGINAL_REFUND',
        merchandiseSubtotalCents: 10000,
        restockingFeeCents: 1000,
        bonusCreditCents: 0,
        storeCreditTotalCents: 0,
        refundAmountCents: 9000,
        retainedRevenueCents: 0,
        upsellRevenueCents: 0,
      },
      // 4) Rejected RMA (excluded from retention math)
      {
        ...base,
        id: '4',
        rmaNumber: 'RMA-2026-00004',
        status: 'REJECTED',
        resolutionType: 'ORIGINAL_REFUND',
        merchandiseSubtotalCents: 50000,
        restockingFeeCents: 0,
        bonusCreditCents: 0,
        storeCreditTotalCents: 0,
        refundAmountCents: 50000,
        retainedRevenueCents: 0,
        upsellRevenueCents: 0,
      },
    ];

    const report = computeRetentionAnalytics(rmas);
    expect(report.totalRmas).toBe(4);
    expect(report.activeOrResolvedRmas).toBe(3);
    expect(report.rejectedCount).toBe(1);
    expect(report.totalMerchandiseValueCents).toBe(30000);
    expect(report.retainedRevenueCents).toBe(20000);
    expect(report.upsellRevenueCents).toBe(2500);
    expect(report.totalRevenueImpactCents).toBe(22500);
    expect(report.bonusStoreCreditIssuedCents).toBe(1000);
    expect(report.restockingFeesCollectedCents).toBe(1000);
    expect(report.cashRefundedCents).toBe(9000);
    expect(report.retentionRatePercent).toBe(66.67);
    expect(report.exchangeOrCreditConversionRatePercent).toBe(66.67);
  });
});
