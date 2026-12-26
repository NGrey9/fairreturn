import type { PlanTier, ShopSettings } from '../types/return.js';

/**
 * Strict Shopify shop domain validator (`<handle>.myshopify.com`) to prevent SSRF & token leakage.
 */
export const SHOPIFY_DOMAIN_REGEX =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/i;

export function isValidShopifyShopDomain(domain: string): boolean {
  return SHOPIFY_DOMAIN_REGEX.test(domain.trim());
}

export function normalizeShopifyShopDomain(domain: string): string | null {
  const trimmed = domain.trim().toLowerCase();
  return SHOPIFY_DOMAIN_REGEX.test(trimmed) ? trimmed : null;
}

export class BillingAccessTokenRequiredError extends Error {
  constructor(
    message = 'A live Shopify Admin access token is required to create or verify billing subscriptions on production stores.',
  ) {
    super(message);
    this.name = 'BillingAccessTokenRequiredError';
  }
}

export interface PlanDefinition {
  id: PlanTier;
  name: string;
  priceUsdMonthly: number;
  monthlyRmaLimit: number | null; // null = unlimited
  deliveryDateWindowEnabled: boolean;
  instantExchangeEnabled: boolean;
  bonusStoreCreditEnabled: boolean;
  multiRuleOverridesEnabled: boolean;
  csvExportEnabled: boolean;
  trialDays: number;
  tagline: string;
}

/**
 * FairReturn Flat-Rate Plans via Shopify Admin GraphQL Billing API
 * (eligible for Shopify's 0% platform revenue share on the first $1,000,000 lifetime developer revenue).
 * Unlocks Delivery-Date Return Windows, 1-Click Instant Exchange & Bonus Store Credit across all plans.
 */
export const PLAN_DEFINITIONS: Record<PlanTier, PlanDefinition> = {
  free: {
    id: 'free',
    name: 'FairReturn Free / Dev Sandbox',
    priceUsdMonthly: 0,
    monthlyRmaLimit: 15,
    deliveryDateWindowEnabled: true,
    instantExchangeEnabled: true,
    bonusStoreCreditEnabled: true,
    multiRuleOverridesEnabled: false,
    csvExportEnabled: false,
    trialDays: 0,
    tagline:
      '15 RMAs/month (unlimited on Shopify Dev stores) with real Delivery-Date eligibility, Instant Exchange & Bonus Store Credit.',
  },
  starter: {
    id: 'starter',
    name: 'FairReturn Starter',
    priceUsdMonthly: 19,
    monthlyRmaLimit: 150,
    deliveryDateWindowEnabled: true,
    instantExchangeEnabled: true,
    bonusStoreCreditEnabled: true,
    multiRuleOverridesEnabled: false,
    csvExportEnabled: false,
    trialDays: 14,
    tagline:
      '$19/month flat — 150 RMAs/month, full Delivery-Date Return Window (no $119 paywall!), Instant Size Exchange & +10% Bonus Store Credit.',
  },
  pro: {
    id: 'pro',
    name: 'FairReturn Pro Flat',
    priceUsdMonthly: 49,
    monthlyRmaLimit: null,
    deliveryDateWindowEnabled: true,
    instantExchangeEnabled: true,
    bonusStoreCreditEnabled: true,
    multiRuleOverridesEnabled: true,
    csvExportEnabled: true,
    trialDays: 14,
    tagline:
      '$49/month flat — UNLIMITED RMAs, multi-rule category/tag windows, Keep-the-Item automation & sanitized CSV analytics export.',
  },
};

export interface RmaQuotaCheckResult {
  allowed: boolean;
  plan: PlanDefinition;
  usedRmasThisMonth: number;
  remainingRmas: number | null; // null = unlimited
  reason?: string;
}

export function checkRmaQuota(
  shop: Pick<ShopSettings, 'plan' | 'isDevStore'>,
  usedRmasThisMonth: number,
): RmaQuotaCheckResult {
  const plan = PLAN_DEFINITIONS[shop.plan] ?? PLAN_DEFINITIONS.free;

  if (plan.monthlyRmaLimit === null) {
    return {
      allowed: true,
      plan,
      usedRmasThisMonth,
      remainingRmas: null,
    };
  }

  // Shopify Development / Partner Sandbox stores enjoy unlimited testing on Free tier
  if (shop.plan === 'free' && shop.isDevStore) {
    return {
      allowed: true,
      plan,
      usedRmasThisMonth,
      remainingRmas: null,
    };
  }

  const remaining = Math.max(0, plan.monthlyRmaLimit - usedRmasThisMonth);
  if (usedRmasThisMonth >= plan.monthlyRmaLimit) {
    return {
      allowed: false,
      plan,
      usedRmasThisMonth,
      remainingRmas: 0,
      reason: `Monthly RMA quota reached (${usedRmasThisMonth}/${plan.monthlyRmaLimit} on ${plan.name}). Upgrade to Starter ($19/mo, 150 RMAs) or Pro ($49/mo unlimited).`,
    };
  }

  return {
    allowed: true,
    plan,
    usedRmasThisMonth,
    remainingRmas: remaining,
  };
}

export function canExportReturnsCsv(
  shop: Pick<ShopSettings, 'plan'>,
): { allowed: boolean; reason?: string } {
  const plan = PLAN_DEFINITIONS[shop.plan] ?? PLAN_DEFINITIONS.free;
  if (plan.csvExportEnabled) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `CSV analytics export requires the FairReturn Pro ($49/month) plan (current plan: ${plan.name}).`,
  };
}

export function canUseMultiRuleOverrides(
  shop: Pick<ShopSettings, 'plan'>,
): { allowed: boolean; reason?: string } {
  const plan = PLAN_DEFINITIONS[shop.plan] ?? PLAN_DEFINITIONS.free;
  if (plan.multiRuleOverridesEnabled) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `Category/tag multi-rule return windows require the FairReturn Pro ($49/month) plan (current plan: ${plan.name}).`,
  };
}

/**
 * Official Shopify Admin GraphQL Billing API mutation (`appSubscriptionCreate`).
 */
export const APP_SUBSCRIPTION_CREATE_MUTATION = `
mutation AppSubscriptionCreate(
  $name: String!
  $returnUrl: URL!
  $trialDays: Int
  $test: Boolean
  $lineItems: [AppSubscriptionLineItemInput!]!
) {
  appSubscriptionCreate(
    name: $name
    returnUrl: $returnUrl
    trialDays: $trialDays
    test: $test
    lineItems: $lineItems
  ) {
    userErrors {
      field
      message
    }
    confirmationUrl
    appSubscription {
      id
      name
      status
      test
      trialDays
    }
  }
}
`.trim();

export interface GraphQLBillingPayload {
  query: string;
  variables: {
    name: string;
    returnUrl: string;
    trialDays: number;
    test: boolean;
    lineItems: Array<{
      plan: {
        appRecurringPricingDetails: {
          price: { amount: number; currencyCode: 'USD' };
          interval: 'EVERY_30_DAYS';
        };
      };
    }>;
  };
}

export function buildShopifySubscriptionMutation(params: {
  planTier: Exclude<PlanTier, 'free'>;
  returnUrl: string;
  isTest: boolean;
}): GraphQLBillingPayload {
  const plan = PLAN_DEFINITIONS[params.planTier];
  return {
    query: APP_SUBSCRIPTION_CREATE_MUTATION,
    variables: {
      name: plan.name,
      returnUrl: params.returnUrl,
      trialDays: plan.trialDays,
      test: params.isTest,
      lineItems: [
        {
          plan: {
            appRecurringPricingDetails: {
              price: {
                amount: plan.priceUsdMonthly,
                currencyCode: 'USD',
              },
              interval: 'EVERY_30_DAYS',
            },
          },
        },
      ],
    },
  };
}

export interface CreateSubscriptionResult {
  mode: 'SHOPIFY_GRAPHQL' | 'LOCAL_SIMULATION';
  confirmationUrl: string;
  subscriptionId: string;
  status: string;
  graphqlPayload: GraphQLBillingPayload;
}

export async function createShopifySubscription(params: {
  shop: ShopSettings;
  planTier: Exclude<PlanTier, 'free'>;
  appUrl: string;
  apiVersion: string;
  fetchFn?: typeof fetch;
}): Promise<CreateSubscriptionResult> {
  const normalizedDomain = normalizeShopifyShopDomain(params.shop.shopDomain);
  if (!normalizedDomain) {
    throw new Error(
      `Invalid Shopify shop domain "${params.shop.shopDomain}" — must match *.myshopify.com`,
    );
  }

  const returnUrl = `${params.appUrl}/api/billing/callback?shop=${encodeURIComponent(normalizedDomain)}&plan=${params.planTier}`;
  const graphqlPayload = buildShopifySubscriptionMutation({
    planTier: params.planTier,
    returnUrl,
    isTest: params.shop.isDevStore,
  });

  if (!params.shop.accessToken) {
    if (!params.shop.isDevStore) {
      throw new BillingAccessTokenRequiredError();
    }
    const simId = `gid://shopify/AppSubscription/local-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    return {
      mode: 'LOCAL_SIMULATION',
      confirmationUrl: `${returnUrl}&charge_id=${encodeURIComponent(simId)}`,
      subscriptionId: simId,
      status: 'PENDING',
      graphqlPayload,
    };
  }

  const fetchImpl = params.fetchFn ?? fetch;
  const endpoint = `https://${normalizedDomain}/admin/api/${params.apiVersion}/graphql.json`;
  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': params.shop.accessToken,
    },
    body: JSON.stringify(graphqlPayload),
  });

  if (!resp.ok) {
    throw new Error(`Shopify GraphQL Billing API HTTP ${resp.status}`);
  }

  const json = (await resp.json()) as {
    data?: {
      appSubscriptionCreate?: {
        userErrors?: Array<{ field?: string[]; message: string }>;
        confirmationUrl?: string;
        appSubscription?: { id: string; status: string };
      };
    };
    errors?: Array<{ message: string }>;
  };

  if (json.errors && json.errors.length > 0) {
    throw new Error(
      `Shopify GraphQL error: ${json.errors.map((e) => e.message).join('; ')}`,
    );
  }

  const created = json.data?.appSubscriptionCreate;
  if (created?.userErrors && created.userErrors.length > 0) {
    throw new Error(
      `Shopify Billing userErrors: ${created.userErrors.map((e) => e.message).join('; ')}`,
    );
  }
  if (!created?.confirmationUrl || !created.appSubscription?.id) {
    throw new Error('Shopify Billing API returned incomplete subscription payload');
  }

  return {
    mode: 'SHOPIFY_GRAPHQL',
    confirmationUrl: created.confirmationUrl,
    subscriptionId: created.appSubscription.id,
    status: created.appSubscription.status,
    graphqlPayload,
  };
}

/**
 * Official Shopify Admin GraphQL query to verify an AppSubscription is truly ACTIVE before activating a paid tier.
 */
export const APP_SUBSCRIPTION_STATUS_QUERY = `
query AppSubscriptionStatus($id: ID!) {
  node(id: $id) {
    ... on AppSubscription {
      id
      name
      status
      test
    }
  }
}
`.trim();

export interface VerifySubscriptionResult {
  verified: boolean;
  mode: 'SHOPIFY_GRAPHQL' | 'LOCAL_SIMULATION';
  status: string;
  reason?: string;
}

/**
 * Verifies with Shopify Admin GraphQL that `subscriptionId` is `ACTIVE` before upgrading a shop's plan.
 * Prevents self-upgrade bypass via premature or declined `/api/billing/callback` invocations.
 */
export async function verifyShopifySubscriptionActive(params: {
  shop: ShopSettings;
  subscriptionId: string;
  apiVersion: string;
  fetchFn?: typeof fetch;
}): Promise<VerifySubscriptionResult> {
  const normalizedDomain = normalizeShopifyShopDomain(params.shop.shopDomain);
  if (!normalizedDomain) {
    return {
      verified: false,
      mode: 'SHOPIFY_GRAPHQL',
      status: 'INVALID_DOMAIN',
      reason: 'Invalid Shopify shop domain.',
    };
  }

  if (!params.shop.accessToken) {
    if (
      params.shop.isDevStore &&
      params.subscriptionId.startsWith('gid://shopify/AppSubscription/local-')
    ) {
      return {
        verified: true,
        mode: 'LOCAL_SIMULATION',
        status: 'ACTIVE',
      };
    }
    return {
      verified: false,
      mode: 'SHOPIFY_GRAPHQL',
      status: 'TOKEN_REQUIRED',
      reason:
        'Production store billing verification requires a live Shopify Admin access token.',
    };
  }

  const fetchImpl = params.fetchFn ?? fetch;
  const endpoint = `https://${normalizedDomain}/admin/api/${params.apiVersion}/graphql.json`;

  let resp: Response;
  try {
    resp = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': params.shop.accessToken,
      },
      body: JSON.stringify({
        query: APP_SUBSCRIPTION_STATUS_QUERY,
        variables: { id: params.subscriptionId },
      }),
    });
  } catch (err) {
    return {
      verified: false,
      mode: 'SHOPIFY_GRAPHQL',
      status: 'NETWORK_ERROR',
      reason: `Failed to verify subscription with Shopify Billing API: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!resp.ok) {
    return {
      verified: false,
      mode: 'SHOPIFY_GRAPHQL',
      status: `HTTP_${resp.status}`,
      reason: `Shopify Billing verification returned HTTP ${resp.status}.`,
    };
  }

  const json = (await resp.json()) as {
    data?: {
      node?: {
        id?: string;
        name?: string;
        status?: string;
        test?: boolean;
      } | null;
    };
    errors?: Array<{ message: string }>;
  };

  if (json.errors && json.errors.length > 0) {
    return {
      verified: false,
      mode: 'SHOPIFY_GRAPHQL',
      status: 'GRAPHQL_ERROR',
      reason: json.errors.map((e) => e.message).join('; '),
    };
  }

  const node = json.data?.node;
  const remoteStatus = (node?.status ?? 'NOT_FOUND').toUpperCase();
  if (!node || node.id !== params.subscriptionId || remoteStatus !== 'ACTIVE') {
    return {
      verified: false,
      mode: 'SHOPIFY_GRAPHQL',
      status: remoteStatus,
      reason: `Shopify AppSubscription ${params.subscriptionId} is not ACTIVE (status: ${remoteStatus}).`,
    };
  }

  return {
    verified: true,
    mode: 'SHOPIFY_GRAPHQL',
    status: 'ACTIVE',
  };
}
