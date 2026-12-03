import type { MiddlewareHandler } from "hono";
import type { D1Like, RequestContext } from "@tangebricks/sdk";
import { OutboundWebhookService } from "./outbound.ts";

export interface OutboundWebhookEnv {
  Bindings: { DB: D1Like };
  Variables: {
    workspace?: { id: string; role?: string; suspended?: boolean };
    /** The verified workspace, set by the workspace middleware. Handlers read the workspace from here only. */
    ctx?: RequestContext;
    outboundWebhooks?: OutboundWebhookService;
  };
}

/**
 * Sets the request's webhook service unless one is already set: an app (or a test) that configures its own service, for
 * example with a custom fetcher or host resolver, keeps it (story 4.10; before, this always replaced it with a default one).
 */
export const outboundWebhookMiddleware: MiddlewareHandler<OutboundWebhookEnv> = async (c, next) => {
  if (!c.get("outboundWebhooks")) c.set("outboundWebhooks", new OutboundWebhookService(c.env.DB));
  await next();
};
