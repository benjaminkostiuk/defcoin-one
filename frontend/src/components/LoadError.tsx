import { CircleAlert } from "lucide-react";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/** Data that didn't load, with a way to try again. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Alert variant="destructive" className="mb-4">
      <CircleAlert aria-hidden />
      <AlertTitle className="flex items-center justify-between gap-4">
        {message}
        <Button variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      </AlertTitle>
    </Alert>
  );
}
