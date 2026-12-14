import { createContext, useContext, useEffect, useState } from "react";

/** What a hidden amount reads as. */
export const MASK = "****";

export const MASK_KEY = "display.masked";

/** Whether money amounts and position sizes are hidden, for screenshots and showing the app. */
export const MaskContext = createContext(false);

export const useMasked = () => useContext(MaskContext);

function load(): boolean {
  try {
    return localStorage.getItem(MASK_KEY) === "true";
  } catch {
    // Storage that is blocked means nothing is hidden.
    return false;
  }
}

/** The choice itself, remembered by this browser. */
export function useStoredMask() {
  const [masked, setMasked] = useState(load);

  useEffect(() => {
    try {
      localStorage.setItem(MASK_KEY, String(masked));
    } catch {
      // The choice still holds until the page is closed.
    }
  }, [masked]);

  return [masked, () => setMasked((previous) => !previous)] as const;
}
