const MM_PER_INCH = 25.4;

export function parseInches(input: string): number | null {
  const value = input
    .toLowerCase()
    .replace(/pulg|in|"/g, '')
    .replace(',', '.')
    .replace('-', ' ')
    .trim();

  if (!value) return null;

  const parts = value.split(/\s+/);
  let total = 0;

  for (const part of parts) {
    if (!part) continue;

    if (part.includes('/')) {
      const [rawNumerator, rawDenominator] = part.split('/');
      const numerator = Number(rawNumerator);
      const denominator = Number(rawDenominator);

      if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
        return null;
      }

      total += numerator / denominator;
      continue;
    }

    const number = Number(part);
    if (!Number.isFinite(number)) return null;
    total += number;
  }

  return total;
}

export function inchesToMillimeters(input: string): number | null {
  const inches = parseInches(input);
  return inches === null ? null : inches * MM_PER_INCH;
}

export function millimetersToInches(input: string): number | null {
  const millimeters = Number(input.replace(',', '.').trim());
  if (!Number.isFinite(millimeters)) return null;
  return millimeters / MM_PER_INCH;
}

export function thousandthsToInches(input: string): number | null {
  const value = input.trim().replace(',', '.');
  if (!/^\d+(?:\.\d{0,3})?$/.test(value)) return null;

  const inches = Number(value);
  return Number.isFinite(inches) ? inches : null;
}

export function formatMillimeters(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '';
  return trimNumber(value, 2);
}

export function formatDecimalInches(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '';
  return trimNumber(value, 4);
}

export function formatFractionInches(value: number | null, denominator = 16): string {
  if (value === null || !Number.isFinite(value)) return '';

  const sign = value < 0 ? '-' : '';
  const absolute = Math.abs(value);
  const whole = Math.floor(absolute);
  let numerator = Math.round((absolute - whole) * denominator);
  let finalWhole = whole;

  if (numerator === denominator) {
    finalWhole += 1;
    numerator = 0;
  }

  if (numerator === 0) return `${sign}${finalWhole}`;

  const divisor = gcd(numerator, denominator);
  const reducedNumerator = numerator / divisor;
  const reducedDenominator = denominator / divisor;
  const fraction = `${reducedNumerator}/${reducedDenominator}`;

  return finalWhole > 0 ? `${sign}${finalWhole} ${fraction}` : `${sign}${fraction}`;
}

export function formatLengthPair(lengthInches: string): { inches: string; millimeters: string } {
  const millimeters = inchesToMillimeters(lengthInches);
  return {
    inches: lengthInches,
    millimeters: formatMillimeters(millimeters),
  };
}

function trimNumber(value: number, maxDecimals: number): string {
  return value
    .toFixed(maxDecimals)
    .replace(/\.?0+$/, '');
}

function gcd(a: number, b: number): number {
  while (b !== 0) {
    const next = b;
    b = a % b;
    a = next;
  }

  return a;
}
