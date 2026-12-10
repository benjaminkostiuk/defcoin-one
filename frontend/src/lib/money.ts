const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 18 });

/** Groups the digits and drops trailing zeros. The string is never made a float (N-2). */
export const formatDecimal = (value: string) => NUMBER.format(value as Intl.StringNumericLiteral);
