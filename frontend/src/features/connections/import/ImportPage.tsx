import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { listConnectionsOptions, listExchangesOptions } from "@/client/@tanstack/react-query.gen";
import { LoadError } from "@/components/LoadError";
import { Skeleton } from "@/components/ui/skeleton";
import { ImportFiles } from "@/features/connections/import/ImportFiles";

const route = getRouteApi("/app/connections/$connectionId/import");

export function ImportPage() {
  const { connectionId } = route.useParams();
  const connections = useQuery(listConnectionsOptions());
  const exchanges = useQuery(listExchangesOptions());

  const connection = connections.data?.items.find(({ id }) => id === connectionId);
  const exchange = exchanges.data?.items.find(({ key }) => key === connection?.exchange);

  const body = () => {
    if (connections.isPending || exchanges.isPending) {
      return (
        <div role="status" aria-label="Loading connection">
          <Skeleton className="h-32" />
        </div>
      );
    }
    if (!connections.data || !exchanges.data) {
      return (
        <LoadError
          message="Couldn't load the connection."
          onRetry={() => {
            void connections.refetch();
            void exchanges.refetch();
          }}
        />
      );
    }
    if (!connection) return <p>This connection no longer exists.</p>;
    if (!exchange?.capabilities.csv) return <p>This exchange has no CSV import.</p>;
    // Keyed, so one connection's files can never be imported into another.
    return <ImportFiles key={connection.id} connectionId={connection.id} />;
  };

  return (
    <>
      <Link
        to="/connections"
        className="mb-2 inline-flex w-fit items-center gap-1 text-muted-foreground text-sm hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Connections
      </Link>
      <h1 className="font-semibold text-2xl">Import CSV</h1>
      <p className="mb-4 min-h-5 break-all text-muted-foreground text-sm">
        {connection && `${connection.nickname} · ${exchange?.name ?? connection.exchange}`}
      </p>
      {body()}
    </>
  );
}
