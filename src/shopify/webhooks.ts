import type {
  ShopifyFulfillmentWebhookPayload,
  ShopifyOrderWebhookPayload,
  ShopifyReturnRequestWebhookPayload,
} from '../types/return.js';
import {
  QuotaExceededError,
  ReturnEligibilityError,
  type RmaLedger,
} from '../core/rma-ledger.js';
import { checkRmaQuota } from './billing.js';

export interface WebhookOutcome {
  ok: boolean;
  topic: string;
  action: string;
  details?: Record<string, unknown>;
}

export class ShopifyWebhookProcessor {
  constructor(private readonly ledger: RmaLedger) {}

  async handleWebhook(
    topic: string,
    shopDomain: string,
    payload: unknown,
  ): Promise<WebhookOutcome> {
    const normalizedTopic = topic.trim().toLowerCase();

    switch (normalizedTopic) {
      case 'orders/create':
        return this.handleOrderCreate(
          shopDomain,
          payload as ShopifyOrderWebhookPayload,
        );
      case 'fulfillments/update':
        return this.handleFulfillmentUpdate(
          shopDomain,
          payload as ShopifyFulfillmentWebhookPayload,
        );
      case 'returns/request':
        return this.handleReturnRequest(
          shopDomain,
          payload as ShopifyReturnRequestWebhookPayload,
        );
      case 'app/uninstalled':
        this.ledger.markShopUninstalled(shopDomain);
        return {
          ok: true,
          topic: normalizedTopic,
          action: 'SHOP_UNINSTALLED',
          details: { shopDomain },
        };
      case 'customers/data_request': {
        const body = (payload ?? {}) as {
          customer?: { id?: string | number; email?: string };
          orders_requested?: Array<string | number>;
        };
        const summary = this.ledger.handleCustomerDataRequest({
          shopDomain,
          customerId:
            body.customer?.id !== undefined
              ? String(body.customer.id)
              : undefined,
          customerEmail: body.customer?.email,
          ordersRequested: body.orders_requested,
        });
        return {
          ok: true,
          topic: normalizedTopic,
          action: 'GDPR_DATA_REQUEST_FULFILLED',
          details: summary,
        };
      }
      case 'customers/redact': {
        const body = (payload ?? {}) as {
          customer?: { id?: string | number; email?: string };
          orders_to_redact?: Array<string | number>;
        };
        const summary = this.ledger.handleCustomerRedact({
          shopDomain,
          customerId:
            body.customer?.id !== undefined
              ? String(body.customer.id)
              : undefined,
          customerEmail: body.customer?.email,
          ordersToRedact: body.orders_to_redact,
        });
        return {
          ok: true,
          topic: normalizedTopic,
          action: 'GDPR_CUSTOMER_REDACTED',
          details: summary,
        };
      }
      case 'shop/redact': {
        const summary = this.ledger.handleShopRedact(shopDomain);
        return {
          ok: true,
          topic: normalizedTopic,
          action: 'GDPR_SHOP_REDACTED',
          details: summary,
        };
      }
      default:
        return {
          ok: true,
          topic: normalizedTopic,
          action: 'IGNORED_TOPIC',
          details: {
            message: `Unhandled webhook topic "${normalizedTopic}" acknowledged`,
          },
        };
    }
  }

  private handleOrderCreate(
    shopDomain: string,
    payload: ShopifyOrderWebhookPayload,
  ): WebhookOutcome {
    if (!payload || payload.id === undefined || payload.id === null) {
      return {
        ok: false,
        topic: 'orders/create',
        action: 'INVALID_PAYLOAD',
        details: { reason: 'Missing required order id' },
      };
    }
    const order = this.ledger.upsertShopifyOrder(shopDomain, payload);
    const shop = this.ledger.ensureShop(shopDomain);
    const used = this.ledger.getMonthlyRmaCount(shopDomain);
    const quota = checkRmaQuota(shop, used);

    return {
      ok: true,
      topic: 'orders/create',
      action: 'ORDER_SYNCED',
      details: {
        orderId: order.id,
        shopifyOrderId: order.shopifyOrderId,
        orderName: order.orderName,
        lineItemCount: order.lineItems.length,
        deliveredAt: order.deliveredAt,
        quotaStatus: quota.allowed ? 'OK' : 'QUOTA_EXCEEDED',
      },
    };
  }

  private handleFulfillmentUpdate(
    shopDomain: string,
    payload: ShopifyFulfillmentWebhookPayload,
  ): WebhookOutcome {
    if (!payload || payload.order_id === undefined || payload.order_id === null) {
      return {
        ok: false,
        topic: 'fulfillments/update',
        action: 'INVALID_PAYLOAD',
        details: { reason: 'Missing required order_id' },
      };
    }
    const result = this.ledger.applyFulfillmentUpdate(shopDomain, payload);
    return {
      ok: true,
      topic: 'fulfillments/update',
      action: result.updated ? 'FULFILLMENT_DELIVERY_UPDATED' : 'FULFILLMENT_SKIPPED',
      details: {
        shopifyOrderId: String(payload.order_id),
        shipmentStatus: payload.shipment_status ?? null,
        deliveredAt: result.deliveredAt ?? null,
        ...(result.reason ? { reason: result.reason } : {}),
      },
    };
  }

  private handleReturnRequest(
    shopDomain: string,
    payload: ShopifyReturnRequestWebhookPayload,
  ): WebhookOutcome {
    if (!payload || payload.order_id === undefined || payload.order_id === null) {
      return {
        ok: false,
        topic: 'returns/request',
        action: 'INVALID_PAYLOAD',
        details: { reason: 'Missing required order_id' },
      };
    }
    const order = this.ledger.getOrderByShopifyId(
      shopDomain,
      String(payload.order_id),
    );
    if (!order) {
      return {
        ok: true,
        topic: 'returns/request',
        action: 'ORDER_NOT_SYNCED_SKIPPED',
        details: { shopifyOrderId: String(payload.order_id) },
      };
    }

    const items = (payload.return_line_items ?? []).map((li) => ({
      lineItemId: String(li.line_item_id),
      quantity:
        typeof li.quantity === 'number' && Number.isFinite(li.quantity)
          ? Math.trunc(li.quantity)
          : 0,
      ...(li.exchange_variant_id
        ? { exchangeVariantId: li.exchange_variant_id }
        : {}),
    }));

    try {
      const rma = this.ledger.createRmaAtomic({
        shopDomain,
        orderId: order.id,
        items,
        resolutionType: payload.resolution_type ?? 'STORE_CREDIT',
        reason: payload.reason ?? 'OTHER',
        customerNote: payload.customer_note,
        actor: 'shopify_webhook',
      });
      return {
        ok: true,
        topic: 'returns/request',
        action: 'RMA_CREATED',
        details: {
          rmaId: rma.id,
          rmaNumber: rma.rmaNumber,
          resolutionType: rma.resolutionType,
        },
      };
    } catch (err) {
      if (err instanceof QuotaExceededError) {
        // Webhook handler NEVER causes HTTP 402; HTTP layer always responds 200 to Shopify
        return {
          ok: false,
          topic: 'returns/request',
          action: 'QUOTA_EXCEEDED',
          details: {
            reason: err.message,
            usedRmasThisMonth: err.used,
            monthlyRmaLimit: err.limit,
          },
        };
      }
      if (err instanceof ReturnEligibilityError) {
        return {
          ok: false,
          topic: 'returns/request',
          action: 'RMA_INELIGIBLE',
          details: {
            code: err.code,
            reason: err.message,
            denials: err.denials,
          },
        };
      }
      throw err;
    }
  }
}
