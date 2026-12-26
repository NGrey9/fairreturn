import type {
  ExchangeVariantOption,
  ResolutionType,
  ReturnPolicyConfig,
  ReturnReason,
  RmaRecord,
} from '../types/return.js';
import {
  computePercentTwoDecimals,
  multiplyByPercentHalfUp,
} from './money.js';
import { calculateRestockingFeeCents } from './rules-engine.js';

export interface ResolutionItemInput {
  lineItemId: string;
  title: string;
  variantTitle: string | null;
  quantity: number;
  netUnitPriceCents: number;
  selectedExchangeVariant?: ExchangeVariantOption | null;
}

export interface InstantExchangeQuote {
  resolutionType: 'INSTANT_EXCHANGE';
  available: boolean;
  unavailableReason?: string;
  merchandiseSubtotalCents: number;
  exchangeTargetSubtotalCents: number;
  priceDifferenceCents: number; // positive = buyer pays extra (upsell); negative = buyer refunded diff
  restockingFeeCents: number;
  amountToCollectCents: number;
  amountToRefundCents: number;
  originalValueRetainedCents: number;
  upsellRevenueCents: number;
  allVariantsSelected: boolean;
  allVariantsInStock: boolean;
  outOfStockVariantIds: string[];
  badgeText: string;
}

export interface BonusStoreCreditQuote {
  resolutionType: 'STORE_CREDIT';
  available: boolean;
  unavailableReason?: string;
  merchandiseSubtotalCents: number;
  restockingFeeCents: number;
  bonusEligibleBaseCents: number; // strictly eligible merchandise ONLY — NEVER shipping or restocking fee
  bonusPercent: number;
  bonusCreditCents: number;
  totalStoreCreditCents: number;
  retainedRevenueCents: number;
  extraValueOverRefundCents: number;
  badgeText: string;
}

export interface OriginalRefundQuote {
  resolutionType: 'ORIGINAL_REFUND';
  available: boolean;
  unavailableReason?: string;
  merchandiseSubtotalCents: number;
  restockingFeeCents: number;
  netRefundCents: number;
  retainedRevenueCents: number;
  badgeText: string;
}

export interface ResolutionComparison {
  currency: string;
  eligibleMerchandiseSubtotalCents: number;
  originalShippingExcludedCents: number;
  totalRequestedQty: number;
  keepTheItemSuggested: boolean;
  recommendedResolution: ResolutionType;
  instantExchange: InstantExchangeQuote;
  bonusStoreCredit: BonusStoreCreditQuote;
  originalRefund: OriginalRefundQuote;
}

export interface RetentionAnalyticsReport {
  currency: string;
  totalRmas: number;
  activeOrResolvedRmas: number;
  exchangeCount: number;
  storeCreditCount: number;
  refundCount: number;
  rejectedCount: number;
  cancelledCount: number;
  totalMerchandiseValueCents: number;
  retainedRevenueCents: number;
  upsellRevenueCents: number;
  totalRevenueImpactCents: number;
  bonusStoreCreditIssuedCents: number;
  restockingFeesCollectedCents: number;
  cashRefundedCents: number;
  retentionRatePercent: number;
  exchangeOrCreditConversionRatePercent: number;
}

/**
 * Compares all 3 merchant-configured resolution paths using exact integer-cent BigInt arithmetic:
 *  (a) Instant Variant/Size Exchange (auto price difference + live stock check)
 *  (b) Bonus Store Credit (+5%/+10%/+15% strictly on eligible merchandise — NEVER on shipping or restocking fee)
 *  (c) Original Payment Refund (with optional restocking fee)
 */
export function compareResolutions(params: {
  items: ResolutionItemInput[];
  policy: ReturnPolicyConfig;
  reason: ReturnReason;
  currency?: string;
  originalShippingCents?: number;
}): ResolutionComparison {
  const { items, policy, reason } = params;
  const currency = (params.currency || 'USD').trim().toUpperCase();
  const originalShippingExcludedCents = Math.max(
    0,
    Math.trunc(params.originalShippingCents ?? 0),
  );

  let eligibleMerchandiseSubtotalCents = 0;
  let totalRequestedQty = 0;

  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new Error(`Invalid item quantity: ${item.quantity}`);
    }
    if (!Number.isSafeInteger(item.netUnitPriceCents) || item.netUnitPriceCents < 0) {
      throw new Error(`Invalid netUnitPriceCents: ${item.netUnitPriceCents}`);
    }
    eligibleMerchandiseSubtotalCents += item.netUnitPriceCents * item.quantity;
    totalRequestedQty += item.quantity;
  }

  // (c) Original Payment Refund
  const refundRestockingFeeCents = calculateRestockingFeeCents({
    eligibleMerchandiseSubtotalCents,
    totalRequestedQty,
    reason,
    policy,
    resolutionType: 'ORIGINAL_REFUND',
  });
  const netRefundCents = Math.max(
    0,
    eligibleMerchandiseSubtotalCents - refundRestockingFeeCents,
  );
  const originalRefund: OriginalRefundQuote = {
    resolutionType: 'ORIGINAL_REFUND',
    available: policy.allowOriginalRefund,
    ...(policy.allowOriginalRefund
      ? {}
      : { unavailableReason: 'Original payment refunds are disabled by store policy.' }),
    merchandiseSubtotalCents: eligibleMerchandiseSubtotalCents,
    restockingFeeCents: refundRestockingFeeCents,
    netRefundCents,
    retainedRevenueCents: 0,
    badgeText:
      refundRestockingFeeCents > 0
        ? 'Standard Refund (Restocking Fee Applies)'
        : 'Original Payment Refund',
  };

  // (b) Bonus Store Credit — bonus applies STRICTLY on eligible merchandise base,
  // NEVER on shipping and NEVER on restocking fees.
  const storeCreditRestockingFeeCents = calculateRestockingFeeCents({
    eligibleMerchandiseSubtotalCents,
    totalRequestedQty,
    reason,
    policy,
    resolutionType: 'STORE_CREDIT',
  });
  const bonusEligibleBaseCents = Math.max(
    0,
    eligibleMerchandiseSubtotalCents - storeCreditRestockingFeeCents,
  );
  const bonusPercent = Math.max(0, Math.min(100, policy.bonusStoreCreditPercent));
  const bonusCreditCents = multiplyByPercentHalfUp(
    bonusEligibleBaseCents,
    bonusPercent,
  );
  const totalStoreCreditCents = bonusEligibleBaseCents + bonusCreditCents;

  const bonusStoreCredit: BonusStoreCreditQuote = {
    resolutionType: 'STORE_CREDIT',
    available: policy.allowStoreCredit,
    ...(policy.allowStoreCredit
      ? {}
      : { unavailableReason: 'Store credit is disabled by store policy.' }),
    merchandiseSubtotalCents: eligibleMerchandiseSubtotalCents,
    restockingFeeCents: storeCreditRestockingFeeCents,
    bonusEligibleBaseCents,
    bonusPercent,
    bonusCreditCents,
    totalStoreCreditCents,
    retainedRevenueCents: eligibleMerchandiseSubtotalCents,
    extraValueOverRefundCents: Math.max(0, totalStoreCreditCents - netRefundCents),
    badgeText:
      bonusPercent > 0
        ? `+${bonusPercent}% Bonus Store Credit`
        : 'Instant Store Credit',
  };

  // (a) Instant Variant/Size Exchange
  const exchangeRestockingFeeCents = calculateRestockingFeeCents({
    eligibleMerchandiseSubtotalCents,
    totalRequestedQty,
    reason,
    policy,
    resolutionType: 'INSTANT_EXCHANGE',
  });

  let exchangeTargetSubtotalCents = 0;
  let allVariantsSelected = items.length > 0;
  let allVariantsInStock = true;
  const outOfStockVariantIds: string[] = [];

  for (const item of items) {
    if (item.selectedExchangeVariant) {
      exchangeTargetSubtotalCents +=
        item.selectedExchangeVariant.unitPriceCents * item.quantity;
      if (item.selectedExchangeVariant.inventoryQuantity < item.quantity) {
        allVariantsInStock = false;
        outOfStockVariantIds.push(item.selectedExchangeVariant.variantId);
      }
    } else {
      allVariantsSelected = false;
      // Preview even-exchange price until buyer picks a replacement variant
      exchangeTargetSubtotalCents += item.netUnitPriceCents * item.quantity;
    }
  }

  const priceDifferenceCents =
    exchangeTargetSubtotalCents - eligibleMerchandiseSubtotalCents;
  const grossSettlementDiff = priceDifferenceCents + exchangeRestockingFeeCents;
  const amountToCollectCents = Math.max(0, grossSettlementDiff);
  const amountToRefundCents = Math.max(0, -grossSettlementDiff);
  const originalValueRetainedCents = Math.min(
    eligibleMerchandiseSubtotalCents,
    exchangeTargetSubtotalCents,
  );
  const upsellRevenueCents = Math.max(0, priceDifferenceCents);

  const exchangeAvailable = policy.allowInstantExchange && allVariantsInStock;
  let exchangeUnavailableReason: string | undefined;
  if (!policy.allowInstantExchange) {
    exchangeUnavailableReason = 'Instant exchanges are disabled by store policy.';
  } else if (!allVariantsInStock) {
    exchangeUnavailableReason = `Selected replacement variant is out of stock (${outOfStockVariantIds.join(', ')}).`;
  }

  const instantExchange: InstantExchangeQuote = {
    resolutionType: 'INSTANT_EXCHANGE',
    available: exchangeAvailable,
    ...(exchangeUnavailableReason ? { unavailableReason: exchangeUnavailableReason } : {}),
    merchandiseSubtotalCents: eligibleMerchandiseSubtotalCents,
    exchangeTargetSubtotalCents,
    priceDifferenceCents,
    restockingFeeCents: exchangeRestockingFeeCents,
    amountToCollectCents,
    amountToRefundCents,
    originalValueRetainedCents,
    upsellRevenueCents,
    allVariantsSelected,
    allVariantsInStock,
    outOfStockVariantIds,
    badgeText:
      amountToCollectCents === 0 && amountToRefundCents === 0
        ? 'Free Instant Size Exchange'
        : amountToCollectCents > 0
          ? 'Instant Upgrade Exchange'
          : 'Instant Exchange + Diff Refund',
  };

  const keepTheItemSuggested =
    policy.autoApproveKeepItemThresholdCents > 0 &&
    eligibleMerchandiseSubtotalCents > 0 &&
    eligibleMerchandiseSubtotalCents <= policy.autoApproveKeepItemThresholdCents;

  let recommendedResolution: ResolutionType = 'ORIGINAL_REFUND';
  if (bonusStoreCredit.available && bonusPercent > 0) {
    recommendedResolution = 'STORE_CREDIT';
  } else if (instantExchange.available) {
    recommendedResolution = 'INSTANT_EXCHANGE';
  } else if (bonusStoreCredit.available) {
    recommendedResolution = 'STORE_CREDIT';
  }

  return {
    currency,
    eligibleMerchandiseSubtotalCents,
    originalShippingExcludedCents,
    totalRequestedQty,
    keepTheItemSuggested,
    recommendedResolution,
    instantExchange,
    bonusStoreCredit,
    originalRefund,
  };
}

/**
 * Generates Merchant Retained Revenue Analytics across RMAs.
 * Rejected and Cancelled RMAs are tracked separately and excluded from revenue retention math.
 */
export function computeRetentionAnalytics(
  rmas: RmaRecord[],
  defaultCurrency = 'USD',
): RetentionAnalyticsReport {
  let activeOrResolvedRmas = 0;
  let exchangeCount = 0;
  let storeCreditCount = 0;
  let refundCount = 0;
  let rejectedCount = 0;
  let cancelledCount = 0;

  let totalMerchandiseValueCents = 0;
  let retainedRevenueCents = 0;
  let upsellRevenueCents = 0;
  let bonusStoreCreditIssuedCents = 0;
  let restockingFeesCollectedCents = 0;
  let cashRefundedCents = 0;

  const currency = rmas[0]?.currency ?? defaultCurrency;

  for (const rma of rmas) {
    if (rma.status === 'REJECTED') {
      rejectedCount += 1;
      continue;
    }
    if (rma.status === 'CANCELLED') {
      cancelledCount += 1;
      continue;
    }

    activeOrResolvedRmas += 1;
    totalMerchandiseValueCents += rma.merchandiseSubtotalCents;
    retainedRevenueCents += rma.retainedRevenueCents;
    upsellRevenueCents += rma.upsellRevenueCents;
    bonusStoreCreditIssuedCents += rma.bonusCreditCents;
    restockingFeesCollectedCents += rma.restockingFeeCents;
    cashRefundedCents += rma.refundAmountCents;

    if (rma.resolutionType === 'INSTANT_EXCHANGE') {
      exchangeCount += 1;
    } else if (rma.resolutionType === 'STORE_CREDIT') {
      storeCreditCount += 1;
    } else {
      refundCount += 1;
    }
  }

  const retentionRatePercent = computePercentTwoDecimals(
    retainedRevenueCents,
    totalMerchandiseValueCents,
  );
  const exchangeOrCreditConversionRatePercent = computePercentTwoDecimals(
    exchangeCount + storeCreditCount,
    activeOrResolvedRmas,
  );

  return {
    currency,
    totalRmas: rmas.length,
    activeOrResolvedRmas,
    exchangeCount,
    storeCreditCount,
    refundCount,
    rejectedCount,
    cancelledCount,
    totalMerchandiseValueCents,
    retainedRevenueCents,
    upsellRevenueCents,
    totalRevenueImpactCents: retainedRevenueCents + upsellRevenueCents,
    bonusStoreCreditIssuedCents,
    restockingFeesCollectedCents,
    cashRefundedCents,
    retentionRatePercent,
    exchangeOrCreditConversionRatePercent,
  };
}
