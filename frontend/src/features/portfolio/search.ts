import { z } from "@/lib/zod";

export const RANGES = [
  { value: "7d", label: "7D", name: "7 days" },
  { value: "30d", label: "30D", name: "30 days" },
  { value: "6m", label: "6M", name: "6 months" },
  { value: "ytd", label: "YTD", name: "Year to date" },
  { value: "1y", label: "1Y", name: "1 year" },
  { value: "5y", label: "5Y", name: "5 years" },
] as const;

export type Range = (typeof RANGES)[number]["value"];

export const DEFAULT_RANGE: Range = "30d";

export const isRange = (value: string): value is Range =>
  RANGES.some((range) => range.value === value);

// A mistyped address falls back to the default instead of breaking the page. The default is
// left out of the address.
export const portfolioSearch = z.object({
  range: z
    .enum(RANGES.map((range) => range.value) as [Range, ...Range[]])
    .optional()
    .catch(undefined),
});

export type PortfolioSearch = z.infer<typeof portfolioSearch>;
