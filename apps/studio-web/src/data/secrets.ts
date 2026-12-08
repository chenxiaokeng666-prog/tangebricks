import type { UpsertSecretInput } from "../api.ts";
import { errorText } from "../copy/errors.ts";
import { useStudioStore } from "../store.ts";

// Story 10.4 review: a typed secret value is sealed under a new handle, never over one in use. The handles in use are
// the saved secrets (loaded first: a failed load stops here, since a handle can't be checked free without them) and the
// blueprint's bindings. The server seals create-only, so a handle taken meanwhile is refused (409
// SECRET_HANDLE_IN_USE) rather than overwritten; then the next free handle is tried, once.

export type SealResult = { ok: true; ref: string } | { ok: false; code: string | null; error: string };

/** The handles in use now: the saved secrets and the blueprint's bindings. */
function takenHandles(): string[] {
  const st = useStudioStore.getState();
  return [...st.secrets.map((s) => s.ref), ...(st.projectState?.secretRefs ?? []).map((r) => r.ref)];
}

/**
 * Seals `input.value` under the handle `handleFor` picks from the handles in use (plus `alsoTaken`), create-only.
 * A failed load of the saved secrets is shown as the page's error (SECRETS_LIST_FAILED) and nothing is sealed.
 */
export async function sealNewSecret(
  handleFor: (taken: readonly string[]) => string,
  input: Omit<UpsertSecretInput, "ref" | "createOnly">,
  alsoTaken: readonly string[] = [],
): Promise<SealResult> {
  const store = useStudioStore.getState();
  try {
    await store.loadProjectSecrets();
  } catch {
    const error = errorText("SECRETS_LIST_FAILED");
    store.setMutationError(error);
    return { ok: false, code: "SECRETS_LIST_FAILED", error };
  }
  const refused: string[] = [];
  let last: SealResult = { ok: false, code: "SECRET_HANDLE_IN_USE", error: errorText("SECRET_HANDLE_IN_USE") };
  for (let attempt = 0; attempt < 2; attempt++) {
    const ref = handleFor([...takenHandles(), ...alsoTaken, ...refused]);
    const res = await useStudioStore.getState().upsertSecret({ ...input, ref, createOnly: true });
    if (res.ok) return { ok: true, ref };
    last = { ok: false, code: res.code ?? null, error: res.error };
    if (res.code !== "SECRET_HANDLE_IN_USE") return last;
    refused.push(ref);
  }
  return last;
}
