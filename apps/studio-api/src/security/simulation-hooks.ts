import { studioDeployClientMode } from "../deploy-client.ts";
import type { StudioDeployClientEnv } from "../deploy-client.ts";

// Story 11.20 (R16): the fake deploy client's test hooks: a token Re-check's `simulatedStatus` (the check's answer made
// up) and a drift check's `simulateOutOfBand` (a change made to the fake account behind Studio's back). They mean
// something only to the fake, which runs in tests and local development (PX_DEPLOY_CLIENT=fake, refused elsewhere). A
// Studio on the real client refuses a request that carries one, so no caller can believe a made-up answer was honoured.

export const SIMULATION_HOOK_REFUSED = "SIMULATION_HOOK_REFUSED";

/** The refusal for a request carrying a test hook outside the fake deploy client, or null when it may go on. */
export function simulationHookRefusal(
  env: StudioDeployClientEnv | undefined,
  hook: "simulatedStatus" | "simulateOutOfBand",
  present: boolean,
): { error: { code: typeof SIMULATION_HOOK_REFUSED; message: string } } | null {
  if (!present || studioDeployClientMode(env) === "fake") return null;
  return {
    error: {
      code: SIMULATION_HOOK_REFUSED,
      message: `"${hook}" is a test hook of the fake deploy client, refused outside Studio's test and development environments.`,
    },
  };
}
