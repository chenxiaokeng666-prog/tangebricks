import { DataBrowserView } from "../../components/DataBrowserView.tsx";

// Story 10.7: the Records tab. It mounts the legacy data browser on the selected table until story 10.8 replaces it;
// picking a table in the browser selects it on the page. The data-browser write rules (Preview only, non-viewers,
// audited) are the browser's and the server's, unchanged.

export function RecordsTab({ table, onSelectTable }: { table: string; onSelectTable: (table: string) => void }) {
  // A fresh browser per table, so a filter, a page or an open edit never carries over to another table.
  return <DataBrowserView key={table} table={table} onSelectTable={onSelectTable} />;
}
