'use strict';

/**
 * FairReturn v1.1.0 — Zero-Install Live Shopify Margin Recovery & Return Policy Simulator
 * - 100% pure BigInt integer-cent arithmetic with symmetric half-up rounding
 *   (matches src/core/money.ts with zero IEEE-754 floating-point drift).
 * - 3 Merchant Economics Presets, Return Shipping + COGS Salvage Breakdown,
 *   Net-Margin Optimal Bonus Store-Credit % Solver, and XSS-safe CFO Report Export (.json / .html).
 * - Strict CSP compatible: 0 external CDNs, 0 network requests, 0 raw HTML DOM sinks.
 */
(function (root) {
  const WORKBENCH_VERSION = '1.1.0';
  const PERCENT_SCALE = 1_000_000n; // 100% scaled by 10^4 -> 1,000,000n
  const BASIS_POINTS_SCALE = 10_000n; // 100.00% -> 10,000 basis points

  // Deterministic diminishing-returns adoption curve (basis points, 10000n = 1.00x at 10% bonus)
  const BONUS_CANDIDATES = [
    { bonusPctStr: '0.0', bonusScaled: 0n, factorBps: 5500n },
    { bonusPctStr: '5.0', bonusScaled: 50_000n, factorBps: 8200n },
    { bonusPctStr: '7.5', bonusScaled: 75_000n, factorBps: 9400n },
    { bonusPctStr: '10.0', bonusScaled: 100_000n, factorBps: 10_000n },
    { bonusPctStr: '12.5', bonusScaled: 125_000n, factorBps: 10_450n },
    { bonusPctStr: '15.0', bonusScaled: 150_000n, factorBps: 10_750n },
    { bonusPctStr: '20.0', bonusScaled: 200_000n, factorBps: 10_950n },
  ];

  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeStoreName(raw) {
    const cleaned = String(raw === null || raw === undefined ? '' : raw)
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .trim()
      .slice(0, 120);
    return cleaned || 'Shopify DTC Merchant';
  }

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

  function formatScaledPercentOneDecimal(scaledPctBig) {
    const tenths = divideBigIntHalfUp(scaledPctBig, 1000n);
    const negative = tenths < 0n;
    const abs = negative ? -tenths : tenths;
    const whole = abs / 10n;
    const rem = (abs % 10n).toString();
    return (negative ? '-' : '') + whole.toString() + '.' + rem;
  }

  const PRESETS = {
    apparel: {
      key: 'apparel',
      label: 'DTC Apparel Store (28% Return Rate · Wardrobing Drain)',
      summaryNote:
        'High-velocity DTC apparel suffering 28% return rate and 28% unsalvageable wardrobing shrinkage; shifting cash refunds to instant size swaps & bonus credit recovers severe margin leakage.',
      storeName: 'Atelier DTC Apparel',
      monthlyOrders: '2500',
      aovDollars: '120.00',
      returnRatePct: '28.0',
      grossMarginPct: '65.0',
      returnShippingDollars: '14.50',
      restockableSalvagePct: '72.0',
      baselineRetentionPct: '14.0',
      exchangeSharePct: '32.0',
      storeCreditSharePct: '26.0',
      bonusCreditPct: '10.0',
      exchangeUpsellDollars: '14.00',
      restockingFeePct: '10.0',
      currentToolMonthlyDollars: '199.00',
    },
    electronics: {
      key: 'electronics',
      label: 'Consumer Electronics (High AOV $320 · Restocking vs Store Credit Bonus)',
      summaryNote:
        'High-AOV ($320) electronics with tighter 48% gross margin, $24 insured reverse logistics, and 36% open-box refurbishment write-down; evaluates 15% restocking recovery vs calibrated store-credit bonus.',
      storeName: 'VoltGrid Consumer Electronics',
      monthlyOrders: '850',
      aovDollars: '320.00',
      returnRatePct: '14.0',
      grossMarginPct: '48.0',
      returnShippingDollars: '24.00',
      restockableSalvagePct: '64.0',
      baselineRetentionPct: '10.0',
      exchangeSharePct: '24.0',
      storeCreditSharePct: '30.0',
      bonusCreditPct: '7.5',
      exchangeUpsellDollars: '35.00',
      restockingFeePct: '15.0',
      currentToolMonthlyDollars: '249.00',
    },
    'exchange-first': {
      key: 'exchange-first',
      label: 'Optimized Exchange-First Store (45% Exchange Conversion)',
      summaryNote:
        'Best-in-class Shopify DTC brand running delivery-date windows with 45% 1-click size/variant exchanges, 25% bonus store credit (70% total retention), and $18.50 upgrade upsell per swap.',
      storeName: 'StrideLab Exchange-First DTC',
      monthlyOrders: '1800',
      aovDollars: '148.00',
      returnRatePct: '20.0',
      grossMarginPct: '68.0',
      returnShippingDollars: '11.50',
      restockableSalvagePct: '85.0',
      baselineRetentionPct: '18.0',
      exchangeSharePct: '45.0',
      storeCreditSharePct: '25.0',
      bonusCreditPct: '12.5',
      exchangeUpsellDollars: '18.50',
      restockingFeePct: '8.0',
      currentToolMonthlyDollars: '179.00',
    },
  };

  /**
   * Computes exact BigInt integer-cent Return-to-Exchange, Shipping + COGS Salvage, and Margin Recovery metrics.
   */
  function calculateRetentionModel(input) {
    const storeName = sanitizeStoreName(input.storeName);
    const monthlyOrders = clampBigInt(
      parseDecimalToScaledBigInt(input.monthlyOrders, 0),
      1n,
      10_000_000n,
    );
    const aovCents = clampBigInt(toCentsBigInt(input.aovDollars), 100n, 100_000_000n);
    const returnRateScaled = toScaledPercentBigInt(input.returnRatePct, 0, 100);
    const grossMarginScaled = toScaledPercentBigInt(input.grossMarginPct, 1, 99);
    const cogsScaled = PERCENT_SCALE - grossMarginScaled;

    const returnShippingCentsPerRma = clampBigInt(
      toCentsBigInt(
        input.returnShippingDollars !== undefined ? input.returnShippingDollars : '0.00',
      ),
      0n,
      50_000n,
    );
    const restockableSalvageScaled = toScaledPercentBigInt(
      input.restockableSalvagePct !== undefined ? input.restockableSalvagePct : '100.0',
      0,
      100,
    );
    const unsalvageableCogsRateScaled = PERCENT_SCALE - restockableSalvageScaled;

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
    const baselineRefundRmas = monthlyRmas - baselineRetainedRmas;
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

    // 4. Return Shipping & COGS Salvage Breakdown (exact BigInt integer cents)
    const totalReturnShippingCents = monthlyRmas * returnShippingCentsPerRma;
    const baselineRefundShippingBurnCents = baselineRefundRmas * returnShippingCentsPerRma;
    const fairReturnRefundShippingBurnCents = refundRmas * returnShippingCentsPerRma;
    const retainedOrderShippingCents = (exchangeRmas + storeCreditRmas) * returnShippingCentsPerRma;

    const totalReturnedCogsCents = multiplyBigIntByScaledPercentHalfUp(
      totalReturnMerchandiseCents,
      cogsScaled,
    );
    const restockableCogsSalvageCents = multiplyBigIntByScaledPercentHalfUp(
      totalReturnedCogsCents,
      restockableSalvageScaled,
    );
    const unsalvageableCogsWriteDownCents = totalReturnedCogsCents - restockableCogsSalvageCents;

    const baselineRefundCogsCents = multiplyBigIntByScaledPercentHalfUp(
      baselineCashRefundedCents,
      cogsScaled,
    );
    const baselineRefundWriteDownCents = multiplyBigIntByScaledPercentHalfUp(
      baselineRefundCogsCents,
      unsalvageableCogsRateScaled,
    );
    const fairReturnRefundCogsCents = multiplyBigIntByScaledPercentHalfUp(
      refundMerchandiseCents,
      cogsScaled,
    );
    const fairReturnRefundWriteDownCents = multiplyBigIntByScaledPercentHalfUp(
      fairReturnRefundCogsCents,
      unsalvageableCogsRateScaled,
    );

    // 5. Incremental margin & software cost comparison (zero double-counting)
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

    const baselineLostGrossProfitCents = multiplyBigIntByScaledPercentHalfUp(
      baselineCashRefundedCents,
      grossMarginScaled,
    );
    const baselineMonthlyTotalReturnDrainCents =
      baselineLostGrossProfitCents +
      totalReturnShippingCents +
      unsalvageableCogsWriteDownCents +
      currentToolMonthlyCents;
    const fairReturnMonthlyTotalReturnDrainCents =
      baselineMonthlyTotalReturnDrainCents - netMonthlyMarginGainCents;
    const returnDrainReductionBps = computeBasisPointsBigInt(
      netMonthlyMarginGainCents,
      baselineMonthlyTotalReturnDrainCents,
    );

    // Exact BigInt Break-Even Bonus Credit % ceiling: (GM% - Restocking%) / COGS%
    const breakEvenBonusCreditBps =
      grossMarginScaled <= restockingFeeScaled || cogsScaled <= 0n
        ? 0n
        : divideBigIntHalfUp(
            (grossMarginScaled - restockingFeeScaled) * BASIS_POINTS_SCALE,
            cogsScaled,
          );

    const annualRetainedRevenueCents = fairReturnTotalRevenueImpactCents * 12n;
    const annualIncrementalRevenueCents = (incrementalRetainedRevenueCents + exchangeUpsellCents) * 12n;
    const annualNetMarginGainCents = netMonthlyMarginGainCents * 12n;
    const annualSoftwareSavingsCents = monthlySoftwareSavingsCents * 12n;
    const annualReturnShippingCents = totalReturnShippingCents * 12n;
    const annualUnsalvageableCogsWriteDownCents = unsalvageableCogsWriteDownCents * 12n;

    return {
      storeName,
      monthlyOrders,
      aovCents,
      monthlyRmas,
      grossMarginScaled,
      cogsScaled,
      returnShippingCentsPerRma,
      restockableSalvageScaled,
      unsalvageableCogsRateScaled,
      exchangeShareScaled,
      storeCreditShareScaled,
      bonusCreditScaled,
      restockingFeeScaled,
      shareClamped,
      totalReturnMerchandiseCents,
      baselineRetainedRmas,
      baselineRefundRmas,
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
      totalReturnShippingCents,
      baselineRefundShippingBurnCents,
      fairReturnRefundShippingBurnCents,
      retainedOrderShippingCents,
      totalReturnedCogsCents,
      restockableCogsSalvageCents,
      unsalvageableCogsWriteDownCents,
      baselineRefundWriteDownCents,
      fairReturnRefundWriteDownCents,
      baselineLostGrossProfitCents,
      baselineMonthlyTotalReturnDrainCents,
      fairReturnMonthlyTotalReturnDrainCents,
      returnDrainReductionBps,
      breakEvenBonusCreditBps,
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
      annualReturnShippingCents,
      annualUnsalvageableCogsWriteDownCents,
    };
  }

  /**
   * Interpolates the BigInt adoption multiplier (basis points) for any configured bonus store-credit %.
   */
  function getAdoptionFactorBps(bonusScaled) {
    if (bonusScaled <= BONUS_CANDIDATES[0].bonusScaled) {
      return BONUS_CANDIDATES[0].factorBps;
    }
    const last = BONUS_CANDIDATES[BONUS_CANDIDATES.length - 1];
    if (bonusScaled >= last.bonusScaled) {
      return last.factorBps;
    }
    for (let i = 0; i < BONUS_CANDIDATES.length - 1; i++) {
      const lo = BONUS_CANDIDATES[i];
      const hi = BONUS_CANDIDATES[i + 1];
      if (bonusScaled >= lo.bonusScaled && bonusScaled <= hi.bonusScaled) {
        const span = hi.bonusScaled - lo.bonusScaled;
        const offset = bonusScaled - lo.bonusScaled;
        const deltaFactor = hi.factorBps - lo.factorBps;
        return lo.factorBps + divideBigIntHalfUp(offset * deltaFactor, span);
      }
    }
    return BASIS_POINTS_SCALE;
  }

  /**
   * Evaluates candidate Bonus Store Credit tiers (0%..20%) in pure BigInt to recommend the
   * exact net-margin-maximizing bonus store-credit percentage.
   */
  function recommendOptimalBonusCredit(input, baseResult) {
    const base = baseResult || calculateRetentionModel(input);
    const currentFactorBps = getAdoptionFactorBps(base.bonusCreditScaled);
    const maxAllowedCreditScaled =
      PERCENT_SCALE > base.exchangeShareScaled ? PERCENT_SCALE - base.exchangeShareScaled : 0n;
    // Safety guardrail: keep recommended bonus <= 75% of theoretical break-even ceiling
    const safeCeilingBps = divideBigIntHalfUp(base.breakEvenBonusCreditBps * 75n, 100n);

    let bestRow = null;
    const rows = BONUS_CANDIDATES.map(function (cand) {
      let projectedShareScaled =
        base.storeCreditShareScaled === 0n
          ? 0n
          : divideBigIntHalfUp(base.storeCreditShareScaled * cand.factorBps, currentFactorBps);
      if (projectedShareScaled > maxAllowedCreditScaled) {
        projectedShareScaled = maxAllowedCreditScaled;
      }

      const simInput = Object.assign({}, input, {
        bonusCreditPct: cand.bonusPctStr,
        storeCreditSharePct: formatScaledPercentOneDecimal(projectedShareScaled),
      });
      const sim = calculateRetentionModel(simInput);
      const candBps = divideBigIntHalfUp(cand.bonusScaled, 100n); // 100_000n -> 1000n bps (10.00%)
      const withinSafetyGuard = candBps === 0n || candBps <= safeCeilingBps;

      const row = {
        bonusPctStr: cand.bonusPctStr,
        bonusScaled: cand.bonusScaled,
        bonusBps: candBps,
        projectedShareScaled,
        projectedShareBps: computeBasisPointsBigInt(projectedShareScaled, PERCENT_SCALE),
        bonusCreditCogsCostCents: sim.bonusCreditCogsCostCents,
        netMonthlyMarginGainCents: sim.netMonthlyMarginGainCents,
        annualNetMarginGainCents: sim.annualNetMarginGainCents,
        deltaVsCurrentMonthlyCents: sim.netMonthlyMarginGainCents - base.netMonthlyMarginGainCents,
        withinSafetyGuard,
        isCurrent: cand.bonusScaled === base.bonusCreditScaled,
        isOptimal: false,
      };

      if (withinSafetyGuard) {
        if (
          !bestRow ||
          row.netMonthlyMarginGainCents > bestRow.netMonthlyMarginGainCents
        ) {
          bestRow = row;
        }
      }
      return row;
    });

    if (!bestRow && rows.length > 0) {
      bestRow = rows[0];
    }
    if (bestRow) {
      bestRow.isOptimal = true;
    }

    return {
      recommendedBonusPctStr: bestRow ? bestRow.bonusPctStr : '10.0',
      recommendedBonusBps: bestRow ? bestRow.bonusBps : 1000n,
      recommendedNetMonthlyMarginCents: bestRow
        ? bestRow.netMonthlyMarginGainCents
        : base.netMonthlyMarginGainCents,
      recommendedAnnualMarginCents: bestRow
        ? bestRow.annualNetMarginGainCents
        : base.annualNetMarginGainCents,
      additionalMonthlyLiftCents: bestRow
        ? bestRow.netMonthlyMarginGainCents - base.netMonthlyMarginGainCents
        : 0n,
      breakEvenBonusCreditBps: base.breakEvenBonusCreditBps,
      safeCeilingBps,
      rows,
    };
  }

  /**
   * Builds a clean, JSON-serializable CFO Return Economics Report (all BigInt values serialized cleanly).
   */
  function buildCfoJsonReport(input, res, optimizer, presetLabel) {
    const opt = optimizer || recommendOptimalBonusCredit(input, res);
    return {
      schemaVersion: WORKBENCH_VERSION,
      product: 'FairReturn — Shopify Return Policy & Margin Recovery Workbench',
      license: 'MIT Open Source',
      zeroFloatDrift: true,
      generatedAt: new Date().toISOString(),
      storeName: res.storeName,
      presetLabel: presetLabel || 'Custom Store Configuration',
      links: {
        repository: 'https://github.com/NGrey9/fairreturn',
        liveWorkbench: 'https://ngrey9.github.io/fairreturn/',
        studio: 'https://ngrey9.github.io/veristack-studio/',
      },
      inputs: {
        monthlyOrders: res.monthlyOrders.toString(),
        aovUsd: formatCentsBigInt(res.aovCents),
        returnRatePct: String(input.returnRatePct || '0'),
        grossMarginPct: String(input.grossMarginPct || '0'),
        returnShippingUsdPerRma: formatCentsBigInt(res.returnShippingCentsPerRma),
        restockableSalvagePct: String(input.restockableSalvagePct || '100'),
        baselineRetentionPct: String(input.baselineRetentionPct || '0'),
        targetExchangeSharePct: String(input.exchangeSharePct || '0'),
        targetStoreCreditSharePct: String(input.storeCreditSharePct || '0'),
        bonusStoreCreditPct: String(input.bonusCreditPct || '0'),
        exchangeUpsellUsd: String(input.exchangeUpsellDollars || '0'),
        restockingFeePct: String(input.restockingFeePct || '0'),
        currentReturnsAppMonthlyUsd: formatCentsBigInt(res.currentToolMonthlyCents),
      },
      summary: {
        monthlyRmas: res.monthlyRmas.toString(),
        recommendedFairReturnPlan: res.fairReturnPlanName,
        netMarginRecoveredMonthlyCents: res.netMonthlyMarginGainCents.toString(),
        netMarginRecoveredMonthlyUsd: formatCentsBigInt(res.netMonthlyMarginGainCents),
        netMarginRecoveredAnnualCents: res.annualNetMarginGainCents.toString(),
        netMarginRecoveredAnnualUsd: formatCentsBigInt(res.annualNetMarginGainCents),
        retainedPlusUpsellMonthlyUsd: formatCentsBigInt(res.fairReturnTotalRevenueImpactCents),
        retainedPlusUpsellAnnualUsd: formatCentsBigInt(res.annualRetainedRevenueCents),
        baselineRetentionRate: formatBasisPointsPercent(res.baselineRetentionBps),
        fairReturnRetentionRate: formatBasisPointsPercent(res.fairReturnRetentionBps),
        monthlyCashRefundReductionUsd: formatCentsBigInt(
          res.baselineCashRefundedCents - res.fairReturnNetCashRefundedCents,
        ),
        annualSoftwareSavingsUsd: formatCentsBigInt(res.annualSoftwareSavingsCents),
      },
      shippingAndCogsSalvage: {
        monthlyReturnShippingUsd: formatCentsBigInt(res.totalReturnShippingCents),
        annualReturnShippingUsd: formatCentsBigInt(res.annualReturnShippingCents),
        cashRefundShippingBurnUsd: formatCentsBigInt(res.fairReturnRefundShippingBurnCents),
        retainedOrderShippingUsd: formatCentsBigInt(res.retainedOrderShippingCents),
        totalReturnedCogsUsd: formatCentsBigInt(res.totalReturnedCogsCents),
        restockableCogsSalvageUsd: formatCentsBigInt(res.restockableCogsSalvageCents),
        unsalvageableCogsWriteDownUsd: formatCentsBigInt(res.unsalvageableCogsWriteDownCents),
        annualUnsalvageableCogsWriteDownUsd: formatCentsBigInt(
          res.annualUnsalvageableCogsWriteDownCents,
        ),
        baselineMonthlyTotalReturnDrainUsd: formatCentsBigInt(
          res.baselineMonthlyTotalReturnDrainCents,
        ),
        fairReturnMonthlyTotalReturnDrainUsd: formatCentsBigInt(
          res.fairReturnMonthlyTotalReturnDrainCents,
        ),
        returnDrainReductionPct: formatBasisPointsPercent(res.returnDrainReductionBps),
      },
      optimalBonusStoreCredit: {
        recommendedBonusPct: opt.recommendedBonusPctStr + '%',
        breakEvenCeilingPct: formatBasisPointsPercent(opt.breakEvenBonusCreditBps),
        projectedNetMonthlyMarginUsd: formatCentsBigInt(opt.recommendedNetMonthlyMarginCents),
        projectedAnnualMarginUsd: formatCentsBigInt(opt.recommendedAnnualMarginCents),
        additionalMonthlyLiftVsCurrentUsd: formatCentsBigInt(opt.additionalMonthlyLiftCents),
        sensitivityCurve: opt.rows.map(function (r) {
          return {
            bonusCreditPct: r.bonusPctStr + '%',
            projectedStoreCreditShare: formatBasisPointsPercent(r.projectedShareBps),
            bonusCogsCostMonthlyUsd: formatCentsBigInt(r.bonusCreditCogsCostCents),
            netMonthlyMarginUsd: formatCentsBigInt(r.netMonthlyMarginGainCents),
            annualNetMarginUsd: formatCentsBigInt(r.annualNetMarginGainCents),
            isOptimal: r.isOptimal,
            withinSafetyGuard: r.withinSafetyGuard,
          };
        }),
      },
    };
  }

  /**
   * Builds a standalone, board-ready Printable CFO Return Economics Report (.html).
   * - Strict CSP: script-src 'none', object-src 'none', base-uri 'none', form-action 'none'.
   * - Zero inline event handlers, zero inline style attributes, 100% escapeHtml on every value.
   */
  function buildCfoPrintableHtml(input, res, optimizer, presetLabel) {
    const opt = optimizer || recommendOptimalBonusCredit(input, res);
    const report = buildCfoJsonReport(input, res, opt, presetLabel);

    const optRowsHtml = opt.rows
      .map(function (r) {
        const tag = r.isOptimal
          ? '<span class="pill pill-emerald">OPTIMAL</span>'
          : r.isCurrent
            ? '<span class="pill pill-sky">CURRENT</span>'
            : r.withinSafetyGuard
              ? '<span class="pill pill-neutral">SAFE</span>'
              : '<span class="pill pill-amber">HIGH COGS</span>';
        return (
          '<tr>' +
          '<td><strong>' + escapeHtml(r.bonusPctStr + '%') + '</strong></td>' +
          '<td class="num">' + escapeHtml(formatBasisPointsPercent(r.projectedShareBps)) + '</td>' +
          '<td class="num">' + escapeHtml(formatCentsBigInt(r.bonusCreditCogsCostCents)) + '</td>' +
          '<td class="num">' + escapeHtml(formatCentsBigInt(r.netMonthlyMarginGainCents)) + '</td>' +
          '<td class="num">' + escapeHtml(formatCentsBigInt(r.annualNetMarginGainCents)) + '</td>' +
          '<td>' + tag + '</td>' +
          '</tr>'
        );
      })
      .join('\n');

    const pnlRows = [
      [
        'Monthly Return Merchandise Pool',
        formatCentsBigInt(res.totalReturnMerchandiseCents),
        formatCentsBigInt(res.totalReturnMerchandiseCents),
        formatBigIntWithCommas(res.monthlyRmas) + ' RMAs / month',
      ],
      [
        'Merchandise Revenue Retained',
        formatCentsBigInt(res.baselineRetainedRevenueCents) + ' (' + formatBasisPointsPercent(res.baselineRetentionBps) + ')',
        formatCentsBigInt(res.fairReturnRetainedRevenueCents) + ' (' + formatBasisPointsPercent(res.fairReturnRetentionBps) + ')',
        '+' + formatCentsBigInt(res.incrementalRetainedRevenueCents) + ' / mo',
      ],
      [
        'Instant Exchange Upsell Revenue',
        '$0.00',
        formatCentsBigInt(res.exchangeUpsellCents),
        formatBigIntWithCommas(res.exchangeRmas) + ' instant exchanges / mo',
      ],
      [
        'Return Shipping & Warehouse Handling',
        '-' + formatCentsBigInt(res.totalReturnShippingCents),
        '-' + formatCentsBigInt(res.totalReturnShippingCents),
        'Refund burn ' + formatCentsBigInt(res.fairReturnRefundShippingBurnCents) + ' · Retained orders ' + formatCentsBigInt(res.retainedOrderShippingCents),
      ],
      [
        'Restockable COGS Salvage vs. Write-Down',
        formatCentsBigInt(res.restockableCogsSalvageCents) + ' salvaged',
        '-' + formatCentsBigInt(res.unsalvageableCogsWriteDownCents) + ' write-down',
        'Returned COGS pool ' + formatCentsBigInt(res.totalReturnedCogsCents),
      ],
      [
        'Bonus Store Credit Cost (COGS Basis)',
        '$0.00',
        '-' + formatCentsBigInt(res.bonusCreditCogsCostCents),
        'Face bonus ' + formatCentsBigInt(res.bonusCreditFaceValueCents) + ' on eligible merchandise only',
      ],
      [
        'Restocking Fees Recovered (Refunds Only)',
        '$0.00',
        formatCentsBigInt(res.restockingFeesRecoveredCents),
        'Waived on exchanges & credit (' + formatBigIntWithCommas(res.refundRmas) + ' cash refunds)',
      ],
      [
        'Returns Platform Software Fee',
        formatCentsBigInt(res.currentToolMonthlyCents),
        formatCentsBigInt(res.fairReturnPlanMonthlyCents),
        formatCentsBigInt(res.monthlySoftwareSavingsCents) + '/mo (' + res.fairReturnPlanName + ')',
      ],
      [
        'Net Margin Recovered (Monthly / Annual)',
        'Baseline Drain ' + formatCentsBigInt(res.baselineMonthlyTotalReturnDrainCents) + '/mo',
        formatCentsBigInt(res.netMonthlyMarginGainCents) + ' / mo',
        formatCentsBigInt(res.annualNetMarginGainCents) + ' / year',
      ],
    ];

    const pnlRowsHtml = pnlRows
      .map(function (r) {
        return (
          '<tr>' +
          '<td><strong>' + escapeHtml(r[0]) + '</strong></td>' +
          '<td class="num">' + escapeHtml(r[1]) + '</td>' +
          '<td class="num">' + escapeHtml(r[2]) + '</td>' +
          '<td>' + escapeHtml(r[3]) + '</td>' +
          '</tr>'
        );
      })
      .join('\n');

    return [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="UTF-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
      "  <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none';\">",
      '  <title>FairReturn CFO Return Economics Report — ' + escapeHtml(report.storeName) + '</title>',
      '  <style>',
      '    body{margin:0;padding:28px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0f172a;background:#ffffff;line-height:1.55;}',
      '    .sheet{max-width:960px;margin:0 auto;}',
      '    .top{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:2px solid #cbd5e1;padding-bottom:16px;margin-bottom:20px;flex-wrap:wrap;}',
      '    .kicker{font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#059669;}',
      '    h1{margin:4px 0 6px;font-size:24px;}',
      '    h2{margin:24px 0 10px;font-size:16px;border-bottom:1px solid #e2e8f0;padding-bottom:6px;}',
      '    .meta{font-size:13px;color:#475569;}',
      '    .hero-box{text-align:right;min-width:190px;padding:12px 16px;border-radius:10px;border:2px solid #059669;background:#ecfdf5;}',
      '    .hero-num{font-size:26px;font-weight:800;color:#047857;line-height:1.1;}',
      '    .hero-lbl{font-size:12px;font-weight:600;color:#065f46;}',
      '    .kpi-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:16px 0;}',
      '    .kpi{border:1px solid #cbd5e1;border-radius:8px;padding:12px;background:#f8fafc;}',
      '    .kpi-l{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#475569;font-weight:700;}',
      '    .kpi-v{font-size:18px;font-weight:800;color:#0f172a;margin:4px 0 2px;}',
      '    .kpi-s{font-size:12px;color:#475569;}',
      '    table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px;}',
      '    th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e2e8f0;vertical-align:top;}',
      '    th{background:#f1f5f9;font-size:11px;text-transform:uppercase;color:#475569;}',
      '    .num{font-variant-numeric:tabular-nums;white-space:nowrap;}',
      '    .pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;}',
      '    .pill-emerald{background:#d1fae5;color:#065f46;}',
      '    .pill-sky{background:#e0f2fe;color:#075985;}',
      '    .pill-amber{background:#fef3c7;color:#92400e;}',
      '    .pill-neutral{background:#f1f5f9;color:#334155;}',
      '    .footer{margin-top:28px;padding-top:14px;border-top:1px solid #e2e8f0;font-size:12.5px;color:#475569;}',
      '    @media (max-width:680px){.kpi-grid{grid-template-columns:1fr;}}',
      '  </style>',
      '</head>',
      '<body>',
      '  <main class="sheet">',
      '    <div class="top">',
      '      <div>',
      '        <div class="kicker">FairReturn v' + escapeHtml(WORKBENCH_VERSION) + ' · CFO Return Economics Report</div>',
      '        <h1>' + escapeHtml(report.storeName) + '</h1>',
      '        <div class="meta">Scenario: ' + escapeHtml(report.presetLabel) + ' · Generated: ' + escapeHtml(report.generatedAt) + ' · Exact BigInt Cents (0 Float Drift)</div>',
      '      </div>',
      '      <div class="hero-box">',
      '        <div class="hero-lbl">Annualized Net Margin Recovered</div>',
      '        <div class="hero-num">' + escapeHtml(report.summary.netMarginRecoveredAnnualUsd) + '</div>',
      '        <div class="hero-lbl">' + escapeHtml(report.summary.netMarginRecoveredMonthlyUsd) + ' / mo · ' + escapeHtml(report.summary.recommendedFairReturnPlan) + '</div>',
      '      </div>',
      '    </div>',
      '    <div class="kpi-grid">',
      '      <div class="kpi"><div class="kpi-l">Net Margin Recovered / Mo</div><div class="kpi-v">' + escapeHtml(report.summary.netMarginRecoveredMonthlyUsd) + '</div><div class="kpi-s">Drain reduced by ' + escapeHtml(report.shippingAndCogsSalvage.returnDrainReductionPct) + '</div></div>',
      '      <div class="kpi"><div class="kpi-l">Return Shipping + Write-Down</div><div class="kpi-v">' + escapeHtml(report.shippingAndCogsSalvage.monthlyReturnShippingUsd) + ' + ' + escapeHtml(report.shippingAndCogsSalvage.unsalvageableCogsWriteDownUsd) + '</div><div class="kpi-s">COGS Salvaged: ' + escapeHtml(report.shippingAndCogsSalvage.restockableCogsSalvageUsd) + ' / mo</div></div>',
      '      <div class="kpi"><div class="kpi-l">Optimal Bonus Store Credit %</div><div class="kpi-v">' + escapeHtml(report.optimalBonusStoreCredit.recommendedBonusPct) + '</div><div class="kpi-s">Break-even ceiling: ' + escapeHtml(report.optimalBonusStoreCredit.breakEvenCeilingPct) + '</div></div>',
      '    </div>',
      '    <h2>1. Monthly Return P&amp;L &amp; Logistics Breakdown</h2>',
      '    <table><thead><tr><th>Financial Metric</th><th>Current Baseline</th><th>With FairReturn</th><th>Impact / Notes</th></tr></thead><tbody>',
      pnlRowsHtml,
      '    </tbody></table>',
      '    <h2>2. Bonus Store-Credit % Margin Sensitivity Curve</h2>',
      '    <table><thead><tr><th>Bonus Offer</th><th>Projected Credit Share</th><th>Bonus COGS / Mo</th><th>Net Margin / Mo</th><th>Annualized Lift</th><th>Status</th></tr></thead><tbody>',
      optRowsHtml,
      '    </tbody></table>',
      '    <div class="footer">Generated 100% locally in-browser by <strong>FairReturn</strong> (MIT Open Source · <a href="https://github.com/NGrey9/fairreturn">github.com/NGrey9/fairreturn</a>). Need a fixed-scope Shopify Plus or 3PL return rollout? Visit <a href="https://ngrey9.github.io/veristack-studio/">VeriStack Studio</a>.</div>',
      '  </main>',
      '</body>',
      '</html>',
    ].join('\n');
  }

  // Export pure BigInt calculator & report functions for Node.js regression tests
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      WORKBENCH_VERSION,
      PRESETS,
      escapeHtml,
      sanitizeStoreName,
      divideBigIntHalfUp,
      parseDecimalToScaledBigInt,
      toCentsBigInt,
      formatCentsBigInt,
      formatBasisPointsPercent,
      calculateRetentionModel,
      recommendOptimalBonusCredit,
      buildCfoJsonReport,
      buildCfoPrintableHtml,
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

  function triggerFileDownload(filename, mimeType, content) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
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
    const logisticsEl = document.getElementById('calc-logistics-summary');
    const optimizerBody = document.getElementById('calc-optimizer-body');
    const breakEvenNote = document.getElementById('calc-breakeven-note');
    const breakdownBody = document.getElementById('calc-breakdown-body');
    const presetContextNote = document.getElementById('preset-context-note');
    if (!form || !verdictEl || !summaryEl || !breakdownBody) return;

    const fieldMap = {
      storeName: document.getElementById('input-store-name'),
      monthlyOrders: document.getElementById('input-monthly-orders'),
      aovDollars: document.getElementById('input-aov'),
      returnRatePct: document.getElementById('input-return-rate'),
      grossMarginPct: document.getElementById('input-gross-margin'),
      returnShippingDollars: document.getElementById('input-return-shipping'),
      restockableSalvagePct: document.getElementById('input-salvage-rate'),
      baselineRetentionPct: document.getElementById('input-baseline-retention'),
      exchangeSharePct: document.getElementById('input-exchange-share'),
      storeCreditSharePct: document.getElementById('input-store-credit-share'),
      bonusCreditPct: document.getElementById('input-bonus-credit'),
      exchangeUpsellDollars: document.getElementById('input-exchange-upsell'),
      restockingFeePct: document.getElementById('input-restocking-fee'),
      currentToolMonthlyDollars: document.getElementById('input-current-tool'),
    };

    const presetButtons = Array.from(document.querySelectorAll('[data-preset]'));
    let activePresetKey = 'apparel';
    let latestState = null;

    function setActivePresetUi(presetKey) {
      activePresetKey = presetKey || '';
      presetButtons.forEach(function (btn) {
        const isActive = btn.getAttribute('data-preset') === activePresetKey;
        btn.classList.toggle('is-active', isActive);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      });
      if (presetContextNote) {
        const preset = activePresetKey ? PRESETS[activePresetKey] : null;
        presetContextNote.textContent = preset
          ? 'Loaded Preset: ' + preset.label + ' — ' + preset.summaryNote
          : 'Custom Store Policy Configuration — Live BigInt calculation active.';
      }
    }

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
      setActivePresetUi(p.key);
      renderResult();
    }

    function renderResult() {
      const inputs = readInputs();
      const res = calculateRetentionModel(inputs);
      const opt = recommendOptimalBonusCredit(inputs, res);
      const presetLabel = activePresetKey && PRESETS[activePresetKey]
        ? PRESETS[activePresetKey].label
        : 'Custom Store Configuration';
      latestState = { inputs, res, opt, presetLabel };

      // 1. Verdict Banner
      verdictEl.className = 'verdict-banner' + (res.shareClamped ? ' verdict-warn' : '');
      const verdictMain = createEl('div', 'verdict-main');
      verdictMain.appendChild(
        createEl(
          'span',
          'badge ' + (res.shareClamped ? 'badge-warn' : 'badge-pass'),
          res.shareClamped ? 'SHARES CLAMPED TO 100%' : 'BIGINT EXACT · v' + WORKBENCH_VERSION,
        ),
      );
      verdictMain.appendChild(
        createEl(
          'span',
          'verdict-title',
          res.storeName +
            ' · ' +
            res.fairReturnPlanName +
            ' · Annual Net Margin Recovered: ' +
            formatCentsBigInt(res.annualNetMarginGainCents),
        ),
      );

      const verdictMetrics = createEl('div', 'verdict-metrics tabular');
      verdictMetrics.appendChild(
        createEl('span', '', 'Monthly RMAs: ' + formatBigIntWithCommas(res.monthlyRmas)),
      );
      verdictMetrics.appendChild(
        createEl('span', '', 'Retention: ' + formatBasisPointsPercent(res.fairReturnRetentionBps)),
      );
      verdictMetrics.appendChild(
        createEl('span', '', 'Optimal Bonus Credit: ' + opt.recommendedBonusPctStr + '%'),
      );
      verdictEl.replaceChildren(verdictMain, verdictMetrics);

      // 2. 6-Card Executive KPI Grid
      const cards = [
        {
          label: 'Net Margin Recovered / Month',
          value: formatCentsBigInt(res.netMonthlyMarginGainCents),
          detail:
            'Cuts total monthly return drain by ' +
            formatBasisPointsPercent(res.returnDrainReductionBps) +
            ' (after bonus COGS & SaaS)',
          accent: true,
        },
        {
          label: 'Net Margin Recovered / Year (12 Mo)',
          value: formatCentsBigInt(res.annualNetMarginGainCents),
          detail:
            'Annualized retained + exchange upsell revenue: ' +
            formatCentsBigInt(res.annualRetainedRevenueCents),
          accent: true,
        },
        {
          label: 'Recommended Optimal Bonus Credit %',
          value: opt.recommendedBonusPctStr + '% Bonus',
          detail:
            'Break-even ceiling: ' +
            formatBasisPointsPercent(opt.breakEvenBonusCreditBps) +
            ' · Optimal lifts margin to ' +
            formatCentsBigInt(opt.recommendedNetMonthlyMarginCents) +
            '/mo',
          accent: true,
        },
        {
          label: 'Return Shipping + COGS Write-Down / Mo',
          value: formatCentsBigInt(
            res.totalReturnShippingCents + res.unsalvageableCogsWriteDownCents,
          ),
          detail:
            'Shipping ' +
            formatCentsBigInt(res.totalReturnShippingCents) +
            ' + Unsalvageable COGS ' +
            formatCentsBigInt(res.unsalvageableCogsWriteDownCents),
          accent: false,
        },
        {
          label: 'Monthly Retained + Upsell Revenue',
          value: formatCentsBigInt(res.fairReturnTotalRevenueImpactCents),
          detail:
            'Exchanges ' +
            formatCentsBigInt(res.exchangeMerchandiseCents) +
            ' + Credit ' +
            formatCentsBigInt(res.storeCreditMerchandiseCents) +
            ' + Upsell ' +
            formatCentsBigInt(res.exchangeUpsellCents),
          accent: false,
        },
        {
          label: 'Cash Refund Reduction & 12-Mo SaaS Savings',
          value: formatCentsBigInt(
            res.baselineCashRefundedCents - res.fairReturnNetCashRefundedCents,
          ),
          detail:
            '12-mo tool savings: ' +
            formatCentsBigInt(res.annualSoftwareSavingsCents) +
            ' (' +
            res.fairReturnPlanName +
            ' vs ' +
            formatCentsBigInt(res.currentToolMonthlyCents) +
            '/mo)',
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

      // 3. Return Shipping & COGS Salvage 4-Card Breakdown
      if (logisticsEl) {
        const logItems = [
          {
            label: 'Return Shipping & 3PL Handling / Mo',
            value: formatCentsBigInt(res.totalReturnShippingCents),
            note:
              'Cash refund burn: ' +
              formatCentsBigInt(res.fairReturnRefundShippingBurnCents) +
              ' · Retained orders: ' +
              formatCentsBigInt(res.retainedOrderShippingCents),
          },
          {
            label: 'Restockable COGS Salvage Value',
            value: formatCentsBigInt(res.restockableCogsSalvageCents),
            note:
              formatBasisPointsPercent(
                computeBasisPointsBigInt(res.restockableSalvageScaled, PERCENT_SCALE),
              ) +
              ' of ' +
              formatCentsBigInt(res.totalReturnedCogsCents) +
              ' returned COGS',
          },
          {
            label: 'Wardrobing / Open-Box COGS Write-Down',
            value: formatCentsBigInt(res.unsalvageableCogsWriteDownCents),
            note:
              'Annual shrinkage: ' +
              formatCentsBigInt(res.annualUnsalvageableCogsWriteDownCents) +
              ' · Cash-refund share: ' +
              formatCentsBigInt(res.fairReturnRefundWriteDownCents) +
              '/mo',
          },
          {
            label: 'Total Monthly Return Drain (Before -> After)',
            value: formatCentsBigInt(res.fairReturnMonthlyTotalReturnDrainCents),
            note:
              'Down from ' +
              formatCentsBigInt(res.baselineMonthlyTotalReturnDrainCents) +
              '/mo (-' +
              formatBasisPointsPercent(res.returnDrainReductionBps) +
              ')',
          },
        ];
        const logNodes = logItems.map(function (item) {
          const box = createEl('div', 'logistics-card');
          box.appendChild(createEl('div', 'summary-card-label', item.label));
          box.appendChild(createEl('div', 'logistics-value tabular', item.value));
          box.appendChild(createEl('div', 'summary-card-detail', item.note));
          return box;
        });
        logisticsEl.replaceChildren(...logNodes);
      }

      // 4. Bonus Store-Credit % Optimizer Sensitivity Table
      if (breakEvenNote) {
        breakEvenNote.textContent =
          'Recommended: ' +
          opt.recommendedBonusPctStr +
          '% · Exact Break-Even Ceiling: ' +
          formatBasisPointsPercent(opt.breakEvenBonusCreditBps);
      }
      if (optimizerBody) {
        const optRows = opt.rows.map(function (r) {
          const tr = createEl('tr', r.isOptimal ? 'row-optimal' : '');
          tr.appendChild(createEl('td', 'tabular cell-strong', r.bonusPctStr + '%'));
          tr.appendChild(
            createEl('td', 'tabular', formatBasisPointsPercent(r.projectedShareBps)),
          );
          tr.appendChild(
            createEl('td', 'tabular', '-' + formatCentsBigInt(r.bonusCreditCogsCostCents)),
          );
          tr.appendChild(
            createEl(
              'td',
              'tabular ' + (r.isOptimal ? 'cell-emerald' : ''),
              formatCentsBigInt(r.netMonthlyMarginGainCents),
            ),
          );
          tr.appendChild(
            createEl('td', 'tabular', formatCentsBigInt(r.annualNetMarginGainCents)),
          );
          const statusTd = createEl('td');
          if (r.isOptimal) {
            statusTd.appendChild(createEl('span', 'badge badge-pass', 'OPTIMAL MARGIN'));
          } else if (r.isCurrent) {
            statusTd.appendChild(createEl('span', 'badge badge-info', 'CURRENT OFFER'));
          } else if (!r.withinSafetyGuard) {
            statusTd.appendChild(createEl('span', 'badge badge-warn', 'HIGH COGS RISK'));
          } else {
            statusTd.appendChild(createEl('span', 'badge badge-neutral', 'SAFE'));
          }
          tr.appendChild(statusTd);
          return tr;
        });
        optimizerBody.replaceChildren(...optRows);
      }

      // 5. Detailed Monthly P&L Comparison Table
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
          'Return Shipping & 3PL Handling Cost',
          '-' + formatCentsBigInt(res.totalReturnShippingCents),
          '-' + formatCentsBigInt(res.totalReturnShippingCents),
          'Cash-refund burn drops ' +
            formatCentsBigInt(res.baselineRefundShippingBurnCents) +
            ' -> ' +
            formatCentsBigInt(res.fairReturnRefundShippingBurnCents),
          false,
        ],
        [
          'COGS Salvage vs. Wardrobing Write-Down',
          '-' + formatCentsBigInt(res.unsalvageableCogsWriteDownCents) + ' write-down',
          formatCentsBigInt(res.restockableCogsSalvageCents) + ' salvaged',
          'Cash-refund shrinkage cut ' +
            formatCentsBigInt(res.baselineRefundWriteDownCents) +
            ' -> ' +
            formatCentsBigInt(res.fairReturnRefundWriteDownCents),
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
          'Net Margin Recovered (Monthly / Annual)',
          'Baseline Drain ' + formatCentsBigInt(res.baselineMonthlyTotalReturnDrainCents),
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

    presetButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        const key = btn.getAttribute('data-preset');
        if (key && PRESETS[key]) {
          applyPreset(key);
        }
      });
    });

    const btnReset = document.getElementById('btn-reset-calc');
    if (btnReset) {
      btnReset.addEventListener('click', function () {
        applyPreset('apparel');
      });
    }

    const btnApplyOptimal = document.getElementById('btn-apply-optimal-bonus');
    if (btnApplyOptimal) {
      btnApplyOptimal.addEventListener('click', function () {
        if (!latestState || !fieldMap.bonusCreditPct) return;
        fieldMap.bonusCreditPct.value = latestState.opt.recommendedBonusPctStr;
        const optRow = latestState.opt.rows.find(function (r) {
          return r.isOptimal;
        });
        if (optRow && fieldMap.storeCreditSharePct) {
          fieldMap.storeCreditSharePct.value = formatScaledPercentOneDecimal(
            optRow.projectedShareScaled,
          );
        }
        setActivePresetUi('');
        renderResult();
      });
    }

    const btnExportJson = document.getElementById('btn-export-json');
    if (btnExportJson) {
      btnExportJson.addEventListener('click', function () {
        if (!latestState) return;
        const report = buildCfoJsonReport(
          latestState.inputs,
          latestState.res,
          latestState.opt,
          latestState.presetLabel,
        );
        triggerFileDownload(
          'fairreturn-cfo-economics-report.json',
          'application/json;charset=utf-8',
          JSON.stringify(report, null, 2),
        );
      });
    }

    const btnExportHtml = document.getElementById('btn-export-html');
    if (btnExportHtml) {
      btnExportHtml.addEventListener('click', function () {
        if (!latestState) return;
        const htmlDoc = buildCfoPrintableHtml(
          latestState.inputs,
          latestState.res,
          latestState.opt,
          latestState.presetLabel,
        );
        triggerFileDownload(
          'fairreturn-cfo-economics-report.html',
          'text/html;charset=utf-8',
          htmlDoc,
        );
      });
    }

    const btnPrint = document.getElementById('btn-print-report');
    if (btnPrint) {
      btnPrint.addEventListener('click', function () {
        window.print();
      });
    }

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      renderResult();
    });
    form.addEventListener('input', function () {
      setActivePresetUi('');
      renderResult();
    });

    // Run initial calculation on load with DTC Apparel preset
    applyPreset('apparel');
  }

  document.addEventListener('DOMContentLoaded', function () {
    initMobileNav();
    initCalculator();
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
