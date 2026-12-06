// Story 8.8: the event Overview's next action sends to open today's deploy entry point, the top bar's Deploy (the
// deploy plan with a Cloudflare account connected, otherwise the choice of a free sandbox or connecting an account).
// The shell listens and checks the role again there (AD-13).
export const OPEN_DEPLOY_EVENT = "studio:open-deploy";

export function openDeploy(): void {
  window.dispatchEvent(new CustomEvent(OPEN_DEPLOY_EVENT));
}
