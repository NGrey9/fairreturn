import type { ShopSettings } from '../../types/return.js';
import { escapeHtml, safeJsonForScript } from './html-escape.js';

/**
 * Merchant Shopify Polaris Admin Dashboard (`/`).
 * - 100% HTML-escaped server rendering + safe DOM API client rendering (zero raw HTML sinks)
 * - ZERO inline event handlers (`onclick`, `onchange`, `onsubmit`) and ZERO inline `style=` attributes
 * - Shows Retained Revenue KPI ($ & %), RMA state machine workflow, policy config, CSV export & Billing plans
 */
export function renderMerchantDashboardHtml(shop: ShopSettings): string {
  const safeShop = escapeHtml(shop.shopDomain);
  const safeBrand = escapeHtml(shop.brandName);
  const bootConfig = safeJsonForScript({
    shopDomain: shop.shopDomain,
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>FairReturn — Shopify Returns, Instant Exchanges &amp; Bonus Store Credit</title>
  <style>
    :root {
      --p-bg: #f1f2f4;
      --p-surface: #ffffff;
      --p-surface-subdued: #f6f6f7;
      --p-border: #e1e3e5;
      --p-text: #202223;
      --p-muted: #6d7175;
      --p-primary: #008060;
      --p-primary-hover: #006e52;
      --p-success-bg: #aee9d1;
      --p-success-text: #0c5132;
      --p-info-bg: #cde6fe;
      --p-info-text: #004c8c;
      --p-warn-bg: #ffd79d;
      --p-warn-text: #6a4400;
      --p-critical-bg: #fed3d1;
      --p-critical-text: #8e1f0b;
      --p-radius: 12px;
      --p-shadow: 0 1px 0 rgba(22, 29, 37, 0.05), 0 1px 3px rgba(22, 29, 37, 0.08);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "San Francisco", "Segoe UI", Roboto, sans-serif;
      background: var(--p-bg);
      color: var(--p-text);
      font-size: 14px;
      line-height: 1.5;
    }
    .topbar {
      background: #1a1c1e;
      color: #fff;
      padding: 12px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    .topbar-meta {
      display: flex;
      align-items: center;
      gap: 12px;
      font-size: 12px;
      color: #c3cad2;
      flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 16px; }
    .brand-mark {
      width: 28px; height: 28px; border-radius: 7px; background: var(--p-primary);
      display: inline-flex; align-items: center; justify-content: center; font-weight: 800; font-size: 13px;
    }
    .pill-live {
      background: rgba(0, 128, 96, 0.25); color: #6ee7b7; border: 1px solid rgba(110, 231, 183, 0.35);
      padding: 3px 10px; border-radius: 999px; font-weight: 600; font-size: 12px;
    }
    .page { max-width: 1200px; margin: 20px auto 56px; padding: 0 20px; }
    .page-header {
      display: flex; justify-content: space-between; align-items: flex-start;
      gap: 16px; margin-bottom: 18px; flex-wrap: wrap;
    }
    .header-actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .page-title { margin: 0; font-size: 22px; font-weight: 700; letter-spacing: -0.02em; }
    .page-subtitle { margin: 4px 0 0; color: var(--p-muted); font-size: 13px; }
    .subtitle-spaced { margin-bottom: 16px; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }
    .kpi-card {
      background: var(--p-surface); border: 1px solid var(--p-border); border-radius: var(--p-radius);
      padding: 16px 18px; box-shadow: var(--p-shadow);
    }
    .kpi-label { font-size: 12px; color: var(--p-muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; }
    .kpi-value { font-size: 26px; font-weight: 800; margin: 6px 0 2px; color: var(--p-text); }
    .kpi-value.accent { color: var(--p-primary); }
    .kpi-value-compact { font-size: 20px; }
    .kpi-sub { font-size: 12px; color: var(--p-muted); }
    .tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--p-border); margin-bottom: 20px; flex-wrap: wrap; }
    .tab-btn {
      background: transparent; border: none; border-bottom: 3px solid transparent;
      padding: 10px 16px; font-size: 14px; font-weight: 600; color: var(--p-muted); cursor: pointer;
    }
    .tab-btn.active { color: var(--p-text); border-bottom-color: var(--p-primary); }
    .tab-panel { display: none; }
    .tab-panel.active { display: block; }
    .card {
      background: var(--p-surface); border: 1px solid var(--p-border); border-radius: var(--p-radius);
      padding: 20px; box-shadow: var(--p-shadow); margin-bottom: 16px;
    }
    .card h2 { margin: 0 0 12px; font-size: 16px; }
    .card-head {
      display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; gap: 12px;
    }
    .card-head h2 { margin: 0; }
    .table-scroll { overflow-x: auto; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      border-radius: 8px; padding: 8px 14px; font-size: 13px; font-weight: 600;
      cursor: pointer; border: 1px solid transparent; text-decoration: none;
    }
    .btn-primary { background: var(--p-primary); color: #fff; }
    .btn-primary:hover { background: var(--p-primary-hover); }
    .btn-secondary { background: #fff; color: var(--p-text); border-color: #c9cccf; }
    .btn-sm { padding: 4px 9px; font-size: 12px; }
    .btn-danger { background: #fff; color: #8e1f0b; border-color: #f3b5b2; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 10px 10px; border-bottom: 1px solid var(--p-border); text-align: left; vertical-align: top; }
    th { font-size: 12px; color: var(--p-muted); font-weight: 600; background: var(--p-surface-subdued); }
    .muted-cell { color: var(--p-muted); }
    .meta-xs { font-size: 11px; color: var(--p-muted); }
    .meta-sm { font-size: 12px; }
    .actions-cell { display: flex; gap: 6px; flex-wrap: wrap; }
    .badge {
      display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700;
    }
    .b-green { background: var(--p-success-bg); color: var(--p-success-text); }
    .b-blue { background: var(--p-info-bg); color: var(--p-info-text); }
    .b-warn { background: var(--p-warn-bg); color: var(--p-warn-text); }
    .b-red { background: var(--p-critical-bg); color: var(--p-critical-text); }
    .b-gray { background: #e5e7eb; color: #374151; }
    .form-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; margin-bottom: 14px;
    }
    label { display: block; font-size: 12px; font-weight: 600; margin-bottom: 4px; color: var(--p-text); }
    input[type="text"], input[type="email"], input[type="number"], select {
      width: 100%; padding: 8px 10px; border: 1px solid #c9cccf; border-radius: 8px; font-size: 13px;
    }
    .check-row { display: flex; gap: 16px; flex-wrap: wrap; margin: 10px 0 14px; }
    .check-row label { display: flex; align-items: center; gap: 6px; font-weight: 500; margin: 0; }
    .plan-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; }
    .plan-card {
      border: 1px solid var(--p-border); border-radius: var(--p-radius); padding: 18px; background: #fff;
    }
    .plan-card.active { border: 2px solid var(--p-primary); background: #f6fcf9; }
    .plan-name { font-weight: 700; font-size: 15px; }
    .plan-price { font-size: 28px; font-weight: 800; margin: 8px 0; }
    .plan-unit { font-size: 13px; font-weight: 500; color: var(--p-muted); }
    .plan-tagline { font-size: 13px; color: var(--p-muted); min-height: 42px; }
    .toast {
      position: fixed; bottom: 20px; right: 20px; background: #1a1c1e; color: #fff;
      padding: 10px 16px; border-radius: 10px; font-size: 13px; display: none; z-index: 50;
    }
    .toast.show { display: block; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <span class="brand-mark">FR</span>
      <span>FairReturn</span>
      <span class="pill-live">Delivery-Date Engine · Instant Exchange</span>
    </div>
    <div class="topbar-meta">
      <span>Shop: <strong>${safeShop}</strong> (${safeBrand})</span>
      <a href="/portal?shop=${escapeHtml(encodeURIComponent(shop.shopDomain))}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">Open Buyer Portal</a>
    </div>
  </header>

  <main class="page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Returns, Instant Exchanges &amp; Revenue Retention</h1>
        <p class="page-subtitle">Transparent flat-rate $19–$49/mo · Real delivery-date eligibility unlocked on every tier.</p>
      </div>
      <div class="header-actions">
        <button id="btn-seed-demo" type="button" class="btn btn-secondary">Seed Demo Delivered Order</button>
        <button id="btn-export-csv" type="button" class="btn btn-primary">Export CSV (Pro)</button>
      </div>
    </div>

    <section class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Revenue Retained</div>
        <div id="kpi-retained-dollars" class="kpi-value accent">$0.00</div>
        <div id="kpi-retained-pct" class="kpi-sub">0.00% retention rate</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Exchanges &amp; Store Credit</div>
        <div id="kpi-conv-count" class="kpi-value">0 / 0</div>
        <div id="kpi-conv-sub" class="kpi-sub">0 exchanges · 0 store credit · 0 refunds</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Bonus Credit &amp; Upsell</div>
        <div id="kpi-bonus-upsell" class="kpi-value">$0.00</div>
        <div id="kpi-restock-sub" class="kpi-sub">Restocking fees collected: $0.00</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Plan &amp; Monthly Quota</div>
        <div id="kpi-plan-name" class="kpi-value kpi-value-compact">Loading...</div>
        <div id="kpi-quota-sub" class="kpi-sub">0 RMAs used this month</div>
      </div>
    </section>

    <nav class="tabs" role="tablist">
      <button type="button" class="tab-btn active" data-tab="queue">RMA Queue</button>
      <button type="button" class="tab-btn" data-tab="policy">Return Policy &amp; Bonus Credit</button>
      <button type="button" class="tab-btn" data-tab="analytics">Retained Revenue Analytics</button>
      <button type="button" class="tab-btn" data-tab="billing">Plans &amp; Billing</button>
    </nav>

    <section id="tab-queue" class="tab-panel active">
      <div class="card">
        <div class="card-head">
          <h2>Active &amp; Recent RMAs</h2>
          <button id="btn-refresh-rmas" type="button" class="btn btn-secondary btn-sm">Refresh</button>
        </div>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>RMA #</th>
                <th>Order &amp; Customer</th>
                <th>Resolution</th>
                <th>Value Breakdown</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="rma-table-body">
              <tr><td colspan="6" class="muted-cell">Loading RMAs...</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section id="tab-policy" class="tab-panel">
      <div class="card">
        <h2>Delivery-Date Rules, Bonus Store Credit &amp; Restocking Policy</h2>
        <form id="policy-form">
          <div class="form-grid">
            <div>
              <label for="f-brandName">Store Brand Name</label>
              <input id="f-brandName" type="text" required />
            </div>
            <div>
              <label for="f-supportEmail">Support Email</label>
              <input id="f-supportEmail" type="email" required />
            </div>
            <div>
              <label for="f-accent">Portal Accent Color (#RRGGBB)</label>
              <input id="f-accent" type="text" pattern="^#[0-9a-fA-F]{6}$" required />
            </div>
          </div>
          <div class="form-grid">
            <div>
              <label for="f-anchor">Return Window Anchor</label>
              <select id="f-anchor">
                <option value="DELIVERED_AT">Actual Delivery Date (deliveredAt)</option>
                <option value="FULFILLED_AT">Fulfillment Date (fulfilledAt)</option>
                <option value="CREATED_AT">Order Date (createdAt)</option>
              </select>
            </div>
            <div>
              <label for="f-windowDays">Default Return Window (Days)</label>
              <input id="f-windowDays" type="number" min="1" max="365" required />
            </div>
            <div>
              <label for="f-bonusPct">Bonus Store Credit (%)</label>
              <input id="f-bonusPct" type="number" min="0" max="50" step="0.5" required />
            </div>
            <div>
              <label for="f-keepCents">Keep-the-Item Auto Threshold (cents)</label>
              <input id="f-keepCents" type="number" min="0" max="50000" required />
            </div>
          </div>
          <div class="form-grid">
            <div>
              <label for="f-finalTags">Final-Sale Tags (comma-separated)</label>
              <input id="f-finalTags" type="text" placeholder="final-sale, clearance" />
            </div>
            <div>
              <label for="f-excludedCats">Excluded Categories (comma-separated)</label>
              <input id="f-excludedCats" type="text" placeholder="gift-card, intimates, digital" />
            </div>
          </div>
          <div class="form-grid">
            <div>
              <label for="f-restockType">Restocking Fee Type</label>
              <select id="f-restockType">
                <option value="NONE">None ($0)</option>
                <option value="PERCENTAGE">Percentage of merchandise (%)</option>
                <option value="FIXED_CENTS">Fixed fee (cents)</option>
              </select>
            </div>
            <div>
              <label for="f-restockPct">Restocking Fee %</label>
              <input id="f-restockPct" type="number" min="0" max="100" step="0.5" />
            </div>
            <div>
              <label for="f-restockFixed">Restocking Fixed Fee (cents)</label>
              <input id="f-restockFixed" type="number" min="0" max="100000" />
            </div>
            <div>
              <label for="f-restockScope">Fixed Fee Scope</label>
              <select id="f-restockScope">
                <option value="PER_RETURN">Per Return</option>
                <option value="PER_ITEM">Per Item</option>
              </select>
            </div>
          </div>
          <div class="check-row">
            <label><input id="f-allowExchange" type="checkbox" /> Allow Instant Exchange</label>
            <label><input id="f-allowCredit" type="checkbox" /> Allow Bonus Store Credit</label>
            <label><input id="f-allowRefund" type="checkbox" /> Allow Original Refund</label>
            <label><input id="f-waiveDefective" type="checkbox" /> Waive Restocking for Defective/Damaged</label>
          </div>
          <button type="submit" class="btn btn-primary">Save Policy Settings</button>
        </form>
      </div>
    </section>

    <section id="tab-analytics" class="tab-panel">
      <div class="card">
        <h2>Retained Revenue Breakdown</h2>
        <div id="analytics-table-wrap">Loading analytics...</div>
      </div>
    </section>

    <section id="tab-billing" class="tab-panel">
      <div class="card">
        <h2>Transparent Flat-Rate Pricing (Shopify Admin GraphQL Billing API)</h2>
        <p class="page-subtitle subtitle-spaced">Predictable flat-rate plans ($0 Free, $19 Starter, $49 Pro Unlimited) with real delivery-date eligibility, Instant Exchange, and Bonus Store Credit included on every tier.</p>
        <div id="plans-grid" class="plan-grid"></div>
      </div>
    </section>
  </main>

  <div id="toast" class="toast" role="status"></div>

  <script>
    (function () {
      const BOOT = ${bootConfig};
      let currentShop = null;
      let currentPlans = {};
      let currentAnalytics = null;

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

      function toast(msg) {
        const node = document.getElementById('toast');
        node.textContent = msg;
        node.classList.add('show');
        setTimeout(() => node.classList.remove('show'), 3200);
      }

      function statusBadgeClass(status) {
        if (status === 'RESOLVED') return 'b-green';
        if (status === 'APPROVED' || status === 'IN_TRANSIT' || status === 'RECEIVED') return 'b-blue';
        if (status === 'REQUESTED') return 'b-warn';
        if (status === 'REJECTED') return 'b-red';
        return 'b-gray';
      }

      function buildActionNodes(rma) {
        const map = {
          REQUESTED: [
            { to: 'APPROVED', label: 'Approve', cls: 'btn-primary' },
            { to: 'REJECTED', label: 'Reject', cls: 'btn-danger' },
          ],
          APPROVED: [
            { to: 'IN_TRANSIT', label: 'In Transit', cls: 'btn-secondary' },
            { to: 'RECEIVED', label: 'Received', cls: 'btn-primary' },
            { to: 'CANCELLED', label: 'Cancel', cls: 'btn-danger' },
          ],
          IN_TRANSIT: [
            { to: 'RECEIVED', label: 'Mark Received', cls: 'btn-primary' },
          ],
          RECEIVED: [
            { to: 'RESOLVED', label: 'Resolve', cls: 'btn-primary' },
            { to: 'REJECTED', label: 'Reject Inspection', cls: 'btn-danger' },
          ],
        };
        const actions = map[rma.status] || [];
        if (actions.length === 0) {
          return [el('span', 'meta-sm muted-cell', 'Terminal')];
        }
        return actions.map((a) => {
          const btn = el('button', 'btn btn-sm js-transition-btn ' + a.cls, a.label);
          btn.type = 'button';
          btn.setAttribute('data-rma-id', String(rma.id));
          btn.setAttribute('data-to-status', a.to);
          return btn;
        });
      }

      async function loadAll() {
        const [shopResp, rmaResp] = await Promise.all([
          fetch('/api/shop?shop=' + encodeURIComponent(BOOT.shopDomain)),
          fetch('/api/rmas?shop=' + encodeURIComponent(BOOT.shopDomain)),
        ]);
        const shopData = await shopResp.json();
        const rmaData = await rmaResp.json();
        currentShop = shopData.shop;
        currentPlans = shopData.plans || {};
        currentAnalytics = rmaData.analytics || shopData.analytics;

        renderKpis(shopData.quota, currentAnalytics);
        renderPolicyForm(currentShop);
        renderRmaTable(rmaData.rmas || []);
        renderAnalytics(currentAnalytics);
        renderPlans(currentShop, currentPlans);
      }

      function renderKpis(quota, a) {
        const cur = a ? a.currency : 'USD';
        document.getElementById('kpi-retained-dollars').textContent = fmtMoney(a ? a.retainedRevenueCents : 0, cur);
        document.getElementById('kpi-retained-pct').textContent =
          (a ? a.retentionRatePercent.toFixed(2) : '0.00') + '% retained · +' + fmtMoney(a ? a.upsellRevenueCents : 0, cur) + ' exchange upsell';

        const savedCount = (a ? a.exchangeCount : 0) + (a ? a.storeCreditCount : 0);
        document.getElementById('kpi-conv-count').textContent = savedCount + ' / ' + (a ? a.activeOrResolvedRmas : 0);
        document.getElementById('kpi-conv-sub').textContent =
          (a ? a.exchangeCount : 0) + ' exchanges · ' + (a ? a.storeCreditCount : 0) + ' store credit · ' + (a ? a.refundCount : 0) + ' refunds';

        document.getElementById('kpi-bonus-upsell').textContent = fmtMoney(a ? a.bonusStoreCreditIssuedCents : 0, cur);
        document.getElementById('kpi-restock-sub').textContent =
          'Restocking fees collected: ' + fmtMoney(a ? a.restockingFeesCollectedCents : 0, cur);

        document.getElementById('kpi-plan-name').textContent = quota && quota.plan ? quota.plan.name : 'Free';
        const lim = quota && quota.plan && quota.plan.monthlyRmaLimit !== null ? quota.plan.monthlyRmaLimit : 'Unlimited';
        document.getElementById('kpi-quota-sub').textContent =
          (quota ? quota.usedRmasThisMonth : 0) + ' / ' + lim + ' RMAs this month';
      }

      function renderRmaTable(rmas) {
        const tbody = document.getElementById('rma-table-body');
        if (!rmas.length) {
          const emptyRow = el('tr');
          const emptyCell = el('td', 'muted-cell', 'No RMAs yet. Click "Seed Demo Delivered Order" and test the Buyer Portal!');
          emptyCell.colSpan = 6;
          emptyRow.appendChild(emptyCell);
          tbody.replaceChildren(emptyRow);
          return;
        }
        const rows = rmas.map((r) => {
          const tr = el('tr');

          const tdNum = el('td');
          tdNum.appendChild(el('strong', '', r.rmaNumber));
          tdNum.appendChild(el('div', 'meta-xs', String(r.createdAt || '').slice(0, 10)));
          tr.appendChild(tdNum);

          const tdOrder = el('td');
          tdOrder.appendChild(el('strong', '', r.orderName));
          tdOrder.appendChild(el('div', 'meta-sm', r.customerName));
          tdOrder.appendChild(el('div', 'meta-xs', r.customerEmail));
          tr.appendChild(tdOrder);

          const tdRes = el('td');
          tdRes.appendChild(el('div', '', String(r.resolutionType || '').replace(/_/g, ' ')));
          tdRes.appendChild(el('div', 'meta-xs', String(r.reason || '').replace(/_/g, ' ')));
          tr.appendChild(tdRes);

          const tdVal = el('td');
          tdVal.appendChild(el('div', '', 'Merchandise: ' + fmtMoney(r.merchandiseSubtotalCents, r.currency)));
          const detailLine = el('div');
          if (r.resolutionType === 'STORE_CREDIT') {
            detailLine.appendChild(document.createTextNode('Credit: '));
            detailLine.appendChild(el('strong', '', fmtMoney(r.storeCreditTotalCents, r.currency)));
            detailLine.appendChild(document.createTextNode(' (+' + fmtMoney(r.bonusCreditCents, r.currency) + ' bonus)'));
          } else if (r.resolutionType === 'INSTANT_EXCHANGE') {
            detailLine.appendChild(document.createTextNode('Retained: '));
            detailLine.appendChild(el('strong', '', fmtMoney(r.retainedRevenueCents, r.currency)));
            if (r.upsellRevenueCents > 0) {
              detailLine.appendChild(document.createTextNode(' (+' + fmtMoney(r.upsellRevenueCents, r.currency) + ' upsell)'));
            }
          } else {
            detailLine.textContent = 'Refund: ' + fmtMoney(r.refundAmountCents, r.currency) + ' (Fee: ' + fmtMoney(r.restockingFeeCents, r.currency) + ')';
          }
          tdVal.appendChild(detailLine);
          tr.appendChild(tdVal);

          const tdStatus = el('td');
          tdStatus.appendChild(el('span', 'badge ' + statusBadgeClass(r.status), r.status));
          tr.appendChild(tdStatus);

          const tdActions = el('td', 'actions-cell');
          buildActionNodes(r).forEach((node) => tdActions.appendChild(node));
          tr.appendChild(tdActions);

          return tr;
        });
        tbody.replaceChildren(...rows);
      }

      function renderPolicyForm(shop) {
        const p = shop.policy;
        document.getElementById('f-brandName').value = shop.brandName;
        document.getElementById('f-supportEmail').value = shop.supportEmail;
        document.getElementById('f-accent').value = shop.portalAccentColor;
        document.getElementById('f-anchor').value = p.windowAnchor;
        document.getElementById('f-windowDays').value = p.defaultWindowDays;
        document.getElementById('f-bonusPct').value = p.bonusStoreCreditPercent;
        document.getElementById('f-keepCents').value = p.autoApproveKeepItemThresholdCents;
        document.getElementById('f-finalTags').value = (p.finalSaleTags || []).join(', ');
        document.getElementById('f-excludedCats').value = (p.excludedCategories || []).join(', ');
        document.getElementById('f-restockType').value = p.restockingFeeType;
        document.getElementById('f-restockPct').value = p.restockingFeePercent;
        document.getElementById('f-restockFixed').value = p.restockingFeeFixedCents;
        document.getElementById('f-restockScope').value = p.restockingFeeScope;
        document.getElementById('f-allowExchange').checked = Boolean(p.allowInstantExchange);
        document.getElementById('f-allowCredit').checked = Boolean(p.allowStoreCredit);
        document.getElementById('f-allowRefund').checked = Boolean(p.allowOriginalRefund);
        document.getElementById('f-waiveDefective').checked = Boolean(p.waiveRestockingForDefective);
      }

      function renderAnalytics(a) {
        const wrap = document.getElementById('analytics-table-wrap');
        if (!a) return;
        const cur = a.currency;
        const table = el('table');
        const tbody = el('tbody');
        const rows = [
          ['Total Processed Return Merchandise Value', fmtMoney(a.totalMerchandiseValueCents, cur), false],
          ['Original Merchandise Revenue Retained (Exchanges + Store Credit)', fmtMoney(a.retainedRevenueCents, cur) + ' (' + a.retentionRatePercent.toFixed(2) + '%)', true],
          ['Incremental Exchange Upsell Revenue', fmtMoney(a.upsellRevenueCents, cur), false],
          ['Total Revenue Impact (Retained + Upsell)', fmtMoney(a.totalRevenueImpactCents, cur), true],
          ['Bonus Store Credit Issued', fmtMoney(a.bonusStoreCreditIssuedCents, cur), false],
          ['Restocking Fees Collected', fmtMoney(a.restockingFeesCollectedCents, cur), false],
          ['Cash Refunded to Original Payment', fmtMoney(a.cashRefundedCents, cur), false],
          ['Rejected / Cancelled RMAs (Excluded from Retention)', a.rejectedCount + ' rejected · ' + a.cancelledCount + ' cancelled', false],
        ];
        rows.forEach(([label, value, bold]) => {
          const tr = el('tr');
          tr.appendChild(el('th', '', label));
          const td = el('td');
          if (bold) {
            td.appendChild(el('strong', '', value));
          } else {
            td.textContent = value;
          }
          tr.appendChild(td);
          tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        wrap.replaceChildren(table);
      }

      function renderPlans(shop, plans) {
        const grid = document.getElementById('plans-grid');
        const order = ['free', 'starter', 'pro'];
        const cards = [];
        order.forEach((id) => {
          const p = plans[id];
          if (!p) return;
          const isCurrent = shop.plan === id;
          const card = el('div', 'plan-card' + (isCurrent ? ' active' : ''));
          card.appendChild(el('div', 'plan-name', p.name));

          const priceDiv = el('div', 'plan-price', '$' + p.priceUsdMonthly);
          priceDiv.appendChild(el('span', 'plan-unit', '/mo'));
          card.appendChild(priceDiv);

          card.appendChild(el('p', 'plan-tagline', p.tagline));

          if (isCurrent) {
            card.appendChild(el('span', 'badge b-green', 'Current Active Plan'));
          } else if (id === 'free') {
            card.appendChild(el('span', 'meta-sm muted-cell', 'Default starter tier'));
          } else {
            const btn = el('button', 'btn btn-primary js-subscribe-btn', 'Upgrade via Shopify Billing');
            btn.type = 'button';
            btn.setAttribute('data-plan', id);
            card.appendChild(btn);
          }
          cards.push(card);
        });
        grid.replaceChildren(...cards);
      }

      // Tab navigation via event delegation (zero inline onclick)
      document.querySelector('.tabs').addEventListener('click', function (ev) {
        const btn = ev.target.closest('.tab-btn');
        if (!btn) return;
        const tab = btn.getAttribute('data-tab');
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('tab-' + tab).classList.add('active');
      });

      // RMA transition actions via event delegation
      document.getElementById('rma-table-body').addEventListener('click', async function (ev) {
        const btn = ev.target.closest('.js-transition-btn');
        if (!btn) return;
        const rmaId = btn.getAttribute('data-rma-id');
        const toStatus = btn.getAttribute('data-to-status');
        const resp = await fetch('/api/rmas/' + encodeURIComponent(rmaId) + '/transition?shop=' + encodeURIComponent(BOOT.shopDomain), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ toStatus }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          toast(data.error || 'Transition failed');
          return;
        }
        toast('Updated ' + data.rma.rmaNumber + ' -> ' + data.rma.status);
        loadAll();
      });

      // Plan upgrade via Shopify Billing API
      document.getElementById('plans-grid').addEventListener('click', async function (ev) {
        const btn = ev.target.closest('.js-subscribe-btn');
        if (!btn) return;
        const plan = btn.getAttribute('data-plan');
        const resp = await fetch('/api/billing/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shop: BOOT.shopDomain, plan }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          toast(data.error || 'Billing request failed');
          return;
        }
        if (data.mode === 'LOCAL_SIMULATION' && data.confirmationUrl) {
          const cbResp = await fetch(data.confirmationUrl);
          const cbData = await cbResp.json();
          if (cbResp.ok && cbData.ok) {
            toast('Activated ' + cbData.activePlan + ' plan (local simulation)');
            loadAll();
          } else {
            toast(cbData.error || 'Billing confirmation failed');
          }
        } else if (data.confirmationUrl) {
          window.location.href = data.confirmationUrl;
        }
      });

      document.getElementById('policy-form').addEventListener('submit', async function (ev) {
        ev.preventDefault();
        const splitList = (val) => val.split(',').map((s) => s.trim()).filter(Boolean);
        const payload = {
          brandName: document.getElementById('f-brandName').value.trim(),
          supportEmail: document.getElementById('f-supportEmail').value.trim(),
          portalAccentColor: document.getElementById('f-accent').value.trim(),
          policy: {
            windowAnchor: document.getElementById('f-anchor').value,
            defaultWindowDays: Number(document.getElementById('f-windowDays').value),
            bonusStoreCreditPercent: Number(document.getElementById('f-bonusPct').value),
            autoApproveKeepItemThresholdCents: Number(document.getElementById('f-keepCents').value),
            finalSaleTags: splitList(document.getElementById('f-finalTags').value),
            excludedCategories: splitList(document.getElementById('f-excludedCats').value),
            restockingFeeType: document.getElementById('f-restockType').value,
            restockingFeePercent: Number(document.getElementById('f-restockPct').value),
            restockingFeeFixedCents: Number(document.getElementById('f-restockFixed').value),
            restockingFeeScope: document.getElementById('f-restockScope').value,
            allowInstantExchange: document.getElementById('f-allowExchange').checked,
            allowStoreCredit: document.getElementById('f-allowCredit').checked,
            allowOriginalRefund: document.getElementById('f-allowRefund').checked,
            waiveRestockingForDefective: document.getElementById('f-waiveDefective').checked,
          },
        };
        const resp = await fetch('/api/shop?shop=' + encodeURIComponent(BOOT.shopDomain), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          toast(data.error || 'Failed to save settings');
          return;
        }
        toast('Return policy saved');
        loadAll();
      });

      document.getElementById('btn-seed-demo').addEventListener('click', async function () {
        const resp = await fetch('/api/demo/seed-order?shop=' + encodeURIComponent(BOOT.shopDomain), {
          method: 'POST',
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          toast(data.error || 'Failed to seed demo order');
          return;
        }
        toast('Demo order ' + data.order.orderName + ' (' + data.order.customerEmail + ') seeded!');
      });

      document.getElementById('btn-export-csv').addEventListener('click', async function () {
        const url = '/api/export/returns.csv?shop=' + encodeURIComponent(BOOT.shopDomain);
        const resp = await fetch(url);
        if (!resp.ok) {
          const data = await resp.json().catch(() => ({}));
          toast(data.error || 'CSV export requires Pro plan ($49/mo)');
          return;
        }
        window.location.href = url;
      });

      document.getElementById('btn-refresh-rmas').addEventListener('click', loadAll);
      loadAll();
    })();
  </script>
</body>
</html>`;
}
