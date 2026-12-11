import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { DateStyle } from "@/lib/time";

// Each label shows what a date in that format looks like.
const OPTIONS = [
  { value: "numeric", label: "2026-05-04 14:30" },
  { value: "weekday", label: "Mon, May 4 2026, 14:30" },
  { value: "weekday-12h", label: "Mon, May 4 2026, 2:30 PM" },
] as const;

export function DateFormatSelect({
  value,
  onChange,
}: {
  value: DateStyle;
  onChange: (value: DateStyle) => void;
}) {
  return (
    <div className="flex items-center justify-end gap-2">
      <span aria-hidden className="text-muted-foreground text-sm">
        Date Format
      </span>
      <Select items={OPTIONS} value={value} onValueChange={(next) => next && onChange(next)}>
        <SelectTrigger size="sm" aria-label="Date Format">
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
