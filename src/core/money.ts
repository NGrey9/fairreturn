/**
 * Exact integer-cent BigInt arithmetic with symmetric half-up rounding.
 * Guarantees zero IEEE-754 floating-point drift across exchange price diffs,
 * bonus store credit payouts, restocking fees, and retention analytics.
 */

function assertSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer, got: ${value}`);
  }
}

/**
 * Symmetric BigInt division with exact half-up rounding (ties round away from zero).
 * Mathematically exact for both even and odd positive/negative denominators:
 *   quotient = floor((2 * |num| + |den|) / (2 * |den|)) * sign
 */
export function divideBigIntHalfUp(numerator: bigint, denominator: bigint): bigint {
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
 * Expands a decimal or scientific-notation numeric string into a plain signed decimal string.
 */
function normalizeDecimalString(input: number | string): string {
  let raw: string;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new Error(`Non-finite numeric value: ${input}`);
    }
    raw = Object.is(input, -0) ? '0' : String(input);
  } else {
    raw = input.trim().replace(',', '.');
  }

  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(raw)) {
    throw new Error(`Invalid decimal numeric value: "${input}"`);
  }

  const negative = raw.startsWith('-');
  const unsigned = raw.replace(/^[+-]/, '');

  const [mantissa = '0', expStr] = unsigned.split(/[eE]/);
  const exp = expStr ? Number.parseInt(expStr, 10) : 0;

  const [intRaw = '0', fracRaw = ''] = mantissa.split('.');
  const rawDigits = `${intRaw}${fracRaw}`;
  const decimalPos = intRaw.length + exp;

  let rawPlain: string;
  if (decimalPos <= 0) {
    rawPlain = `0.${'0'.repeat(-decimalPos)}${rawDigits}`;
  } else if (decimalPos >= rawDigits.length) {
    rawPlain = `${rawDigits}${'0'.repeat(decimalPos - rawDigits.length)}`;
  } else {
    rawPlain = `${rawDigits.slice(0, decimalPos)}.${rawDigits.slice(decimalPos)}`;
  }

  const [pInt = '0', pFrac] = rawPlain.split('.');
  const cleanInt = pInt.replace(/^0+(?=\d)/, '') || '0';
  const plain = pFrac !== undefined ? `${cleanInt}.${pFrac}` : cleanInt;

  return negative && !/^0(\.0+)?$/.test(plain) ? `-${plain}` : plain;
}

/**
 * Parses a decimal string or number into an exact BigInt scaled by 10^scaleDecimals using half-up rounding.
 */
export function parseDecimalToScaledBigInt(
  amount: number | string,
  scaleDecimals: number,
): bigint {
  if (!Number.isInteger(scaleDecimals) || scaleDecimals < 0 || scaleDecimals > 12) {
    throw new Error(`Invalid scaleDecimals: ${scaleDecimals}`);
  }
  const normalized = normalizeDecimalString(amount);
  const negative = normalized.startsWith('-');
  const unsigned = negative ? normalized.slice(1) : normalized;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');

  const extraDigits = fracPart.length > scaleDecimals ? fracPart.length - scaleDecimals : 0;
  const paddedFrac = fracPart.padEnd(scaleDecimals, '0');
  const combinedDigits = BigInt(`${intPart}${paddedFrac}`);

  let scaled: bigint;
  if (extraDigits === 0) {
    scaled = combinedDigits;
  } else {
    const divisor = 10n ** BigInt(extraDigits);
    scaled = divideBigIntHalfUp(combinedDigits, divisor);
  }

  return negative ? -scaled : scaled;
}

/**
 * Parses a currency amount (number or decimal string, e.g. "19.99" or 19.99) into exact integer cents via BigInt half-up.
 */
export function toCents(amount: number | string): number {
  const centsBig = parseDecimalToScaledBigInt(amount, 2);
  const num = Number(centsBig);
  assertSafeInteger(num, 'Cents amount');
  return num === 0 ? 0 : num;
}

/**
 * Multiplies an integer-cent amount by a percentage (e.g. 10 = 10%, 7.5 = 7.5%, 12.25 = 12.25%)
 * using exact BigInt half-up arithmetic with zero floating-point error.
 */
export function multiplyByPercentHalfUp(
  amountCents: number,
  percent: number | string,
): number {
  assertSafeInteger(amountCents, 'amountCents');
  const scaledPercent = parseDecimalToScaledBigInt(percent, 4); // 100% -> 1_000_000n
  if (amountCents === 0 || scaledPercent === 0n) {
    return 0;
  }
  const resultBig = divideBigIntHalfUp(
    BigInt(amountCents) * scaledPercent,
    1_000_000n,
  );
  const num = Number(resultBig);
  assertSafeInteger(num, 'Percentage result cents');
  return num === 0 ? 0 : num;
}

/**
 * Computes a ratio percentage with exact 2-decimal precision (e.g. 66.67) using BigInt half-up.
 */
export function computePercentTwoDecimals(
  numeratorCents: number,
  denominatorCents: number,
): number {
  assertSafeInteger(numeratorCents, 'numeratorCents');
  assertSafeInteger(denominatorCents, 'denominatorCents');
  if (denominatorCents <= 0 || numeratorCents === 0) {
    return 0;
  }
  const basisPoints = divideBigIntHalfUp(
    BigInt(numeratorCents) * 10_000n,
    BigInt(denominatorCents),
  );
  return Number(basisPoints) / 100;
}

/**
 * Formats integer cents as a fixed 2-decimal string (e.g. 1999 -> "19.99", -500 -> "-5.00").
 */
export function centsToDecimal(cents: number): string {
  assertSafeInteger(cents, 'cents');
  if (cents === 0) return '0.00';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}${whole}.${String(rem).padStart(2, '0')}`;
}

/**
 * Formats integer cents with a currency symbol or ISO code.
 */
export function formatMoney(cents: number, currency = 'USD'): string {
  const code = currency.trim().toUpperCase() || 'USD';
  const dec = centsToDecimal(cents);
  const symbolMap: Record<string, string> = {
    USD: '$',
    EUR: '€',
    GBP: '£',
    CAD: 'CA$',
    AUD: 'A$',
  };
  const sym = symbolMap[code];
  if (sym) {
    return dec.startsWith('-') ? `-${sym}${dec.slice(1)}` : `${sym}${dec}`;
  }
  return `${dec} ${code}`;
}
