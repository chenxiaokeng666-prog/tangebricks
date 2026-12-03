import { z } from "zod";

/**
 * Search params of the paths the legacy app still renders (`/` and everything not yet routed). The legacy app reads
 * them from `window.location` itself until 7.8 moves it onto the router, so every param passes through unchanged.
 */
export const legacySearchSchema = z.looseObject({
  nav: z.string().optional(),
  project: z.string().optional(),
  drawer: z.string().optional(),
  newProject: z.string().optional(),
  benchmark: z.string().optional(),
});
