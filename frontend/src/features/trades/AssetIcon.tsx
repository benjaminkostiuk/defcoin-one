import { useState } from "react";
import type { InstrumentResponse } from "@/client/types.gen";

// Real-world assets reuse tickers that belong to unrelated coins (their ANT is not Aragon),
// so only ordinary perpetuals and spot get a coin's logo.
const isCoin = (contractType: string) =>
  contractType === "perpetual_future" || contractType.includes("spot");

function Icon({ symbol, coin }: { symbol: string; coin: boolean }) {
  const [missing, setMissing] = useState(false);
  if (coin && !missing && /^[A-Z0-9]+$/.test(symbol)) {
    return (
      <img
        // Written by scripts/copy-icons.mjs.
        src={`/icons/${symbol}.svg`}
        alt=""
        loading="lazy"
        className="size-5 shrink-0 rounded-full"
        onError={() => setMissing(true)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-[0.65rem] text-muted-foreground"
    >
      {symbol.slice(0, 1)}
    </span>
  );
}

/** The coin's logo, or its first letter where there is none. The ticker is always beside it. */
export function AssetIcon({ instrument }: { instrument: InstrumentResponse }) {
  const symbol = instrument.base_asset.toUpperCase();
  const coin = isCoin(instrument.contract_type);
  // Keyed, so one missing logo is not remembered for another asset.
  return <Icon key={`${symbol} ${coin}`} symbol={symbol} coin={coin} />;
}
