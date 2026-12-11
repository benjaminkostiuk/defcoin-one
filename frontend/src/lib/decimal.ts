// Numbers you type stay strings all the way to the server (N-2).

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/** A typed number as the API takes it, "" for nothing, or null when it isn't a number. */
export function parseDecimal(text: string): string | null {
  const cleaned = text.replaceAll(/[\s,]/g, "").replace("−", "-");
  if (cleaned === "") return "";
  if (!NUMBER.test(cleaned)) return null;
  const negative = cleaned.startsWith("-");
  const [whole = "", fraction = ""] = cleaned.replace(/^[+-]/, "").split(".");
  const digits = whole.replace(/^0+(?=\d)/, "") || "0";
  const decimals = fraction.replace(/0+$/, "");
  const value = decimals ? `${digits}.${decimals}` : digits;
  return negative && value !== "0" ? `-${value}` : value;
}

/** Whether two numbers are equal however they are written. Two blanks are equal. */
export function sameNumber(a: string | null | undefined, b: string | null | undefined): boolean {
  const normal = (value: string | null | undefined) => (value ? parseDecimal(value) : "");
  return normal(a) === normal(b);
}
