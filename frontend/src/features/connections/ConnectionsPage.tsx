import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { listConnectionsOptions, listExchangesOptions } from "@/client/@tanstack/react-query.gen";
import type { ConnectionResponse, ExchangeResponse } from "@/client/types.gen";
import { LoadError } from "@/components/LoadError";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AddConnectionDialog } from "@/features/connections/AddConnectionDialog";
import { DeleteConnectionDialog } from "@/features/connections/DeleteConnectionDialog";
import { RenameConnectionDialog } from "@/features/connections/RenameConnectionDialog";

type OpenDialog =
  | { kind: "add" }
  | { kind: "rename"; connection: ConnectionResponse }
  | { kind: "delete"; connection: ConnectionResponse }
  | null;

export function ConnectionsPage() {
  const connections = useQuery(listConnectionsOptions());
  const exchanges = useQuery(listExchangesOptions());
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const close = () => setDialog(null);

  const items = connections.data?.items;
  const supported = exchanges.data?.items ?? [];
  const addButton = (
    <Button disabled={supported.length === 0} onClick={() => setDialog({ kind: "add" })}>
      <Plus aria-hidden />
      Add connection
    </Button>
  );

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-4">
        <h1 className="font-semibold text-2xl">Connections</h1>
        {/* The empty page has its own button. */}
        {!!items?.length && addButton}
      </div>

      {exchanges.isError && !exchanges.data && (
        <LoadError
          message="Couldn't load the exchanges, so you can't add a connection."
          onRetry={() => void exchanges.refetch()}
        />
      )}
      {connections.isError && (
        <LoadError
          message={items ? "Couldn't refresh connections." : "Couldn't load connections."}
          onRetry={() => void connections.refetch()}
        />
      )}

      {connections.isPending && (
        <div role="status" aria-label="Loading connections" className="flex flex-col gap-2">
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}

      {items?.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed p-10">
          <p className="text-muted-foreground">No connections yet.</p>
          {addButton}
        </div>
      )}

      {!!items?.length && (
        <ConnectionTable connections={items} exchanges={supported} onAction={setDialog} />
      )}

      {dialog?.kind === "add" && <AddConnectionDialog exchanges={supported} onClose={close} />}
      {dialog?.kind === "rename" && (
        <RenameConnectionDialog connection={dialog.connection} onClose={close} />
      )}
      {dialog?.kind === "delete" && (
        <DeleteConnectionDialog connection={dialog.connection} onClose={close} />
      )}
    </>
  );
}

function ConnectionTable({
  connections,
  exchanges,
  onAction,
}: {
  connections: ConnectionResponse[];
  exchanges: ExchangeResponse[];
  onAction: (dialog: OpenDialog) => void;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Nickname</TableHead>
          <TableHead>Exchange</TableHead>
          <TableHead>Collects by</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {connections.map((connection) => {
          const exchange = exchanges.find(({ key }) => key === connection.exchange);
          const { nickname } = connection;
          return (
            <TableRow key={connection.id}>
              <TableCell className="font-medium">{nickname}</TableCell>
              <TableCell>{exchange?.name ?? connection.exchange}</TableCell>
              <TableCell>
                <CollectsBy exchange={exchange} />
              </TableCell>
              <TableCell className="text-right">
                {exchange?.capabilities.csv && (
                  <Link
                    to="/connections/$connectionId/import"
                    params={{ connectionId: connection.id }}
                    aria-label={`Import CSV for ${nickname}`}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    Import CSV
                  </Link>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Rename ${nickname}`}
                  onClick={() => onAction({ kind: "rename", connection })}
                >
                  Rename
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Delete ${nickname}`}
                  onClick={() => onAction({ kind: "delete", connection })}
                >
                  Delete
                </Button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function CollectsBy({ exchange }: { exchange: ExchangeResponse | undefined }) {
  if (!exchange) return "—";
  const { csv, api } = exchange.capabilities;
  if (!csv && !api) return "—";
  return (
    <span className="flex gap-1">
      {csv && <Badge variant="secondary">CSV upload</Badge>}
      {api && <Badge variant="secondary">API sync</Badge>}
    </span>
  );
}
