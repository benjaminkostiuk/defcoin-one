// Every formatter takes the API's string, which is never made a float (N-2).
const format = (value: string, options: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat("en-US", options).format(value as Intl.StringNumericLiteral);

const TWO_PLACES = { minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;
// A gain gets a plus sign; nothing at all gets none, even when it rounds from just below.
const SIGNED = { signDisplay: "exceptZero" } as const;

/** Groups the digits and drops trailing zeros. */
export const formatDecimal = (value: string) => format(value, { maximumFractionDigits: 18 });

/** Dollars to 2 places. `signed` is for results, where a gain shows a plus. */
export const formatMoney = (value: string, { signed = false } = {}) =>
  format(value, {
    style: "currency",
    currency: "USD",
    ...TWO_PLACES,
    signDisplay: signed ? "exceptZero" : "negative",
  });

/** Dollars to the nearest dollar, for where there is little room. Halves round away from zero. */
export const formatWholeMoney = (value: string, { signed = false } = {}) =>
  format(value, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
    signDisplay: signed ? "exceptZero" : "negative",
  });

/** A price at the instrument's precision. */
export const formatPrice = (value: string, decimals: number) =>
  format(value, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

export const formatPercent = (value: string) => `${format(value, { ...TWO_PLACES, ...SIGNED })}%`;

export const formatR = (value: string) => `${format(value, { ...TWO_PLACES, ...SIGNED })}R`;

/** R to one place, for where there is little room. One that rounds to nothing has no sign. */
export const formatShortR = (value: string) =>
  `${format(value, { minimumFractionDigits: 1, maximumFractionDigits: 1, ...SIGNED })}R`;

export const formatRatio = (value: string) => format(value, TWO_PLACES);
