import type { ShopSettings } from '../../types/return.js';
import { escapeHtml, safeJsonForScript, sanitizeHexColor } from './html-escape.js';

/**
 * Buyer Self-Service Return Portal (`/portal` & Shopify App Proxy `/apps/returns`).
 * - 100% HTML-escaped server rendering + safe DOM API client rendering (zero raw HTML sinks)
 * - ZERO inline event handlers (`onclick`, `onchange`, `onsubmit`) and ZERO inline `style=` attributes
 * - Highlights "+X% Bonus Store Credit" and "Free Size Exchange" to maximize merchant revenue retention
 */
export function renderBuyerPortalHtml(shop: ShopSettings): string {
  const safeBrand = escapeHtml(shop.brandName);
  const safeShop = escapeHtml(shop.shopDomain);
  const safeSupport = escapeHtml(shop.supportEmail);
  const accent = sanitizeHexColor(shop.portalAccentColor, '#008060');
  const bonusPct = Math.max(0, Math.min(100, shop.policy.bonusStoreCreditPercent));

  const bootConfig = safeJsonForScript({
    shopDomain: shop.shopDomain,
    brandName: shop.brandName,
    supportEmail: shop.supportEmail,
    bonusStoreCreditPercent: bonusPct,
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Returns &amp; Instant Exchanges — ${safeBrand}</title>
  <style>
    :root {
      --fr-bg: #f6f7f9;
      --fr-surface: #ffffff;
      --fr-border: #dfe3e8;
      --fr-text: #1c2024;
      --fr-muted: #5c6570;
      --fr-accent: ${accent};
      --fr-accent-soft: #e6f5f0;
      --fr-warn-bg: #fff5e6;
      --fr-warn-text: #7a4700;
      --fr-err-bg: #feeceb;
      --fr-err-text: #9b1c1c;
      --fr-radius: 14px;
      --fr-shadow: 0 2px 12px rgba(16, 24, 40, 0.06);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--fr-bg);
      color: var(--fr-text);
      line-height: 1.5;
    }
    .portal-header {
      background: #14171a;
      color: #fff;
      padding: 16px 24px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
    }
    .portal-store { font-size: 12px; color: #c3cad2; }
    .portal-brand {
      font-size: 17px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .portal-badge {
      background: var(--fr-accent);
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      padding: 3px 9px;
      border-radius: 999px;
    }
    .portal-wrap {
      max-width: 880px;
      margin: 28px auto 64px;
      padding: 0 18px;
    }
    .card {
      background: var(--fr-surface);
      border: 1px solid var(--fr-border);
      border-radius: var(--fr-radius);
      padding: 24px;
      box-shadow: var(--fr-shadow);
      margin-bottom: 18px;
    }
    h1 { margin: 0 0 6px; font-size: 24px; letter-spacing: -0.02em; }
    h2 { margin: 0 0 12px; font-size: 18px; }
    .subtitle { margin: 0 0 20px; color: var(--fr-muted); font-size: 14px; }
    .promo-banner {
      background: var(--fr-accent-soft);
      border: 1px solid var(--fr-accent);
      color: #0b4635;
      border-radius: 10px;
      padding: 12px 16px;
      margin-bottom: 18px;
      font-size: 14px;
      font-weight: 600;
    }
    .form-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 14px;
    }
    .mt-14 { margin-top: 14px; }
    .mt-16 { margin-top: 16px; }
    .mt-18 { margin-top: 18px; }
    .mt-20 { margin-top: 20px; }
    .mb-8 { margin-bottom: 8px; }
    .row-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .order-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
      margin-bottom: 12px;
    }
    .order-heading { margin: 0; }
    .meta-muted { font-size: 13px; color: var(--fr-muted); }
    .meta-sm-muted { font-size: 12px; color: var(--fr-muted); }
    .confirm-heading { font-size: 22px; }
    label {
      display: block;
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 5px;
    }
    input[type="text"], input[type="email"], select, textarea {
      width: 100%;
      padding: 10px 12px;
      border: 1px solid #c9cfd6;
      border-radius: 9px;
      font-size: 14px;
      font-family: inherit;
      background: #fff;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      border: none;
      border-radius: 9px;
      padding: 11px 18px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-primary { background: var(--fr-accent); color: #fff; }
    .btn-secondary { background: #eef1f4; color: var(--fr-text); }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .alert {
      padding: 12px 14px;
      border-radius: 10px;
      margin-top: 14px;
      font-size: 13px;
    }
    .alert-error { background: var(--fr-err-bg); color: var(--fr-err-text); border: 1px solid #f7c4c0; }
    .alert-info { background: var(--fr-accent-soft); color: #0c5132; border: 1px solid #a7dfc9; }
    .hidden { display: none; }
    .item-row {
      border: 1px solid var(--fr-border);
      border-radius: 11px;
      padding: 14px 16px;
      margin-bottom: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .item-row.ineligible { background: #fafafa; opacity: 0.85; }
    .item-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      flex-wrap: wrap;
    }
    .item-label {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      cursor: pointer;
      margin: 0;
    }
    .item-check { margin-top: 4px; }
    .denial-msg { font-size: 12px; color: var(--fr-err-text); }
    .existing-heading { margin: 0 0 8px; font-size: 14px; }
    .existing-row {
      font-size: 13px;
      padding: 8px 10px;
      border: 1px solid var(--fr-border);
      border-radius: 8px;
      margin-bottom: 6px;
    }
    .tag {
      display: inline-block;
      font-size: 11px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 999px;
      margin-right: 6px;
    }
    .tag-ok { background: #d5f5e8; color: #0c5132; }
    .tag-no { background: var(--fr-err-bg); color: var(--fr-err-text); }
    .tag-warn { background: var(--fr-warn-bg); color: var(--fr-warn-text); }
    .res-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
      gap: 14px;
      margin: 16px 0;
    }
    .res-card {
      border: 2px solid var(--fr-border);
      border-radius: 12px;
      padding: 16px;
      cursor: pointer;
      background: #fff;
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
      text-align: left;
      width: 100%;
    }
    .res-card.selected {
      border-color: var(--fr-accent);
      box-shadow: 0 0 0 3px rgba(0, 128, 96, 0.14);
    }
    .res-card.recommended { background: #f3fbf7; }
    .res-card:disabled { opacity: 0.55; cursor: not-allowed; }
    .res-pill {
      display: inline-block;
      font-size: 11px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--fr-accent);
      color: #fff;
      margin-bottom: 8px;
    }
    .res-pill.alt { background: #1d4ed8; }
    .res-pill.neutral { background: #6b7280; }
    .res-title { font-weight: 700; font-size: 15px; }
    .res-amount {
      font-size: 22px;
      font-weight: 800;
      margin: 6px 0;
    }
    .res-detail { font-size: 12px; color: var(--fr-muted); }
    .footer-note {
      text-align: center;
      color: var(--fr-muted);
      font-size: 12px;
      margin-top: 24px;
    }
    .footer-note a { color: var(--fr-accent); text-decoration: none; font-weight: 600; }
  </style>
</head>
<body>
  <header class="portal-header">
    <div class="portal-brand">
      <span>${safeBrand}</span>
      <span class="portal-badge">Self-Service Returns</span>
    </div>
    <div class="portal-store">Store: ${safeShop}</div>
  </header>

  <main class="portal-wrap">
    <section id="step-lookup" class="card">
      <h1>Start a Return or Free Size Exchange</h1>
      <p class="subtitle">Return windows start from your actual delivery date. Enter your order number and email to view eligible items.</p>
      <div class="promo-banner">
        Instant Perks: Choose <strong>+${bonusPct}% Bonus Store Credit</strong> or <strong>Free Instant Size Exchange</strong> with $0 restocking fee.
      </div>
      <form id="lookup-form">
        <div class="form-grid">
          <div>
            <label for="orderNumber">Order Number</label>
            <input id="orderNumber" name="orderNumber" type="text" placeholder="#1001" required autocomplete="off" />
          </div>
          <div>
            <label for="buyerEmail">Email Address</label>
            <input id="buyerEmail" name="buyerEmail" type="email" placeholder="alex@atelier-demo.example" required autocomplete="email" />
          </div>
        </div>
        <div class="row-actions mt-16">
          <button id="lookup-submit-btn" type="submit" class="btn btn-primary">Find My Order</button>
          <span class="meta-sm-muted">Need help? Contact ${safeSupport}</span>
        </div>
      </form>
      <div id="lookup-error" class="alert alert-error hidden" role="alert"></div>
    </section>

    <section id="step-items" class="card hidden">
      <div class="order-bar">
        <div>
          <h2 id="order-heading" class="order-heading">Order</h2>
          <div id="order-delivery-meta" class="meta-muted"></div>
        </div>
        <button id="btn-change-order" type="button" class="btn btn-secondary">Look Up Another Order</button>
      </div>

      <div id="items-container"></div>

      <div class="form-grid mt-14">
        <div>
          <label for="returnReason">Return / Exchange Reason</label>
          <select id="returnReason">
            <option value="SIZE_TOO_SMALL">Size too small</option>
            <option value="SIZE_TOO_LARGE">Size too large</option>
            <option value="STYLE_NOT_AS_EXPECTED">Style / color not as expected</option>
            <option value="CHANGED_MIND">Changed mind</option>
            <option value="DAMAGED">Arrived damaged</option>
            <option value="DEFECTIVE">Item defective</option>
            <option value="WRONG_ITEM">Received wrong item</option>
            <option value="OTHER">Other</option>
          </select>
        </div>
        <div>
          <label for="customerNote">Optional Note</label>
          <input id="customerNote" type="text" maxlength="500" placeholder="Add fit or condition details..." />
        </div>
      </div>

      <div id="quote-section" class="hidden mt-20">
        <h2>Choose How You Want Your Value Back</h2>
        <div id="resolution-cards" class="res-grid"></div>
        <div class="row-actions">
          <button id="btn-submit-rma" type="button" class="btn btn-primary">Submit Return Request</button>
          <span id="submit-status" class="meta-muted"></span>
        </div>
      </div>
      <div id="portal-action-error" class="alert alert-error hidden" role="alert"></div>
      <div id="existing-rmas-box" class="hidden mt-18"></div>
    </section>

    <section id="step-confirmation" class="card hidden">
      <div class="tag tag-ok mb-8">Return Request Confirmed</div>
      <h2 id="confirm-rma-number" class="confirm-heading">RMA</h2>
      <p id="confirm-summary" class="subtitle"></p>
      <div id="confirm-details" class="alert alert-info"></div>
      <div class="mt-16">
        <button id="btn-start-another" type="button" class="btn btn-secondary">Back to Order</button>
      </div>
    </section>

    <div class="footer-note">
      Powered by <strong>FairReturn</strong> · Delivery-Date Return Portal · <a href="/">Merchant Admin</a>
    </div>
  </main>

  <script>
    (function () {
      const BOOT = ${bootConfig};
      const state = {
        orderNumber: '',
        email: '',
        order: null,
        selectedItems: {},
        selectedResolution: 'STORE_CREDIT',
        lastComparison: null,
      };

      function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
      }

      function fmtMoney(cents, currency) {
        const val = (Number(cents || 0) / 100).toFixed(2);
        const cur = (currency || 'USD').toUpperCase();
        const sym = cur === 'USD' ? '$' : cur === 'EUR' ? '€' : cur === 'GBP' ? '£' : cur + ' ';
        return val.startsWith('-') ? '-' + sym + val.slice(1) : sym + val;
      }

      const lookupForm = document.getElementById('lookup-form');
      const lookupErr = document.getElementById('lookup-error');
      const stepLookup = document.getElementById('step-lookup');
      const stepItems = document.getElementById('step-items');
      const stepConfirm = document.getElementById('step-confirmation');
      const itemsContainer = document.getElementById('items-container');
      const quoteSection = document.getElementById('quote-section');
      const resolutionCards = document.getElementById('resolution-cards');
      const actionErr = document.getElementById('portal-action-error');
      const reasonEl = document.getElementById('returnReason');

      function showError(node, msg) {
        node.textContent = msg;
        node.classList.remove('hidden');
      }
      function hideError(node) {
        node.textContent = '';
        node.classList.add('hidden');
      }

      async function performLookup(orderNumber, email) {
        hideError(lookupErr);
        hideError(actionErr);
        const resp = await fetch('/api/portal/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            shop: BOOT.shopDomain,
            orderNumber,
            email,
          }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          showError(lookupErr, data.error || 'Unable to find matching order.');
          return;
        }
        state.orderNumber = orderNumber;
        state.email = email;
        state.order = data.order;
        state.selectedItems = {};
        state.lastComparison = null;
        renderOrderStep();
      }

      function renderOrderStep() {
        const o = state.order;
        stepLookup.classList.add('hidden');
        stepConfirm.classList.add('hidden');
        stepItems.classList.remove('hidden');

        document.getElementById('order-heading').textContent = 'Order ' + o.orderName;
        const deliveryText = o.deliveredAt
          ? 'Delivered ' + o.deliveredAt.slice(0, 10) + ' · ' + o.policySummary.defaultWindowDays + '-day delivery return window'
          : 'Placed ' + o.createdAt.slice(0, 10) + ' · Awaiting carrier delivery timestamp';
        document.getElementById('order-delivery-meta').textContent = deliveryText;

        const rowNodes = o.items.map((item) => {
          const elig = item.eligibility;
          const row = el('div', 'item-row' + (elig.eligible ? '' : ' ineligible'));
          const head = el('div', 'item-head');

          const lbl = el('label', 'item-label');
          const checkbox = el('input', 'js-item-check item-check');
          checkbox.type = 'checkbox';
          checkbox.setAttribute('data-line-id', String(item.lineItemId));
          if (!elig.eligible) checkbox.disabled = true;
          lbl.appendChild(checkbox);

          const infoSpan = el('span');
          infoSpan.appendChild(el('strong', '', item.title));
          if (item.variantTitle) {
            infoSpan.appendChild(document.createTextNode(' · '));
            infoSpan.appendChild(el('span', 'meta-sm-muted', item.variantTitle));
          }
          infoSpan.appendChild(
            el(
              'div',
              'meta-sm-muted',
              fmtMoney(item.netUnitPriceCents, o.currency) +
                ' each · Returnable: ' +
                elig.returnableQuantity +
                ' of ' +
                elig.quantityFulfilled +
                ' fulfilled',
            ),
          );
          lbl.appendChild(infoSpan);
          head.appendChild(lbl);

          const badgesWrap = el('div');
          if (elig.eligible) {
            badgesWrap.appendChild(
              el(
                'span',
                'tag tag-ok',
                'Eligible · ' + elig.daysRemaining + 'd left (until ' + elig.deadlineDateUtc + ')',
              ),
            );
          } else {
            elig.denials.forEach((d) => {
              badgesWrap.appendChild(el('span', 'tag tag-no', String(d.code || '').replace(/_/g, ' ')));
            });
          }
          head.appendChild(badgesWrap);
          row.appendChild(head);

          if (!elig.eligible) {
            row.appendChild(
              el('div', 'denial-msg', elig.denials.map((d) => d.message).join(' ')),
            );
          } else {
            const controls = el('div', 'form-grid');

            const qtyCol = el('div');
            qtyCol.appendChild(el('label', '', 'Return Quantity'));
            const qtySel = el('select', 'js-item-qty');
            qtySel.setAttribute('data-line-id', String(item.lineItemId));
            for (let q = 1; q <= elig.returnableQuantity; q++) {
              const opt = el('option', '', 'Qty: ' + q);
              opt.value = String(q);
              qtySel.appendChild(opt);
            }
            qtyCol.appendChild(qtySel);
            controls.appendChild(qtyCol);

            const varCol = el('div');
            varCol.appendChild(el('label', '', 'Instant Exchange Replacement'));
            const varSel = el('select', 'js-item-variant');
            varSel.setAttribute('data-line-id', String(item.lineItemId));
            const placeholderOpt = el('option', '', 'Select replacement size/variant (for Exchange)');
            placeholderOpt.value = '';
            varSel.appendChild(placeholderOpt);
            (item.exchangeVariants || []).forEach((v) => {
              const stockLabel = v.inventoryQuantity > 0 ? v.inventoryQuantity + ' in stock' : 'Out of stock';
              const opt = el(
                'option',
                '',
                v.title + ' — ' + fmtMoney(v.unitPriceCents, o.currency) + ' (' + stockLabel + ')',
              );
              opt.value = String(v.variantId);
              if (v.inventoryQuantity <= 0) opt.disabled = true;
              varSel.appendChild(opt);
            });
            varCol.appendChild(varSel);
            controls.appendChild(varCol);

            row.appendChild(controls);
          }

          return row;
        });
        itemsContainer.replaceChildren(...rowNodes);

        const existingBox = document.getElementById('existing-rmas-box');
        if (o.existingRmas && o.existingRmas.length > 0) {
          existingBox.classList.remove('hidden');
          const nodes = [el('h3', 'existing-heading', 'Previous Requests on This Order')];
          o.existingRmas.forEach((r) => {
            const row = el('div', 'existing-row');
            row.appendChild(el('strong', '', r.rmaNumber));
            row.appendChild(
              document.createTextNode(' · ' + r.status + ' · ' + String(r.resolutionType || '').replace(/_/g, ' ')),
            );
            nodes.push(row);
          });
          existingBox.replaceChildren(...nodes);
        } else {
          existingBox.classList.add('hidden');
          existingBox.replaceChildren();
        }

        quoteSection.classList.add('hidden');
      }

      function gatherSelectedItems() {
        const list = [];
        const checks = itemsContainer.querySelectorAll('.js-item-check:checked');
        checks.forEach((cb) => {
          const lineId = cb.getAttribute('data-line-id');
          const qtyEl = itemsContainer.querySelector('.js-item-qty[data-line-id="' + CSS.escape(lineId) + '"]');
          const varEl = itemsContainer.querySelector('.js-item-variant[data-line-id="' + CSS.escape(lineId) + '"]');
          const entry = {
            lineItemId: lineId,
            quantity: qtyEl ? Number(qtyEl.value) : 1,
          };
          if (varEl && varEl.value) {
            entry.exchangeVariantId = varEl.value;
          }
          list.push(entry);
        });
        return list;
      }

      async function refreshQuote() {
        hideError(actionErr);
        const items = gatherSelectedItems();
        if (items.length === 0) {
          quoteSection.classList.add('hidden');
          state.lastComparison = null;
          return;
        }
        const resp = await fetch('/api/portal/quote', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            shop: BOOT.shopDomain,
            orderNumber: state.orderNumber,
            email: state.email,
            items,
            reason: reasonEl.value,
          }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          showError(actionErr, data.error || 'Could not calculate return options.');
          quoteSection.classList.add('hidden');
          return;
        }
        state.lastComparison = data.comparison;
        if (!state.selectedResolution) {
          state.selectedResolution = data.comparison.recommendedResolution;
        }
        renderComparisonCards();
      }

      function renderComparisonCards() {
        const cmp = state.lastComparison;
        if (!cmp) return;
        quoteSection.classList.remove('hidden');
        const cur = cmp.currency;
        const sc = cmp.bonusStoreCredit;
        const ex = cmp.instantExchange;
        const rf = cmp.originalRefund;

        const cards = [
          {
            type: 'STORE_CREDIT',
            available: sc.available,
            recommended: true,
            pillClass: '',
            pill: sc.badgeText,
            title: 'Instant Bonus Store Credit',
            amount: fmtMoney(sc.totalStoreCreditCents, cur),
            detail:
              'Base ' + fmtMoney(sc.bonusEligibleBaseCents, cur) +
              ' + Bonus ' + fmtMoney(sc.bonusCreditCents, cur) +
              ' (' + sc.bonusPercent + '% extra · $0 restocking fee)',
          },
          {
            type: 'INSTANT_EXCHANGE',
            available: ex.available,
            recommended: false,
            pillClass: 'alt',
            pill: ex.badgeText,
            title: 'Instant Size / Variant Exchange',
            amount:
              ex.amountToCollectCents > 0
                ? 'Pay +' + fmtMoney(ex.amountToCollectCents, cur)
                : ex.amountToRefundCents > 0
                  ? 'Refund ' + fmtMoney(ex.amountToRefundCents, cur)
                  : 'Free ($0.00 diff)',
            detail: ex.allVariantsSelected
              ? 'Replacement total ' + fmtMoney(ex.exchangeTargetSubtotalCents, cur) + ' · Ships fast'
              : 'Select a replacement size/variant above to finalize exchange',
          },
          {
            type: 'ORIGINAL_REFUND',
            available: rf.available,
            recommended: false,
            pillClass: 'neutral',
            pill: rf.badgeText,
            title: 'Original Payment Refund',
            amount: fmtMoney(rf.netRefundCents, cur),
            detail:
              rf.restockingFeeCents > 0
                ? 'Merchandise ' + fmtMoney(rf.merchandiseSubtotalCents, cur) + ' minus ' + fmtMoney(rf.restockingFeeCents, cur) + ' restocking fee'
                : 'Full merchandise refund (3-7 business days)',
          },
        ];

        const btnNodes = cards.map((c) => {
          const classes = ['res-card', 'js-res-card'];
          if (state.selectedResolution === c.type) classes.push('selected');
          if (c.recommended) classes.push('recommended');
          const btn = el('button', classes.join(' '));
          btn.type = 'button';
          btn.setAttribute('data-resolution', c.type);
          if (!c.available) btn.disabled = true;

          btn.appendChild(el('span', 'res-pill' + (c.pillClass ? ' ' + c.pillClass : ''), c.pill));
          btn.appendChild(el('div', 'res-title', c.title));
          btn.appendChild(el('div', 'res-amount', c.amount));
          btn.appendChild(el('div', 'res-detail', c.detail));
          return btn;
        });

        resolutionCards.replaceChildren(...btnNodes);
      }

      lookupForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        const orderNumber = document.getElementById('orderNumber').value.trim();
        const email = document.getElementById('buyerEmail').value.trim();
        performLookup(orderNumber, email);
      });

      document.getElementById('btn-change-order').addEventListener('click', function () {
        stepItems.classList.add('hidden');
        stepConfirm.classList.add('hidden');
        stepLookup.classList.remove('hidden');
      });

      itemsContainer.addEventListener('change', function () {
        refreshQuote();
      });

      reasonEl.addEventListener('change', function () {
        refreshQuote();
      });

      resolutionCards.addEventListener('click', function (ev) {
        const btn = ev.target.closest('.js-res-card');
        if (!btn || btn.disabled) return;
        state.selectedResolution = btn.getAttribute('data-resolution');
        renderComparisonCards();
      });

      document.getElementById('btn-submit-rma').addEventListener('click', async function () {
        hideError(actionErr);
        const items = gatherSelectedItems();
        if (items.length === 0) {
          showError(actionErr, 'Select at least one eligible item.');
          return;
        }
        const statusEl = document.getElementById('submit-status');
        statusEl.textContent = 'Submitting...';
        const resp = await fetch('/api/portal/returns', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            shop: BOOT.shopDomain,
            orderNumber: state.orderNumber,
            email: state.email,
            items,
            resolutionType: state.selectedResolution,
            reason: reasonEl.value,
            customerNote: document.getElementById('customerNote').value.trim(),
          }),
        });
        const data = await resp.json();
        statusEl.textContent = '';
        if (!resp.ok || !data.ok) {
          showError(actionErr, data.error || 'Could not submit return request.');
          return;
        }
        const rma = data.rma;
        stepItems.classList.add('hidden');
        stepConfirm.classList.remove('hidden');
        document.getElementById('confirm-rma-number').textContent = rma.rmaNumber;
        document.getElementById('confirm-summary').textContent =
          'Status: ' + rma.status + ' · Resolution: ' + rma.resolutionType.replace(/_/g, ' ');
        const detailLines = [
          'Order: ' + rma.orderName,
          'Merchandise Value: ' + fmtMoney(rma.merchandiseSubtotalCents, rma.currency),
        ];
        if (rma.resolutionType === 'STORE_CREDIT') {
          detailLines.push(
            'Total Store Credit Issued on Approval: ' +
              fmtMoney(rma.storeCreditTotalCents, rma.currency) +
              ' (includes +' +
              fmtMoney(rma.bonusCreditCents, rma.currency) +
              ' bonus)',
          );
        } else if (rma.resolutionType === 'INSTANT_EXCHANGE') {
          detailLines.push(
            rma.amountToCollectCents > 0
              ? 'Exchange Upgrade Difference to Collect: ' + fmtMoney(rma.amountToCollectCents, rma.currency)
              : rma.refundAmountCents > 0
                ? 'Exchange Lower-Price Difference Refund: ' + fmtMoney(rma.refundAmountCents, rma.currency)
                : 'Free Even Size Exchange ($0.00 difference)',
          );
        } else {
          detailLines.push(
            'Net Refund: ' +
              fmtMoney(rma.refundAmountCents, rma.currency) +
              (rma.restockingFeeCents > 0
                ? ' (after ' + fmtMoney(rma.restockingFeeCents, rma.currency) + ' restocking fee)'
                : ''),
          );
        }
        document.getElementById('confirm-details').textContent = detailLines.join(' · ');
      });

      document.getElementById('btn-start-another').addEventListener('click', function () {
        performLookup(state.orderNumber, state.email);
      });
    })();
  </script>
</body>
</html>`;
}
