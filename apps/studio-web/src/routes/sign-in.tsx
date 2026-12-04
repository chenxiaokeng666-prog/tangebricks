import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useLayoutEffect } from "react";
import { AuthScreen } from "../components/AuthScreen.tsx";
import { signInSearchSchema } from "../navigation.ts";
import { SessionUnreachable } from "../pages/_shared/session-unreachable.tsx";
import { finishSignOut } from "../shell/sign-out.ts";
import { useStudioStore } from "../store.ts";

// `/sign-in` (AD-2). A signed-out deep link lands here with `?redirect=<that link>` and goes back to it once signed in.
export const Route = createFileRoute("/sign-in")({
  validateSearch: signInSearchSchema,
  component: SignInRoute,
});

function SignInRoute() {
  const { redirect } = Route.useSearch();
  const router = useRouter();
  const user = useStudioStore((s) => s.user);
  const authChecked = useStudioStore((s) => s.authChecked);
  const unreachable = useStudioStore((s) => s.authUnreachable);

  // A sign-out from the account menu ends here: a signed-out visitor is again sent here with the URL they asked for.
  useLayoutEffect(() => {
    if (!user) finishSignOut();
  }, [user]);

  useLayoutEffect(() => {
    if (user) void router.navigate({ href: redirect ?? "/", replace: true });
  }, [user, redirect, router]);

  if (!authChecked || user) return null;
  // The session check got no answer: whether someone is signed in is not known, so no sign-in form yet.
  return unreachable ? <SessionUnreachable /> : <AuthScreen />;
}
