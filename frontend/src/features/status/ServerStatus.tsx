import { cn } from "cn";
import { CircleAlert, CircleCheck, CircleDashed } from "lucide-react";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { useServerStatus } from "@/features/status/useServerStatus";

const ICONS = {
  checking: CircleDashed,
  ok: CircleCheck,
  database_down: CircleAlert,
  unreachable: CircleAlert,
};

/** The side panel's line. The words carry the meaning; the icon only repeats it. */
export function ServerStatus() {
  const { state, label } = useServerStatus();
  const Icon = ICONS[state];
  return (
    <p
      className={cn(
        "flex items-center gap-2 px-2 text-xs",
        state === "ok" ? "text-win" : "text-muted-foreground",
      )}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      {label}
    </p>
  );
}

export function ServerBanner() {
  const { state, label } = useServerStatus();
  if (state === "ok" || state === "checking") return null;
  return (
    <Alert variant="destructive" className="mb-4">
      <CircleAlert aria-hidden />
      <AlertTitle>{label}. Data may be missing or out of date.</AlertTitle>
    </Alert>
  );
}
