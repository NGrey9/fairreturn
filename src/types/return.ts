export type PlanTier = 'free' | 'starter' | 'pro';

export type WindowAnchor = 'DELIVERED_AT' | 'FULFILLED_AT' | 'CREATED_AT';

export type FallbackWindowAnchor = 'FULFILLED_AT' | 'CREATED_AT';

export type RestockingFeeType = 'NONE' | 'PERCENTAGE' | 'FIXED_CENTS';

export type RestockingFeeScope = 'PER_RETURN' | 'PER_ITEM';

export type ResolutionType =
  | 'INSTANT_EXCHANGE'
  | 'STORE_CREDIT'
  | 'ORIGINAL_REFUND';

export type RmaStatus =
  | 'REQUESTED'
  | 'APPROVED'
  | 'IN_TRANSIT'
  | 'RECEIVED'
  | 'RESOLVED'
  | 'REJECTED'
  | 'CANCELLED';

export type ReturnReason =
  | 'SIZE_TOO_SMALL'
  | 'SIZE_TOO_LARGE'
  | 'STYLE_NOT_AS_EXPECTED'
  | 'CHANGED_MIND'
  | 'DAMAGED'
  | 'DEFECTIVE'
  | 'WRONG_ITEM'
  | 'OTHER';

export interface CategoryWindowRule {
  matchType: 'category' | 'tag';
  matchValue: string;
  windowDays: number;
}

export interface ReturnPolicyConfig {
  defaultWindowDays: number;
  windowAnchor: WindowAnchor;
  fallbackAnchors: FallbackWindowAnchor[];
  finalSaleTags: string[];
  excludedCategories: string[];
  categoryWindowOverrides: CategoryWindowRule[];
  restockingFeeType: RestockingFeeType;
  restockingFeePercent: number;
  restockingFeeFixedCents: number;
  restockingFeeScope: RestockingFeeScope;
  waiveRestockingOnExchange: boolean;
  waiveRestockingOnStoreCredit: boolean;
  waiveRestockingForDefective: boolean;
  bonusStoreCreditPercent: number;
  autoApproveKeepItemThresholdCents: number;
  allowInstantExchange: boolean;
  allowStoreCredit: boolean;
  allowOriginalRefund: boolean;
}

export interface ShopSettings {
  shopDomain: string;
  plan: PlanTier;
  isDevStore: boolean;
  accessToken?: string;
  billingSubscriptionId?: string;
  billingStatus?: string;
  brandName: string;
  supportEmail: string;
  portalAccentColor: string;
  policy: ReturnPolicyConfig;
  installedAt: string;
  uninstalledAt?: string | null;
  updatedAt: string;
}

export interface ExchangeVariantOption {
  variantId: string;
  title: string;
  sku: string;
  unitPriceCents: number;
  inventoryQuantity: number;
}

export interface OrderLineItemRecord {
  id: string;
  orderId: string;
  shopDomain: string;
  shopifyLineItemId: string;
  productId: string | null;
  variantId: string | null;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  productType: string | null;
  tags: string[];
  unitPriceCents: number;
  discountPerUnitCents: number;
  quantityOrdered: number;
  quantityFulfilled: number;
  fulfilledAt: string | null;
  deliveredAt: string | null;
  exchangeVariants: ExchangeVariantOption[];
}

export interface OrderRecord {
  id: string;
  shopDomain: string;
  shopifyOrderId: string;
  orderName: string;
  normalizedOrderNumber: string;
  customerId: string | null;
  customerEmail: string;
  customerName: string;
  currency: string;
  shippingCents: number;
  createdAt: string;
  fulfilledAt: string | null;
  deliveredAt: string | null;
  financialStatus: string;
  fulfillmentStatus: string;
  lineItems: OrderLineItemRecord[];
  updatedAt: string;
}

export interface RmaItemRecord {
  id: string;
  rmaId: string;
  orderLineItemId: string;
  shopifyLineItemId: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  quantity: number;
  unitNetPriceCents: number;
  lineSubtotalCents: number;
  exchangeVariantId: string | null;
  exchangeVariantTitle: string | null;
  exchangeUnitPriceCents: number | null;
}

export interface RmaEventRecord {
  id: number;
  rmaId: string;
  shopDomain: string;
  fromStatus: RmaStatus | null;
  toStatus: RmaStatus;
  actor: string;
  note: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface RmaRecord {
  id: string;
  rmaNumber: string;
  shopDomain: string;
  orderId: string;
  shopifyOrderId: string;
  orderName: string;
  customerId: string | null;
  customerEmail: string;
  customerName: string;
  currency: string;
  status: RmaStatus;
  resolutionType: ResolutionType;
  reason: ReturnReason;
  customerNote: string | null;
  merchandiseSubtotalCents: number;
  restockingFeeCents: number;
  bonusCreditCents: number;
  storeCreditTotalCents: number;
  exchangeTargetSubtotalCents: number;
  exchangePriceDiffCents: number;
  amountToCollectCents: number;
  refundAmountCents: number;
  retainedRevenueCents: number;
  upsellRevenueCents: number;
  keepTheItem: boolean;
  trackingNumber: string | null;
  carrier: string | null;
  items: RmaItemRecord[];
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface ShopifyOrderWebhookPayload {
  id: string | number;
  name?: string;
  order_number?: string | number;
  email?: string;
  contact_email?: string;
  currency?: string;
  created_at?: string;
  financial_status?: string;
  fulfillment_status?: string | null;
  customer?: {
    id?: string | number;
    email?: string;
    first_name?: string;
    last_name?: string;
  };
  shipping_lines?: Array<{
    price?: string | number;
    discounted_price?: string | number;
  }>;
  line_items?: Array<{
    id: string | number;
    product_id?: string | number;
    variant_id?: string | number;
    title: string;
    variant_title?: string | null;
    sku?: string | null;
    product_type?: string | null;
    tags?: string | string[];
    price: string | number;
    quantity: number;
    fulfillable_quantity?: number;
    fulfillment_status?: string | null;
    total_discount?: string | number;
    discount_allocations?: Array<{ amount?: string | number }>;
    exchange_variants?: ExchangeVariantOption[];
  }>;
  fulfillments?: Array<{
    id?: string | number;
    status?: string;
    shipment_status?: string | null;
    created_at?: string;
    updated_at?: string;
    delivered_at?: string | null;
    line_items?: Array<{
      id: string | number;
      quantity?: number;
    }>;
  }>;
}

export interface ShopifyFulfillmentWebhookPayload {
  id: string | number;
  order_id: string | number;
  status?: string;
  shipment_status?: string | null;
  created_at?: string;
  updated_at?: string;
  delivered_at?: string | null;
  tracking_number?: string | null;
  tracking_company?: string | null;
  line_items?: Array<{
    id: string | number;
    quantity?: number;
  }>;
  events?: Array<{
    status?: string;
    happened_at?: string;
  }>;
}

export interface ShopifyReturnRequestWebhookPayload {
  id?: string | number;
  order_id: string | number;
  order_name?: string;
  customer_email?: string;
  resolution_type?: ResolutionType;
  reason?: ReturnReason;
  customer_note?: string;
  return_line_items?: Array<{
    line_item_id: string | number;
    quantity: number;
    exchange_variant_id?: string;
  }>;
}
