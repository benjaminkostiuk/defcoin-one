import { Toast } from "@base-ui/react/toast";
import { cn } from "cn";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Add messages from anywhere with `toasts.add`; `<Toaster />` shows them. */
export const toasts = Toast.createToastManager();

function ToastList() {
  const { toasts: shown } = Toast.useToastManager();
  return shown.map((toast) => (
    <Toast.Root
      key={toast.id}
      toast={toast}
      swipeDirection={["right", "down"]}
      className={cn(
        "flex items-center gap-3 rounded-lg border bg-popover p-3 text-popover-foreground text-sm shadow-lg",
        "transition duration-200 data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0 data-limited:hidden",
        toast.type === "error" && "border-destructive/50 text-destructive",
      )}
    >
      <Toast.Title className="flex-1" />
      {toast.actionProps && <Toast.Action render={<Button size="sm" variant="outline" />} />}
      <Toast.Close render={<Button size="icon-xs" variant="ghost" aria-label="Dismiss" />}>
        <XIcon aria-hidden />
      </Toast.Close>
    </Toast.Root>
  ));
}

/** Messages in the bottom right corner, above any open drawer. */
export function Toaster() {
  return (
    <Toast.Provider toastManager={toasts} timeout={4000}>
      <Toast.Portal>
        <Toast.Viewport className="fixed right-4 bottom-4 z-[60] flex w-80 flex-col-reverse gap-2">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}
