import type { ReactNode } from "react";
import { MASK, useMasked } from "@/lib/mask";

/** A money amount or a position size, hidden while masking is on. Any color around it stays. */
export function Private({ children }: { children: ReactNode }) {
  return useMasked() ? MASK : children;
}
