import { useMutation } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { exportTrades } from "@/client/sdk.gen";
import type { ExportTradesData } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import { toasts } from "@/components/ui/toast";

function save(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // After the browser has taken the file.
  setTimeout(() => URL.revokeObjectURL(url));
}

/** The past trades the filters match, as CSV (R-3). */
export function ExportButton({
  query,
  disabled,
}: {
  query: NonNullable<ExportTradesData["query"]>;
  disabled: boolean;
}) {
  const download = useMutation({
    mutationFn: async () => {
      const { data } = await exportTrades({ query, throwOnError: true, parseAs: "text" });
      save("trades.csv", data);
    },
    onError: () => toasts.add({ title: "Couldn't export your trades", type: "error" }),
  });
  return (
    <Button
      variant="outline"
      size="sm"
      title="Past trades matching the filters, with the columns shown"
      disabled={disabled || download.isPending}
      onClick={() => download.mutate()}
    >
      <Download aria-hidden />
      Export CSV
    </Button>
  );
}
