'use strict';

/**
 * FairReturn — Client-Side Return-to-Exchange & Bonus Store Credit Margin Calculator
 * - 100% pure BigInt integer-cent arithmetic with symmetric half-up rounding
 *   (matches src/core/money.ts with zero IEEE-754 floating-point drift).
 * - 0 external CDNs, 0 network requests, 0 raw HTML DOM sinks (100% createElement/textContent).
 */
(function (root) {
  const PERCENT_SCALE = 1_000_000n; // 100% scaled by 10^4 -> 1,000,000n
  const BASIS_POINTS_SCALE = 10_000n; // 100.00% -> 10,000 basis points

  /**
   * Symmetric BigInt division with exact half-up rounding (ties round away from zero).
   */
  function divideBigIntHalfUp(numerator, denominator) {
    if (denominator === 0n) {
      throw new Error('Division by zero in BigInt arithmetic');
    }
    if (numerator === 0n) {
      return 0n;
    }
    const negative = (numerator < 0n) !== (denominator < 0n);
    const absNum = numerator < 0n ? -numerator : numerator;
    const absDen = denominator < 0n ? -denominator : denominator;
    const rounded = (absNum * 2n + absDen) / (absDen * 2n);
    return negative ? -rounded : rounded;
  }

  /**
   * Parses a decimal number or string into an exact BigInt scaled by 10^scaleDecimals using half-up rounding.
   */
  function parseDecimalToScaledBigInt(rawInput, scaleDecimals) {
    const str = String(rawInput === null || rawInput === undefined ? '0' : rawInput)
      .trim()
      .replace(/,/g, '.');
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(str)) {
      return 0n;
    }
    const negative = str.startsWith('-');
    const unsigned = str.replace(/^[+-]/, '');
    const parts = unsigned.split('.');
    const intPart = parts[0] || '0';
    const fracPart = parts[1] || '';

    const extraDigits = fracPart.length > scaleDecimals ? fracPart.length - scaleDecimals : 0;
    const paddedFrac = fracPart.padEnd(scaleDecimals, '0');
    const combined = BigInt(intPart + paddedFrac);

    let scaled;
    if (extraDigits === 0) {
      scaled = combined;
    } else {
      const divisor = 10n ** BigInt(extraDigits);
      scaled = divideBigIntHalfUp(combined, divisor);
    }
    return negative ? -scaled : scaled;
  }

  function clampBigInt(value, minVal, maxVal) {
    if (value < minVal) return minVal;
    if (value > maxVal) return maxVal;
    return value;
  }

  function toCentsBigInt(amount) {
    return parseDecimalToScaledBigInt(amount, 2);
  }

  function toScaledPercentBigInt(percent, minPct, maxPct) {
    const raw = parseDecimalToScaledBigInt(percent, 4);
    const minScaled = BigInt(minPct) * 10_000n;
    const maxScaled = BigInt(maxPct) * 10_000n;
    return clampBigInt(raw, minScaled, maxScaled);
  }

  function multiplyBigIntByScaledPercentHalfUp(amountBig, scaledPercentBig) {
    if (amountBig === 0n || scaledPercentBig === 0n) {
      return 0n;
    }
    return divideBigIntHalfUp(amountBig * scaledPercentBig, PERCENT_SCALE);
  }

  function computeBasisPointsBigInt(numeratorBig, denominatorBig) {
    if (denominatorBig <= 0n || numeratorBig === 0n) {
      return 0n;
    }
    return divideBigIntHalfUp(numeratorBig * BASIS_POINTS_SCALE, denominatorBig);
  }

  function formatBigIntWithCommas(intBig) {
    const negative = intBig < 0n;
    const digits = (negative ? -intBig : intBig).toString();
    const withCommas = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return negative ? '-' + withCommas : withCommas;
  }

  function formatCentsBigInt(centsBig, currencySymbol) {
    const sym = currencySymbol || '$';
    const negative = centsBig < 0n;
    const abs = negative ? -centsBig : centsBig;
    const whole = abs / 100n;
    const rem = (abs % 100n).toString().padStart(2, '0');
    return (negative ? '-' : '') + sym + formatBigIntWithCommas(whole) + '.' + rem;
  }

  function formatBasisPointsPercent(bpsBig) {
    const negative = bpsBig < 0n;
    const abs = negative ? -bpsBig : bpsBig;
    const whole = abs / 100n;
    const rem = (abs % 100n).toString().padStart(2, '0');
    return (negative ? '-' : '') + whole.toString() + '.' + rem + '%';
  }

  const PRESETS = {
    apparel: {
      label: 'DTC Apparel Brand',
      monthlyOrders: '2500',
      aovDollars: '120.00',
      returnRatePct: '18.0',
      grossMarginPct: '65.0',
      baselineRetentionPct: '15.0',
      exchangeSharePct: '30.0',
      storeCreditSharePct: '25.0',
      bonusCreditPct: '10.0',
      exchangeUpsellDollars: '12.00',
      restockingFeePct: '10.0',
      currentToolMonthlyDollars: '155.00',
    },
    footwear: {
      label: 'Footwear & Sizing Brand',
      monthlyOrders: '1200',
      aovDollars: '145.00',
      returnRatePct: '22.0',
      grossMarginPct: '62.0',
      baselineRetentionPct: '20.0',
      exchangeSharePct: '42.0',
      storeCreditSharePct: '20.0',
      bonusCreditPct: '10.0',
      exchangeUpsellDollars: '8.00',
      restockingFeePct: '0.0',
      currentToolMonthlyDollars: '119.00',
    },
    outerwear: {
      label: 'High-AOV Outerwear Store',
      monthlyOrders: '600',
      aovDollars: '285.00',
      returnRatePct: '16.0',
      grossMarginPct: '70.0',
      baselineRetentionPct: '12.0',
      exchangeSharePct: '28.0',
      storeCreditSharePct: '27.0',
      bonusCreditPct: '10.0',
      exchangeUpsellDollars: '25.00',
      restockingFeePct: '10.0',
      currentToolMonthlyDollars: '240.00',
    },
  };

  /**
   * Computes exact BigInt integer-cent Return-to-Exchange & Bonus Store Credit margin retention metrics.
   */
  function calculateRetentionModel(input) {
    const monthlyOrders = clampBigInt(
      parseDecimalToScaledBigInt(input.monthlyOrders, 0),
      1n,
      10_000_000n,
    );
    const aovCents = clampBigInt(toCentsBigInt(input.aovDollars), 100n, 100_000_000n);
    const returnRateScaled = toScaledPercentBigInt(input.returnRatePct, 0, 100);
    const grossMarginScaled = toScaledPercentBigInt(input.grossMarginPct, 1, 99);
    const cogsScaled = PERCENT_SCALE - grossMarginScaled;

    const baselineRetentionScaled = toScaledPercentBigInt(input.baselineRetentionPct, 0, 100);
    const exchangeShareScaled = toScaledPercentBigInt(input.exchangeSharePct, 0, 100);
    const rawStoreCreditShareScaled = toScaledPercentBigInt(input.storeCreditSharePct, 0, 100);

    let shareClamped = false;
    let storeCreditShareScaled = rawStoreCreditShareScaled;
    if (exchangeShareScaled + storeCreditShareScaled > PERCENT_SCALE) {
      storeCreditShareScaled = PERCENT_SCALE - exchangeShareScaled;
      shareClamped = true;
    }

    const bonusCreditScaled = toScaledPercentBigInt(input.bonusCreditPct, 0, 50);
    const exchangeUpsellCentsPerOrder = clampBigInt(
      toCentsBigInt(input.exchangeUpsellDollars),
      0n,
      10_000_000n,
    );
    const restockingFeeScaled = toScaledPercentBigInt(input.restockingFeePct, 0, 50);
    const currentToolMonthlyCents = clampBigInt(
      toCentsBigInt(input.currentToolMonthlyDollars),
      0n,
      10_000_000n,
    );

    // 1. Monthly RMA volume & returnable merchandise pool
    const monthlyRmas = multiplyBigIntByScaledPercentHalfUp(monthlyOrders, returnRateScaled);
    const totalReturnMerchandiseCents = monthlyRmas * aovCents;

    // 2. Status quo baseline
    const baselineRetainedRmas = multiplyBigIntByScaledPercentHalfUp(
      monthlyRmas,
      baselineRetentionScaled,
    );
    const baselineRetainedRevenueCents = baselineRetainedRmas * aovCents;
    const baselineCashRefundedCents = totalReturnMerchandiseCents - baselineRetainedRevenueCents;
    const baselineRetentionBps = computeBasisPointsBigInt(
      baselineRetainedRevenueCents,
      totalReturnMerchandiseCents,
    );

    // 3. FairReturn retention funnel (Instant Exchange + Bonus Store Credit + Original Refund)
    const exchangeRmas = multiplyBigIntByScaledPercentHalfUp(monthlyRmas, exchangeShareScaled);
    let storeCreditRmas = multiplyBigIntByScaledPercentHalfUp(monthlyRmas, storeCreditShareScaled);
    if (exchangeRmas + storeCreditRmas > monthlyRmas) {
      storeCreditRmas = monthlyRmas - exchangeRmas;
    }
    const refundRmas = monthlyRmas - exchangeRmas - storeCreditRmas;

    const exchangeMerchandiseCents = exchangeRmas * aovCents;
    const exchangeUpsellCents = exchangeRmas * exchangeUpsellCentsPerOrder;

    // Bonus Store Credit strictly on eligible merchandise (matches src/core/resolution-engine.ts)
    const storeCreditMerchandiseCents = storeCreditRmas * aovCents;
    const bonusCreditFaceValueCents = multiplyBigIntByScaledPercentHalfUp(
      storeCreditMerchandiseCents,
      bonusCreditScaled,
    );
    const storeCreditTotalIssuedCents = storeCreditMerchandiseCents + bonusCreditFaceValueCents;
    // True merchant cost of redeemed bonus credit is COGS% (100% - grossMarginPct)
    const bonusCreditCogsCostCents = multiplyBigIntByScaledPercentHalfUp(
      bonusCreditFaceValueCents,
      cogsScaled,
    );

    // Remaining cash refunds & restocking fee recovery (waived on exchanges and store credit)
    const refundMerchandiseCents = refundRmas * aovCents;
    const restockingFeesRecoveredCents = multiplyBigIntByScaledPercentHalfUp(
      refundMerchandiseCents,
      restockingFeeScaled,
    );
    const fairReturnNetCashRefundedCents = refundMerchandiseCents - restockingFeesRecoveredCents;

    const fairReturnRetainedRevenueCents = exchangeMerchandiseCents + storeCreditMerchandiseCents;
    const fairReturnTotalRevenueImpactCents = fairReturnRetainedRevenueCents + exchangeUpsellCents;
    const fairReturnRetentionBps = computeBasisPointsBigInt(
      fairReturnRetainedRevenueCents,
      totalReturnMerchandiseCents,
    );

    // 4. Incremental margin & software cost comparison
    const incrementalRetainedRevenueCents =
      fairReturnRetainedRevenueCents - baselineRetainedRevenueCents;
    const incrementalGrossProfitCents = multiplyBigIntByScaledPercentHalfUp(
      incrementalRetainedRevenueCents + exchangeUpsellCents,
      grossMarginScaled,
    );

    let fairReturnPlanName = 'Pro Flat ($49/mo)';
    let fairReturnPlanMonthlyCents = 4900n;
    if (monthlyRmas <= 15n) {
      fairReturnPlanName = 'Free ($0/mo)';
      fairReturnPlanMonthlyCents = 0n;
    } else if (monthlyRmas <= 150n) {
      fairReturnPlanName = 'Starter ($19/mo)';
      fairReturnPlanMonthlyCents = 1900n;
    }

    const monthlySoftwareSavingsCents = currentToolMonthlyCents - fairReturnPlanMonthlyCents;
    const netMonthlyMarginGainCents =
      incrementalGrossProfitCents -
      bonusCreditCogsCostCents +
      restockingFeesRecoveredCents +
      monthlySoftwareSavingsCents;

    const annualRetainedRevenueCents = fairReturnTotalRevenueImpactCents * 12n;
    const annualIncrementalRevenueCents = (incrementalRetainedRevenueCents + exchangeUpsellCents) * 12n;
    const annualNetMarginGainCents = netMonthlyMarginGainCents * 12n;
    const annualSoftwareSavingsCents = monthlySoftwareSavingsCents * 12n;

    return {
      monthlyOrders,
      aovCents,
      monthlyRmas,
      shareClamped,
      totalReturnMerchandiseCents,
      baselineRetainedRmas,
      baselineRetainedRevenueCents,
      baselineCashRefundedCents,
      baselineRetentionBps,
      exchangeRmas,
      storeCreditRmas,
      refundRmas,
      exchangeMerchandiseCents,
      exchangeUpsellCents,
      storeCreditMerchandiseCents,
      bonusCreditFaceValueCents,
      storeCreditTotalIssuedCents,
      bonusCreditCogsCostCents,
      refundMerchandiseCents,
      restockingFeesRecoveredCents,
      fairReturnNetCashRefundedCents,
      fairReturnRetainedRevenueCents,
      fairReturnTotalRevenueImpactCents,
      fairReturnRetentionBps,
      incrementalRetainedRevenueCents,
      incrementalGrossProfitCents,
      fairReturnPlanName,
      fairReturnPlanMonthlyCents,
      currentToolMonthlyCents,
      monthlySoftwareSavingsCents,
      netMonthlyMarginGainCents,
      annualRetainedRevenueCents,
      annualIncrementalRevenueCents,
      annualNetMarginGainCents,
      annualSoftwareSavingsCents,
    };
  }

  // Export pure BigInt calculator functions for Node.js tests (tests/verify-repo.test.mjs)
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      PRESETS,
      divideBigIntHalfUp,
      parseDecimalToScaledBigInt,
      toCentsBigInt,
      formatCentsBigInt,
      formatBasisPointsPercent,
      calculateRetentionModel,
    };
  }

  // Browser DOM wiring (zero raw HTML sinks)
  if (typeof document === 'undefined') {
    return;
  }

  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function initMobileNav() {
    const toggle = document.getElementById('nav-toggle');
    const nav = document.getElementById('primary-nav');
    if (!toggle || !nav) return;

    toggle.addEventListener('click', function () {
      const open = nav.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    nav.addEventListener('click', function (ev) {
      if (ev.target && ev.target.tagName === 'A' && nav.classList.contains('is-open')) {
        nav.classList.remove('is-open');
        toggle.setAttribute('aria-expanded', 'false');
      }
    });
  }

  function initCalculator() {
    const form = document.getElementById('retention-calc-form');
    const verdictEl = document.getElementById('calc-verdict');
    const summaryEl = document.getElementById('calc-summary');
    const breakdownBody = document.getElementById('calc-breakdown-body');
    if (!form || !verdictEl || !summaryEl || !breakdownBody) return;

    const fieldMap = {
      monthlyOrders: document.getElementById('input-monthly-orders'),
      aovDollars: document.getElementById('input-aov'),
      returnRatePct: document.getElementById('input-return-rate'),
      grossMarginPct: document.getElementById('input-gross-margin'),
      baselineRetentionPct: document.getElementById('input-baseline-retention'),
      exchangeSharePct: document.getElementById('input-exchange-share'),
      storeCreditSharePct: document.getElementById('input-store-credit-share'),
      bonusCreditPct: document.getElementById('input-bonus-credit'),
      exchangeUpsellDollars: document.getElementById('input-exchange-upsell'),
      restockingFeePct: document.getElementById('input-restocking-fee'),
      currentToolMonthlyDollars: document.getElementById('input-current-tool'),
    };

    function readInputs() {
      const out = {};
      Object.keys(fieldMap).forEach(function (k) {
        out[k] = fieldMap[k] ? fieldMap[k].value : '0';
      });
      return out;
    }

    function applyPreset(presetKey) {
      const p = PRESETS[presetKey] || PRESETS.apparel;
      Object.keys(fieldMap).forEach(function (k) {
        if (fieldMap[k] && p[k] !== undefined) {
          fieldMap[k].value = p[k];
        }
      });
      renderResult();
    }

    function renderResult() {
      const res = calculateRetentionModel(readInputs());

      // 1. Verdict Banner
      verdictEl.className = 'verdict-banner' + (res.shareClamped ? ' verdict-warn' : '');
      const verdictMain = createEl('div', 'verdict-main');
      verdictMain.appendChild(
        createEl(
          'span',
          'badge ' + (res.shareClamped ? 'badge-warn' : 'badge-pass'),
          res.shareClamped ? 'SHARES CLAMPED TO 100%' : 'BIGINT EXACT',
        ),
      );
      verdictMain.appendChild(
        createEl(
          'span',
          'verdict-title',
          'Recommended Tier: ' +
            res.fairReturnPlanName +
            ' · Est. Annual Net Margin Lift: ' +
            formatCentsBigInt(res.annualNetMarginGainCents),
        ),
      );

      const verdictMetrics = createEl('div', 'verdict-metrics tabular');
      verdictMetrics.appendChild(
        createEl('span', '', 'Monthly RMAs: ' + formatBigIntWithCommas(res.monthlyRmas)),
      );
      verdictMetrics.appendChild(
        createEl('span', '', 'Retention Rate: ' + formatBasisPointsPercent(res.fairReturnRetentionBps)),
      );
      verdictMetrics.appendChild(
        createEl(
          'span',
          '',
          '12-Mo Tool Savings: ' + formatCentsBigInt(res.annualSoftwareSavingsCents),
        ),
      );
      verdictEl.replaceChildren(verdictMain, verdictMetrics);

      // 2. 6-Card Summary Grid
      const cards = [
        {
          label: 'Monthly Retained + Upsell Revenue',
          value: formatCentsBigInt(res.fairReturnTotalRevenueImpactCents),
          detail:
            'Exchanges ' +
            formatCentsBigInt(res.exchangeMerchandiseCents) +
            ' + Store Credit ' +
            formatCentsBigInt(res.storeCreditMerchandiseCents) +
            ' + Upsell ' +
            formatCentsBigInt(res.exchangeUpsellCents),
          accent: true,
        },
        {
          label: 'Incremental Monthly Net Margin Gain',
          value: formatCentsBigInt(res.netMonthlyMarginGainCents),
          detail:
            'After bonus credit COGS (' +
            formatCentsBigInt(res.bonusCreditCogsCostCents) +
            ') + restocking recovery & SaaS delta',
          accent: true,
        },
        {
          label: 'Annualized Net Profit Lift (12 Months)',
          value: formatCentsBigInt(res.annualNetMarginGainCents),
          detail:
            'Total annual retained + upsell revenue: ' +
            formatCentsBigInt(res.annualRetainedRevenueCents),
          accent: true,
        },
        {
          label: 'Bonus Store Credit Issued (Face vs. COGS)',
          value: formatCentsBigInt(res.bonusCreditFaceValueCents),
          detail:
            'Total store credit issued: ' +
            formatCentsBigInt(res.storeCreditTotalIssuedCents) +
            ' · True COGS cost: ' +
            formatCentsBigInt(res.bonusCreditCogsCostCents),
          accent: false,
        },
        {
          label: 'Cash Refunded Reduction / Month',
          value: formatCentsBigInt(
            res.baselineCashRefundedCents - res.fairReturnNetCashRefundedCents,
          ),
          detail:
            'Baseline cash out: ' +
            formatCentsBigInt(res.baselineCashRefundedCents) +
            ' -> FairReturn: ' +
            formatCentsBigInt(res.fairReturnNetCashRefundedCents),
          accent: false,
        },
        {
          label: '12-Month Returns SaaS Savings',
          value: formatCentsBigInt(res.annualSoftwareSavingsCents),
          detail:
            'FairReturn ' +
            res.fairReturnPlanName +
            ' vs. current tool ' +
            formatCentsBigInt(res.currentToolMonthlyCents) +
            '/mo',
          accent: false,
        },
      ];

      const cardNodes = cards.map(function (c) {
        const card = createEl('div', 'summary-card' + (c.accent ? ' summary-card-accent' : ''));
        card.appendChild(createEl('div', 'summary-card-label', c.label));
        card.appendChild(
          createEl(
            'div',
            'summary-card-value tabular' + (c.accent ? ' summary-card-value-emerald' : ''),
            c.value,
          ),
        );
        card.appendChild(createEl('div', 'summary-card-detail', c.detail));
        return card;
      });
      summaryEl.replaceChildren(...cardNodes);

      // 3. Detailed Comparison Table
      const tableRows = [
        [
          'Monthly Return Merchandise Pool',
          formatCentsBigInt(res.totalReturnMerchandiseCents),
          formatCentsBigInt(res.totalReturnMerchandiseCents),
          formatBigIntWithCommas(res.monthlyRmas) + ' RMAs / month',
          false,
        ],
        [
          'Merchandise Revenue Retained',
          formatCentsBigInt(res.baselineRetainedRevenueCents) +
            ' (' +
            formatBasisPointsPercent(res.baselineRetentionBps) +
            ')',
          formatCentsBigInt(res.fairReturnRetainedRevenueCents) +
            ' (' +
            formatBasisPointsPercent(res.fairReturnRetentionBps) +
            ')',
          '+' + formatCentsBigInt(res.incrementalRetainedRevenueCents) + ' / mo',
          true,
        ],
        [
          'Instant Exchange Upsell Revenue',
          '$0.00',
          formatCentsBigInt(res.exchangeUpsellCents),
          formatBigIntWithCommas(res.exchangeRmas) + ' instant exchanges / mo',
          false,
        ],
        [
          'Bonus Store Credit Cost (COGS Basis)',
          '$0.00',
          '-' + formatCentsBigInt(res.bonusCreditCogsCostCents),
          'Face bonus ' + formatCentsBigInt(res.bonusCreditFaceValueCents) + ' on eligible merchandise only',
          false,
        ],
        [
          'Restocking Fees Recovered (Refunds Only)',
          '$0.00',
          formatCentsBigInt(res.restockingFeesRecoveredCents),
          'Waived on exchanges & bonus credit (' + formatBigIntWithCommas(res.refundRmas) + ' cash refunds)',
          false,
        ],
        [
          'Net Cash Paid Out in Refunds',
          formatCentsBigInt(res.baselineCashRefundedCents),
          formatCentsBigInt(res.fairReturnNetCashRefundedCents),
          'Saved ' +
            formatCentsBigInt(res.baselineCashRefundedCents - res.fairReturnNetCashRefundedCents) +
            ' cash / mo',
          false,
        ],
        [
          'Monthly Returns Platform Software Fee',
          formatCentsBigInt(res.currentToolMonthlyCents),
          formatCentsBigInt(res.fairReturnPlanMonthlyCents),
          formatCentsBigInt(res.monthlySoftwareSavingsCents) + '/mo (' + res.fairReturnPlanName + ')',
          false,
        ],
        [
          'Net Monthly Contribution / Margin Lift',
          'Baseline',
          formatCentsBigInt(res.netMonthlyMarginGainCents) + ' / mo',
          formatCentsBigInt(res.annualNetMarginGainCents) + ' / year',
          true,
        ],
      ];

      const rowNodes = tableRows.map(function (r) {
        const tr = createEl('tr');
        tr.appendChild(createEl('td', r[4] ? 'cell-strong' : '', r[0]));
        tr.appendChild(createEl('td', 'tabular', r[1]));
        tr.appendChild(createEl('td', 'tabular ' + (r[4] ? 'cell-emerald' : ''), r[2]));
        tr.appendChild(createEl('td', 'tabular ' + (r[4] ? 'cell-strong' : ''), r[3]));
        return tr;
      });
      breakdownBody.replaceChildren(...rowNodes);
    }

    const btnApparel = document.getElementById('btn-preset-apparel');
    const btnFootwear = document.getElementById('btn-preset-footwear');
    const btnOuterwear = document.getElementById('btn-preset-outerwear');
    const btnReset = document.getElementById('btn-reset-calc');

    if (btnApparel) btnApparel.addEventListener('click', function () { applyPreset('apparel'); });
    if (btnFootwear) btnFootwear.addEventListener('click', function () { applyPreset('footwear'); });
    if (btnOuterwear) btnOuterwear.addEventListener('click', function () { applyPreset('outerwear'); });
    if (btnReset) btnReset.addEventListener('click', function () { applyPreset('apparel'); });

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      renderResult();
    });
    form.addEventListener('input', function () {
      renderResult();
    });

    // Run initial calculation immediately on load
    renderResult();
  }

  document.addEventListener('DOMContentLoaded', function () {
    initMobileNav();
    initCalculator();
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
