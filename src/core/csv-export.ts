import type { RmaRecord } from '../types/return.js';
import { centsToDecimal } from './money.js';

/**
 * Neutralizes CSV / Spreadsheet Formula Injection (CWE-1236) against Excel, LibreOffice Calc & Google Sheets.
 * Prefixes any value beginning with `=`, `+`, `-`, `@`, `\t`, or `\r` (including whitespace-obfuscated variants)
 * with a single quote (`'`), and strips raw CR/LF newlines to prevent row injection.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  const raw = String(value);
  // Check raw leading dangerous chars (including tab/CR/LF or spaces before formula triggers)
  const needsNeutralization = /^[\t\r\n]|^[\x00-\x20]*[=+\-@]/.test(raw);
  // Collapse embedded CR/LF to spaces so single records can never split rows
  const flat = raw.replace(/\r\n|\r|\n/g, ' ');
  const neutralized = needsNeutralization ? `'${flat}` : flat;

  if (/[",\t\r\n]/.test(neutralized) || neutralized.startsWith("'")) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

/**
 * Strictly sanitizes Content-Disposition download filenames against header injection & path traversal.
 */
export function sanitizeDownloadFilename(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.{2,}/g, '_');
  return cleaned.length > 0 ? cleaned.slice(0, 128) : 'fairreturn-export.csv';
}

export interface CsvExportResult {
  filename: string;
  rowCount: number;
  csv: string;
}

/**
 * Exports RMA and Revenue Retention records to RFC 4180 CSV with full formula injection protection.
 * Uses separate non-negative `amount_to_collect` and `refund_amount` columns so no legitimate numeric field
 * starts with `-`.
 */
export function generateReturnsCsv(
  shopDomain: string,
  rmas: RmaRecord[],
): CsvExportResult {
  const headers = [
    'rma_number',
    'created_at',
    'status',
    'order_name',
    'customer_name',
    'customer_email',
    'resolution_type',
    'reason',
    'items_summary',
    'total_qty',
    'currency',
    'merchandise_subtotal',
    'restocking_fee',
    'bonus_store_credit',
    'store_credit_total',
    'amount_to_collect',
    'refund_amount',
    'retained_revenue',
    'upsell_revenue',
    'keep_the_item',
    'tracking_number',
    'carrier',
    'customer_note',
  ];

  const rows: string[] = [headers.map((h) => sanitizeCsvCell(h)).join(',')];

  for (const rma of rmas) {
    const itemsSummary = rma.items
      .map((it) => {
        const base = `${it.quantity}x ${it.title}${it.variantTitle ? ` (${it.variantTitle})` : ''}`;
        return it.exchangeVariantTitle
          ? `${base} -> ${it.exchangeVariantTitle}`
          : base;
      })
      .join(' | ');
    const totalQty = rma.items.reduce((sum, it) => sum + it.quantity, 0);

    const cols = [
      rma.rmaNumber,
      rma.createdAt,
      rma.status,
      rma.orderName,
      rma.customerName,
      rma.customerEmail,
      rma.resolutionType,
      rma.reason,
      itemsSummary,
      totalQty,
      rma.currency,
      centsToDecimal(rma.merchandiseSubtotalCents),
      centsToDecimal(rma.restockingFeeCents),
      centsToDecimal(rma.bonusCreditCents),
      centsToDecimal(rma.storeCreditTotalCents),
      centsToDecimal(rma.amountToCollectCents),
      centsToDecimal(rma.refundAmountCents),
      centsToDecimal(rma.retainedRevenueCents),
      centsToDecimal(rma.upsellRevenueCents),
      rma.keepTheItem ? 'YES' : 'NO',
      rma.trackingNumber ?? '',
      rma.carrier ?? '',
      rma.customerNote ?? '',
    ];

    rows.push(cols.map((c) => sanitizeCsvCell(c)).join(','));
  }

  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = sanitizeDownloadFilename(
    `fairreturn_${shopDomain}_returns_${dateTag}.csv`,
  );

  return {
    filename,
    rowCount: rmas.length,
    csv: `${rows.join('\r\n')}\r\n`,
  };
}
