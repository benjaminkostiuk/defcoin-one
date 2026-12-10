import { Columns3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DEFAULT_HIDDEN, HIDEABLE_COLUMNS } from "@/features/trades/columns";
import type { Preferences } from "@/features/trades/preferences";

// Each label shows what a date in that format looks like.
const DATE_STYLES = [
  { value: "numeric", label: "2026-05-04 14:30" },
  { value: "weekday", label: "Mon, May 4 2026, 14:30" },
  { value: "weekday-12h", label: "Mon, May 4 2026, 2:30 PM" },
] as const;

/** How the tables look: the date format and which columns show. */
export function Toolbar({
  preferences: { dateStyle, hidden },
  onChange,
}: {
  preferences: Preferences;
  onChange: (change: Partial<Preferences>) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-4">
      <div className="flex items-center gap-2">
        <span aria-hidden className="text-muted-foreground text-sm">
          Date Format
        </span>
        <Select
          items={DATE_STYLES}
          value={dateStyle}
          onValueChange={(value) => value && onChange({ dateStyle: value })}
        >
          <SelectTrigger size="sm" aria-label="Date Format">
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {DATE_STYLES.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
          <Columns3 aria-hidden />
          Columns
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem closeOnClick={false} onClick={() => onChange({ hidden: [] })}>
            Show all
          </DropdownMenuItem>
          <DropdownMenuItem
            closeOnClick={false}
            onClick={() => onChange({ hidden: DEFAULT_HIDDEN })}
          >
            Reset to default
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {HIDEABLE_COLUMNS.map(({ id, label }) => (
            <DropdownMenuCheckboxItem
              key={id}
              closeOnClick={false}
              checked={!hidden.includes(id)}
              onCheckedChange={(checked) =>
                onChange({
                  hidden: checked ? hidden.filter((other) => other !== id) : [...hidden, id],
                })
              }
            >
              {label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
