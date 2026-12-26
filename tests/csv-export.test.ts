import { describe, expect, it } from 'vitest';
import {
  generateReturnsCsv,
  sanitizeCsvCell,
  sanitizeDownloadFilename,
} from '../src/core/csv-export.js';
import type { RmaRecord } from '../src/types/return.js';

describe('CSV Export Formula Injection & Content-Disposition Sanitization', () => {
  it('neutralizes all spreadsheet formula triggers (= + - @ \\t \\r and whitespace-obfuscated forms)', () => {
    const payloads = [
      "=CMD|' /C calc'!A0",
      '+1+1',
      '-2+3',
      '@SUM(1+1)',
      '\t=HYPERLINK("https://evil.example","Click")',
      '\r=1+1',
      '   =1+1',
      '  +cmd|/C calc',
    ];

    for (const p of payloads) {
      const sanitized = sanitizeCsvCell(p);
      // Must be quoted and begin with single-quote neutralization right after opening quote
      expect(sanitized.startsWith('"\'')).toBe(true);
      expect(sanitized.endsWith('"')).toBe(true);
      // Must contain zero raw CR/LF inside a single cell
      expect(sanitized).not.toMatch(/[\r\n]/);
    }

    // Normal safe strings remain clean
    expect(sanitizeCsvCell('RMA-2026-00001')).toBe('RMA-2026-00001');
    expect(sanitizeCsvCell('120.00')).toBe('120.00');
  });

  it('sanitizes full exported RMA rows containing hostile customer inputs', () => {
    const maliciousRma: RmaRecord = {
      id: 'rma-1',
      rmaNumber: 'RMA-2026-00001',
      shopDomain: 'demo.myshopify.com',
      orderId: 'o-1',
      shopifyOrderId: '1001',
      orderName: '#1001',
      customerId: 'c-1',
      customerEmail: 'attacker@buyer.invalid',
      customerName: '=HYPERLINK("https://evil.test","PWN")',
      currency: 'USD',
      status: 'REQUESTED',
      resolutionType: 'STORE_CREDIT',
      reason: 'OTHER',
      customerNote: '\t@SUM(1+1)\r\n=1+1',
      merchandiseSubtotalCents: 10000,
      restockingFeeCents: 0,
      bonusCreditCents: 1000,
      storeCreditTotalCents: 11000,
      exchangeTargetSubtotalCents: 0,
      exchangePriceDiffCents: 0,
      amountToCollectCents: 0,
      refundAmountCents: 0,
      retainedRevenueCents: 10000,
      upsellRevenueCents: 0,
      keepTheItem: false,
      trackingNumber: '+1234567890',
      carrier: '-UPS',
      items: [
        {
          id: 'ri-1',
          rmaId: 'rma-1',
          orderLineItemId: 'oli-1',
          shopifyLineItemId: '501',
          title: 'Hoodie',
          variantTitle: 'M',
          sku: 'HD-M',
          quantity: 1,
          unitNetPriceCents: 10000,
          lineSubtotalCents: 10000,
          exchangeVariantId: null,
          exchangeVariantTitle: null,
          exchangeUnitPriceCents: null,
        },
      ],
      createdAt: '2026-12-26T00:00:00Z',
      updatedAt: '2026-12-26T00:00:00Z',
      resolvedAt: null,
    };

    const result = generateReturnsCsv('demo.myshopify.com', [maliciousRma]);
    const lines = result.csv.trim().split('\r\n');
    expect(lines.length).toBe(2); // Header + strictly 1 data row (no CRLF row split!)
    expect(lines[1]).toContain('"\'=HYPERLINK(""https://evil.test"",""PWN"")"');
    expect(lines[1]).toContain('"\'+1234567890"');
    expect(lines[1]).toContain('"\'-UPS"');
    expect(lines[1]).toContain('"\'\t@SUM(1+1) =1+1"');
  });

  it('strictly sanitizes Content-Disposition download filenames against header injection & traversal', () => {
    const evil = 'report"; filename="evil.exe\r\nX-Injected: 1/../../etc/passwd.csv';
    const safe = sanitizeDownloadFilename(evil);
    expect(safe).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(safe).not.toContain('..');
    expect(safe).not.toContain('\r');
    expect(safe).not.toContain('\n');
    expect(safe).not.toContain('"');
    expect(safe).not.toContain(';');
  });
});
