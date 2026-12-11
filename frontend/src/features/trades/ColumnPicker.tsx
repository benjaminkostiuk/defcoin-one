import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  type Modifier,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "cn";
import { Columns3, GripVertical } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  type ColumnSettings,
  DEFAULT_SETTINGS,
  orderedColumns,
  type TableKind,
} from "@/features/trades/columns";

// A row moves up and down only, and stays inside the list.
const withinList: Modifier = ({ transform, draggingNodeRect, containerNodeRect }) => {
  if (!draggingNodeRect || !containerNodeRect) return { ...transform, x: 0 };
  const highest = containerNodeRect.top - draggingNodeRect.top;
  const lowest = containerNodeRect.bottom - draggingNodeRect.bottom;
  return { ...transform, x: 0, y: Math.min(Math.max(transform.y, highest), lowest) };
};

function ColumnRow({
  id,
  label,
  shown,
  onShow,
}: {
  id: string;
  label: string;
  shown: boolean;
  onShow: (shown: boolean) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });
  return (
    // The whole row drags with the pointer; only the handle takes the keyboard.
    <li
      ref={setNodeRef}
      {...listeners}
      // The other rows slide out of the way while one is carried.
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex cursor-grab touch-none items-center gap-2 rounded-md bg-popover py-0.5 pr-1 hover:bg-muted",
        isDragging && "relative z-10 cursor-grabbing bg-muted shadow-md ring-1 ring-foreground/15",
      )}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        aria-label={`Move ${label}`}
        title="Drag, or press space and then the arrow keys"
        className="cursor-[inherit] rounded-sm p-0.5 text-muted-foreground"
      >
        <GripVertical aria-hidden className="size-4" />
      </button>
      <Checkbox aria-label={label} checked={shown} onCheckedChange={onShow} />
      <span className="select-none">{label}</span>
    </li>
  );
}

/** Which columns one table shows, and in what order. */
export function ColumnPicker({
  kind,
  name,
  settings,
  onChange,
}: {
  kind: TableKind;
  /** The table, for screen readers: "open trades". */
  name: string;
  settings: ColumnSettings;
  onChange: (settings: ColumnSettings) => void;
}) {
  const dragging = useRef(false);
  const sensors = useSensors(
    // A few pixels before a drag starts, so that a click still ticks a box.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const columns = orderedColumns(kind, settings.order);
  const ids = columns.map((column) => column.id);

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    dragging.current = false;
    if (!over || active.id === over.id) return;
    const order = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    onChange({ ...settings, order });
  };

  return (
    <Popover
      onOpenChange={(open, details) => {
        // Escape during a drag puts the row back; it should not also close the list.
        if (!open && dragging.current && details.reason === "escape-key") details.cancel();
      }}
    >
      <PopoverTrigger
        render={<Button variant="outline" size="sm" aria-label={`Columns for ${name}`} />}
      >
        <Columns3 aria-hidden />
        Columns
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-(--available-height) w-60 gap-1">
        <div className="flex justify-between">
          <Button variant="ghost" size="sm" onClick={() => onChange({ ...settings, hidden: [] })}>
            Show all
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onChange(DEFAULT_SETTINGS[kind])}>
            Reset to default
          </Button>
        </div>
        <p className="px-1 text-muted-foreground text-xs">Drag to reorder. Asset stays first.</p>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[withinList]}
          onDragStart={() => {
            dragging.current = true;
          }}
          onDragCancel={() => {
            dragging.current = false;
          }}
          onDragEnd={onDragEnd}
        >
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ul aria-label={`Columns of ${name}`} className="min-h-0 overflow-y-auto">
              {columns.map(({ id, label }) => (
                <ColumnRow
                  key={id}
                  id={id}
                  label={label}
                  shown={!settings.hidden.includes(id)}
                  onShow={(shown) =>
                    onChange({
                      ...settings,
                      hidden: shown
                        ? settings.hidden.filter((other) => other !== id)
                        : [...settings.hidden, id],
                    })
                  }
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      </PopoverContent>
    </Popover>
  );
}
