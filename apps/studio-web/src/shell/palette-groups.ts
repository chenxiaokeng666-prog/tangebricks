import {
  ClockCounterClockwiseIcon,
  CubeIcon,
  FlowArrowIcon,
  HouseIcon,
  LinkIcon,
  PlugsConnectedIcon,
  TableIcon,
  TreeStructureIcon,
} from "@phosphor-icons/react";
import type { BlueprintState, CatalogBrickManifest, StudioNavTab, StudioSelection } from "../types.ts";
import type { PaletteGroup } from "../ui/command-palette.tsx";

// Story 7.7: what the top bar's search finds. The command palette (7.6) is fed with today's pages and the project's
// bricks, data tables, workflows and their steps, all read from the store. Choosing a page opens it; choosing an
// object opens its page with it selected, as the old palette did.

const PAGES: Array<{ nav: StudioNavTab; label: string; hint: string; icon: typeof HouseIcon }> = [
  { nav: "overview", label: "Overview", hint: "Backend map", icon: HouseIcon },
  { nav: "bricks", label: "Bricks", hint: "Capabilities and catalog", icon: CubeIcon },
  { nav: "data", label: "Data", hint: "Data tables", icon: TableIcon },
  { nav: "workflows", label: "Workflows", hint: "Canvas", icon: FlowArrowIcon },
  { nav: "connections", label: "Connections", hint: "Secrets and Cloudflare", icon: PlugsConnectedIcon },
  { nav: "history", label: "History", hint: "Revisions and ledger", icon: ClockCounterClockwiseIcon },
  { nav: "connected", label: "Connected apps", hint: "Existing apps on bricks", icon: LinkIcon },
];

export interface PaletteSources {
  projectState: BlueprintState | null;
  catalog: Record<string, CatalogBrickManifest>;
  openPage: (nav: StudioNavTab) => void;
  select: (selection: StudioSelection, nav: StudioNavTab) => void;
}

export function paletteGroups({ projectState, catalog, openPage, select }: PaletteSources): PaletteGroup[] {
  const enabled = new Set(projectState?.bricks.map((b) => b.id) ?? []);
  const brickName = (id: string) => catalog[id]?.ui?.displayName ?? id;
  const bricks = [...enabled, ...Object.keys(catalog).filter((id) => !enabled.has(id))].map((id) => ({
    id: `brick:${id}`,
    label: brickName(id),
    icon: CubeIcon,
    hint: enabled.has(id) ? "On" : "Catalog",
    keywords: [id],
    onSelect: () => select({ kind: "brick", id }, "bricks"),
  }));
  const workflows = projectState?.workflows ?? [];
  return [
    {
      heading: "Pages",
      items: PAGES.map((page) => ({ id: `page:${page.nav}`, label: page.label, hint: page.hint, icon: page.icon, onSelect: () => openPage(page.nav) })),
    },
    { heading: "Bricks", items: bricks },
    {
      heading: "Data tables",
      items: (projectState?.entities ?? []).map((entity) => ({
        id: `table:${entity.name}`,
        label: entity.name,
        icon: TableIcon,
        hint: `${entity.fields.length} ${entity.fields.length === 1 ? "field" : "fields"}`,
        onSelect: () => select({ kind: "entity", id: entity.name }, "data"),
      })),
    },
    {
      heading: "Workflows",
      items: workflows.map((workflow) => ({
        id: `workflow:${workflow.id}`,
        label: workflow.name,
        icon: FlowArrowIcon,
        hint: `${workflow.nodes.length} ${workflow.nodes.length === 1 ? "step" : "steps"}`,
        keywords: [workflow.id],
        onSelect: () => select({ kind: "workflow", id: workflow.id }, "workflows"),
      })),
    },
    {
      heading: "Steps",
      items: workflows.flatMap((workflow) =>
        workflow.nodes.map((node) => ({
          id: `step:${workflow.id}:${node.id}`,
          label: node.label ?? node.id,
          icon: TreeStructureIcon,
          hint: workflow.name,
          keywords: [node.id, node.type],
          onSelect: () => select({ kind: "node", id: node.id, workflowId: workflow.id }, "workflows"),
        })),
      ),
    },
  ].filter((group) => group.items.length > 0);
}
