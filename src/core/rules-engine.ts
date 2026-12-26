import type {
  CategoryWindowRule,
  OrderLineItemRecord,
  OrderRecord,
  ResolutionType,
  ReturnPolicyConfig,
  ReturnReason,
  WindowAnchor,
} from '../types/return.js';
import { multiplyByPercentHalfUp } from './money.js';

export type EligibilityDenialCode =
  | 'INVALID_QUANTITY'
  | 'NOT_FULFILLED'
  | 'ALREADY_FULLY_RETURNED'
  | 'EXCEEDS_RETURNABLE_QUANTITY'
  | 'FINAL_SALE_TAG'
  | 'EXCLUDED_CATEGORY'
  | 'NOT_YET_DELIVERED'
  | 'RETURN_WINDOW_EXPIRED';

export interface EligibilityDenial {
  code: EligibilityDenialCode;
  message: string;
}

export interface LineItemEligibilityResult {
  lineItemId: string;
  shopifyLineItemId: string;
  eligible: boolean;
  denials: EligibilityDenial[];
  anchorUsed: WindowAnchor | null;
  anchorTimestamp: string | null;
  windowDays: number;
  deadlineDateUtc: string | null;
  daysSinceAnchor: number | null;
  daysRemaining: number | null;
  daysOverdue: number;
  quantityOrdered: number;
  quantityFulfilled: number;
  alreadyReturnedQty: number;
  returnableQuantity: number;
  requestedQty: number;
  netUnitPriceCents: number;
  matchedWindowRule?: CategoryWindowRule;
}

const MS_PER_DAY = 86_400_000;

export function createDefaultReturnPolicy(): ReturnPolicyConfig {
  return {
    defaultWindowDays: 30,
    windowAnchor: 'DELIVERED_AT',
    fallbackAnchors: ['FULFILLED_AT', 'CREATED_AT'],
    finalSaleTags: ['final-sale', 'clearance', 'non-returnable', 'no-return'],
    excludedCategories: ['gift-card', 'intimates', 'digital', 'perishable'],
    categoryWindowOverrides: [],
    restockingFeeType: 'PERCENTAGE',
    restockingFeePercent: 10,
    restockingFeeFixedCents: 0,
    restockingFeeScope: 'PER_RETURN',
    waiveRestockingOnExchange: true,
    waiveRestockingOnStoreCredit: true,
    waiveRestockingForDefective: true,
    bonusStoreCreditPercent: 10,
    autoApproveKeepItemThresholdCents: 1500,
    allowInstantExchange: true,
    allowStoreCredit: true,
    allowOriginalRefund: true,
  };
}

export function normalizeTag(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizeTagsList(tags: string | string[] | null | undefined): string[] {
  if (!tags) return [];
  const rawList = Array.isArray(tags) ? tags : tags.split(',');
  const set = new Set<string>();
  for (const raw of rawList) {
    const norm = normalizeTag(raw);
    if (norm.length > 0) set.add(norm);
  }
  return Array.from(set);
}

export function isDefectiveReason(reason: ReturnReason): boolean {
  return reason === 'DAMAGED' || reason === 'DEFECTIVE' || reason === 'WRONG_ITEM';
}

/**
 * Computes net unit price in integer cents after per-unit line discount allocation.
 */
export function getNetUnitPriceCents(item: Pick<OrderLineItemRecord, 'unitPriceCents' | 'discountPerUnitCents'>): number {
  return Math.max(0, item.unitPriceCents - Math.max(0, item.discountPerUnitCents));
}

/**
 * Resolves the effective return window (in days) for a line item, checking category/tag overrides first.
 */
export function resolveWindowDaysForItem(
  item: Pick<OrderLineItemRecord, 'productType' | 'tags'>,
  policy: ReturnPolicyConfig,
): { windowDays: number; matchedRule?: CategoryWindowRule } {
  const itemCategory = normalizeTag(item.productType ?? '');
  const itemTags = new Set(normalizeTagsList(item.tags));

  for (const rule of policy.categoryWindowOverrides) {
    const target = normalizeTag(rule.matchValue);
    if (!target || !Number.isInteger(rule.windowDays) || rule.windowDays < 0) {
      continue;
    }
    if (rule.matchType === 'category' && itemCategory && itemCategory === target) {
      return { windowDays: rule.windowDays, matchedRule: rule };
    }
    if (rule.matchType === 'tag' && itemTags.has(target)) {
      return { windowDays: rule.windowDays, matchedRule: rule };
    }
  }

  return { windowDays: Math.max(0, Math.trunc(policy.defaultWindowDays)) };
}

function parseIsoTimestamp(ts: string | null | undefined): Date | null {
  if (!ts || typeof ts !== 'string') return null;
  const parsed = new Date(ts);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Resolves the anchor timestamp for calculating the return window.
 * Prioritizes actual carrier `deliveredAt` across all plan tiers,
 * then walks configured fallback anchors (`FULFILLED_AT`, `CREATED_AT`).
 */
export function resolveAnchorTimestamp(
  order: Pick<OrderRecord, 'deliveredAt' | 'fulfilledAt' | 'createdAt'>,
  item: Pick<OrderLineItemRecord, 'deliveredAt' | 'fulfilledAt'>,
  policy: ReturnPolicyConfig,
): { anchorUsed: WindowAnchor; timestampIso: string; date: Date } | null {
  const candidates: WindowAnchor[] = [policy.windowAnchor];
  for (const fb of policy.fallbackAnchors) {
    if (!candidates.includes(fb)) {
      candidates.push(fb);
    }
  }

  for (const anchor of candidates) {
    let rawTs: string | null | undefined;
    if (anchor === 'DELIVERED_AT') {
      rawTs = item.deliveredAt ?? order.deliveredAt;
    } else if (anchor === 'FULFILLED_AT') {
      rawTs = item.fulfilledAt ?? order.fulfilledAt;
    } else {
      rawTs = order.createdAt;
    }

    const parsed = parseIsoTimestamp(rawTs);
    if (parsed && rawTs) {
      return { anchorUsed: anchor, timestampIso: rawTs, date: parsed };
    }
  }

  return null;
}

function toUtcMidnightMs(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function formatUtcDate(utcMidnightMs: number): string {
  return new Date(utcMidnightMs).toISOString().slice(0, 10);
}

/**
 * Delivery-Date Return Eligibility Engine.
 * Evaluates:
 * 1. Fulfilled quantity & anti-double-return ceiling (`qty <= fulfilled - alreadyReturned`)
 * 2. Final-sale tags (`final-sale`, `clearance`, etc.)
 * 3. Excluded product categories (`gift-card`, `intimates`, etc.)
 * 4. Category/tag-specific return window days anchored on real `deliveredAt` (with configurable fallback)
 */
export function evaluateLineItemEligibility(params: {
  order: Pick<OrderRecord, 'deliveredAt' | 'fulfilledAt' | 'createdAt'>;
  item: OrderLineItemRecord;
  alreadyReturnedQty: number;
  requestedQty?: number;
  policy: ReturnPolicyConfig;
  now?: Date;
}): LineItemEligibilityResult {
  const { order, item, policy } = params;
  const now = params.now ?? new Date();
  const alreadyReturnedQty = Math.max(0, Math.trunc(params.alreadyReturnedQty));
  const quantityFulfilled = Math.max(0, Math.trunc(item.quantityFulfilled));
  const returnableQuantity = Math.max(0, quantityFulfilled - alreadyReturnedQty);
  const requestedQty = params.requestedQty ?? (returnableQuantity > 0 ? 1 : 0);

  const denials: EligibilityDenial[] = [];

  // 1. Quantity & anti-double-return checks
  if (quantityFulfilled <= 0) {
    denials.push({
      code: 'NOT_FULFILLED',
      message: 'This item has not been fulfilled yet and cannot be returned.',
    });
  } else if (returnableQuantity <= 0) {
    denials.push({
      code: 'ALREADY_FULLY_RETURNED',
      message: `All ${quantityFulfilled} fulfilled unit(s) already have active or completed returns.`,
    });
  } else if (params.requestedQty !== undefined) {
    if (!Number.isInteger(requestedQty) || requestedQty <= 0) {
      denials.push({
        code: 'INVALID_QUANTITY',
        message: 'Requested return quantity must be a positive whole number.',
      });
    } else if (requestedQty > returnableQuantity) {
      denials.push({
        code: 'EXCEEDS_RETURNABLE_QUANTITY',
        message: `Requested quantity (${requestedQty}) exceeds remaining returnable quantity (${returnableQuantity} of ${quantityFulfilled} fulfilled; ${alreadyReturnedQty} already returned).`,
      });
    }
  }

  // 2. Final-sale tag check (case-insensitive)
  const finalSaleSet = new Set(normalizeTagsList(policy.finalSaleTags));
  const itemTags = normalizeTagsList(item.tags);
  const matchedFinalSaleTag = itemTags.find((t) => finalSaleSet.has(t));
  if (matchedFinalSaleTag) {
    denials.push({
      code: 'FINAL_SALE_TAG',
      message: `Item is marked final sale (tag: "${matchedFinalSaleTag}") and is not eligible for return.`,
    });
  }

  // 3. Excluded category / productType check (case-insensitive)
  const excludedCategoriesSet = new Set(normalizeTagsList(policy.excludedCategories));
  const itemCategory = normalizeTag(item.productType ?? '');
  if (itemCategory && excludedCategoriesSet.has(itemCategory)) {
    denials.push({
      code: 'EXCLUDED_CATEGORY',
      message: `Product category "${item.productType}" is excluded from returns.`,
    });
  }

  // 4. Delivery-date return window check (inclusive through exact last UTC calendar day)
  const { windowDays, matchedRule } = resolveWindowDaysForItem(item, policy);
  const anchor = resolveAnchorTimestamp(order, item, policy);

  let deadlineDateUtc: string | null = null;
  let daysSinceAnchor: number | null = null;
  let daysRemaining: number | null = null;
  let daysOverdue = 0;

  if (!anchor) {
    denials.push({
      code: 'NOT_YET_DELIVERED',
      message:
        policy.windowAnchor === 'DELIVERED_AT'
          ? 'Return window starts upon delivery, and carrier delivery has not been recorded yet.'
          : 'Unable to determine order eligibility date.',
    });
  } else {
    const anchorDayMs = toUtcMidnightMs(anchor.date);
    const evalDayMs = toUtcMidnightMs(now);
    const deadlineDayMs = anchorDayMs + windowDays * MS_PER_DAY;
    deadlineDateUtc = formatUtcDate(deadlineDayMs);

    const rawElapsed = Math.floor((evalDayMs - anchorDayMs) / MS_PER_DAY);
    daysSinceAnchor = Math.max(0, rawElapsed);

    if (daysSinceAnchor > windowDays) {
      daysOverdue = daysSinceAnchor - windowDays;
      daysRemaining = 0;
      denials.push({
        code: 'RETURN_WINDOW_EXPIRED',
        message: `Return window of ${windowDays} day(s) from ${anchor.anchorUsed.toLowerCase().replace('_', ' ')} (${formatUtcDate(anchorDayMs)}) expired ${daysOverdue} day(s) ago (deadline: ${deadlineDateUtc}).`,
      });
    } else {
      daysRemaining = windowDays - daysSinceAnchor;
    }
  }

  return {
    lineItemId: item.id,
    shopifyLineItemId: item.shopifyLineItemId,
    eligible: denials.length === 0,
    denials,
    anchorUsed: anchor?.anchorUsed ?? null,
    anchorTimestamp: anchor?.timestampIso ?? null,
    windowDays,
    deadlineDateUtc,
    daysSinceAnchor,
    daysRemaining,
    daysOverdue,
    quantityOrdered: item.quantityOrdered,
    quantityFulfilled,
    alreadyReturnedQty,
    returnableQuantity,
    requestedQty,
    netUnitPriceCents: getNetUnitPriceCents(item),
    ...(matchedRule ? { matchedWindowRule: matchedRule } : {}),
  };
}

/**
 * Calculates restocking fee in exact integer cents using BigInt half-up rounding.
 * - Waived for defective/damaged/wrong-item returns when `waiveRestockingForDefective` is enabled.
 * - Waived for Instant Exchange / Store Credit when respective waive flags are enabled.
 * - Always clamped to `[0, eligibleMerchandiseSubtotalCents]` so refunds can never go negative.
 */
export function calculateRestockingFeeCents(params: {
  eligibleMerchandiseSubtotalCents: number;
  totalRequestedQty: number;
  reason: ReturnReason;
  policy: ReturnPolicyConfig;
  resolutionType: ResolutionType;
}): number {
  const { eligibleMerchandiseSubtotalCents, totalRequestedQty, reason, policy, resolutionType } =
    params;

  if (eligibleMerchandiseSubtotalCents <= 0 || totalRequestedQty <= 0) {
    return 0;
  }
  if (policy.restockingFeeType === 'NONE') {
    return 0;
  }
  if (policy.waiveRestockingForDefective && isDefectiveReason(reason)) {
    return 0;
  }
  if (resolutionType === 'INSTANT_EXCHANGE' && policy.waiveRestockingOnExchange) {
    return 0;
  }
  if (resolutionType === 'STORE_CREDIT' && policy.waiveRestockingOnStoreCredit) {
    return 0;
  }

  let feeCents = 0;
  if (policy.restockingFeeType === 'PERCENTAGE') {
    const pct = Math.max(0, Math.min(100, policy.restockingFeePercent));
    feeCents = multiplyByPercentHalfUp(eligibleMerchandiseSubtotalCents, pct);
  } else if (policy.restockingFeeType === 'FIXED_CENTS') {
    const fixed = Math.max(0, Math.trunc(policy.restockingFeeFixedCents));
    feeCents =
      policy.restockingFeeScope === 'PER_ITEM' ? fixed * totalRequestedQty : fixed;
  }

  return Math.max(0, Math.min(eligibleMerchandiseSubtotalCents, feeCents));
}
