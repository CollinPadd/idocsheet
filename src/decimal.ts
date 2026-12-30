/**
 * Exact decimals. Money never passes through a floating-point number here:
 * a value is a whole number of units and a count of decimal places.
 */
export interface Decimal {
  readonly units: bigint;
  readonly scale: number;
}

/** Longer than any amount, and short enough that hostile input stays cheap. */
const MAX_DIGITS = 40;

/**
 * Reads plain digits with an optional decimal point. SAP writes the minus sign
 * last (`75.00-`), so both positions are accepted. Returns undefined for
 * anything else: thousands separators and currency signs mean different things
 * in different countries, so they are not guessed at.
 */
export function parseDecimal(text: string): Decimal | undefined {
  if (text.length > MAX_DIGITS + 2) return undefined;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(-?)$/.exec(text);
  if (!match) return undefined;
  const [, before = "", whole = "", fraction = "", after = ""] = match;
  if (before !== "" && after !== "") return undefined;
  const units = BigInt(whole + fraction);
  return { units: before === "-" || after === "-" ? -units : units, scale: fraction.length };
}

/** Writes the shortest exact form, keeping at least `minPlaces` decimals. */
export function formatDecimal({ units, scale }: Decimal, minPlaces = 0): string {
  const digits = (units < 0n ? -units : units).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, "").padEnd(minPlaces, "0");
  return `${units < 0n ? "-" : ""}${whole}${fraction === "" ? "" : `.${fraction}`}`;
}

/** Decimal places that matter: `1.500` has one. */
export function places({ units, scale }: Decimal): number {
  while (scale > 0 && units % 10n === 0n) {
    units /= 10n;
    scale -= 1;
  }
  return scale;
}

export function multiply(a: Decimal, b: Decimal): Decimal {
  return { units: a.units * b.units, scale: a.scale + b.scale };
}

/** Rounds half away from zero, as invoices and SQL `numeric` do. */
export function round(value: Decimal, scale: number): Decimal {
  if (value.scale <= scale) return { units: value.units * 10n ** BigInt(scale - value.scale), scale };
  const divisor = 10n ** BigInt(value.scale - scale);
  const half = divisor / 2n;
  return { units: (value.units + (value.units < 0n ? -half : half)) / divisor, scale };
}

export function equal(a: Decimal, b: Decimal): boolean {
  const scale = Math.max(a.scale, b.scale);
  return round(a, scale).units === round(b, scale).units;
}
