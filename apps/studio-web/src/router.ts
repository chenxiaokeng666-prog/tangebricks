import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen.ts";

/**
 * Search params stay plain strings (AD-2: `?tab=records&env=preview`). TanStack's default JSON parsing would turn
 * `?project=123` into a number and quote it again on the way out. With plain strings, the params the legacy app reads
 * (`nav`, `project`, `drawer`, `proposal`, ...) keep their names, values and order when the router normalises the URL
 * on first mount. What it does not keep: a repeated key collapses to its last value, a space encoded as `%20` comes
 * back as `+`, and a bare flag (`?debug`) comes back as `?debug=`.
 */
function parseSearch(search: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(search.startsWith("?") ? search.slice(1) : search));
}

function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function createStudioRouter() {
  return createRouter({ routeTree, parseSearch, stringifySearch });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createStudioRouter>;
  }
}
