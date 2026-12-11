import { Autocomplete } from "@base-ui/react/autocomplete";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type ComponentProps, useEffect, useState } from "react";
import { listStrategiesOptions } from "@/client/@tanstack/react-query.gen";
import { Input } from "@/components/ui/input";

const SEARCH_PAUSE = 200;

/** Free text, with earlier strategies suggested. The server ranks them; this keeps its order. */
export function StrategyInput({
  value,
  onChange,
  onPick,
  onFocus,
  ...input
}: Omit<ComponentProps<"input">, "value" | "onChange"> & {
  value: string;
  onChange: (value: string) => void;
  /** A suggestion was chosen. */
  onPick?: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => setSearch(value.trim()), SEARCH_PAUSE);
    return () => clearTimeout(timer);
  }, [value, open]);

  const suggestions = useQuery({
    ...listStrategiesOptions({ query: search ? { search } : {} }),
    enabled: open,
    placeholderData: keepPreviousData,
  });
  const items = suggestions.data?.items ?? [];

  return (
    <Autocomplete.Root
      items={items}
      mode="none"
      openOnInputClick
      open={open && items.length > 0}
      onOpenChange={setOpen}
      value={value}
      onValueChange={(next, details) => {
        // Escape is left to whoever holds the input; it must not empty it.
        if (details.reason === "escape-key") return;
        onChange(next);
        if (details.reason === "item-press") onPick?.(next);
      }}
    >
      <Autocomplete.Input
        render={<Input maxLength={200} {...input} />}
        onFocus={(event) => {
          setOpen(true);
          onFocus?.(event);
        }}
      />
      <Autocomplete.Portal>
        <Autocomplete.Positioner className="isolate z-50" sideOffset={4}>
          <Autocomplete.Popup className="max-h-60 w-(--anchor-width) min-w-48 overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground text-sm shadow-md ring-1 ring-foreground/10">
            <Autocomplete.List>
              {(name: string) => (
                <Autocomplete.Item
                  key={name}
                  value={name}
                  className="cursor-default rounded-md px-2 py-1 data-highlighted:bg-accent"
                >
                  {name}
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}
