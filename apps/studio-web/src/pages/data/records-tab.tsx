import { useEffect, useState } from "react";
import { DataBrowserView } from "../../components/DataBrowserView.tsx";
import { DATA_COPY } from "../../copy/data.ts";
import { Loading, Skeleton } from "../../ui/skeleton.tsx";

// Story 10.7: the Records tab. It mounts the legacy data browser on the selected table until story 10.8 replaces it;
// picking a table in the browser selects it on the page. The data-browser write rules (Preview only, non-viewers,
// audited) are the browser's and the server's, unchanged.

/** How long a new selection must rest before the browser loads it, so holding an arrow key loads only where it stops. */
const RECORDS_SETTLE_MS = 250;

export function RecordsTab({ table, onSelectTable }: { table: string; onSelectTable: (table: string) => void }) {
  const [shown, setShown] = useState(table);
  useEffect(() => {
    if (table === shown) return;
    const timer = setTimeout(() => setShown(table), RECORDS_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [table, shown]);

  if (shown !== table) {
    return (
      <Loading label={DATA_COPY.loading} className="flex min-w-0 flex-col gap-2">
        <Skeleton shape="control" className="w-1/2" />
        <Skeleton shape="row" className="w-full" />
        <Skeleton shape="row" className="w-full" />
      </Loading>
    );
  }
  // A fresh browser per table, so a filter, a page or an open edit never carries over to another table.
  return <DataBrowserView key={shown} table={shown} onSelectTable={onSelectTable} />;
}
