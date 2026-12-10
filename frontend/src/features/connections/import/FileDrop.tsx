import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function FileDrop({
  compact,
  disabled,
  onFiles,
}: {
  compact: boolean;
  disabled: boolean;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  // A file dropped beside the box would otherwise open in place of the page.
  useEffect(() => {
    const ignore = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", ignore);
    window.addEventListener("drop", ignore);
    return () => {
      window.removeEventListener("dragover", ignore);
      window.removeEventListener("drop", ignore);
    };
  }, []);

  const take = (list: FileList | null) => {
    if (!disabled && list?.length) onFiles([...list]);
  };

  return (
    // Dropping is a shortcut; the button does the same from the keyboard.
    <section
      aria-label="Add CSV files"
      className={cn(
        "flex items-center justify-center gap-3 rounded-lg border border-dashed",
        compact ? "p-3" : "flex-col p-10",
        over && "border-primary bg-muted",
      )}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(!disabled);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        take(event.dataTransfer.files);
      }}
    >
      <p className="text-muted-foreground">
        {compact ? "Drop more files here, or" : "Drop trades CSV files here"}
      </p>
      <Button variant="outline" disabled={disabled} onClick={() => input.current?.click()}>
        Choose files
      </Button>
      {!compact && (
        <p className="text-muted-foreground text-xs">Up to 5 MB and 10,000 rows per file</p>
      )}
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        multiple
        aria-label="CSV files"
        className="hidden"
        onChange={(event) => {
          take(event.target.files);
          // So that choosing the same file again is noticed.
          event.target.value = "";
        }}
      />
    </section>
  );
}
