import { useRouter } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

/** A page with nothing to list yet. */
export function EmptyPage({ title, message }: { title: string; message: string }) {
  return (
    <>
      <h1 className="font-semibold text-2xl">{title}</h1>
      <p className="mt-2 text-muted-foreground">{message}</p>
    </>
  );
}

export function Loading() {
  return <p className="p-6 text-muted-foreground">Loading…</p>;
}

/** Shown when a page can't load. A server problem must not look like being logged out. */
export function ServerUnreachable() {
  const router = useRouter();
  return (
    <main role="alert" className="flex min-h-svh flex-col items-center justify-center gap-3 p-4">
      <h1 className="font-semibold text-xl">Can't reach the server</h1>
      <p className="text-muted-foreground">You have not been logged out.</p>
      <Button onClick={() => router.invalidate()}>Retry</Button>
    </main>
  );
}
