import type { IntegrationManifestFile } from "@tangebricks/assembler";
import type { PaymentGateway } from "@tangebricks/sdk";
import { IntegrationCallError, callOperation, type IntegrationFetcher } from "@tangebricks/runtime";
import { createStripeGatewayCore } from "./stripe-core.ts";

export { GatewayNotSupportedError, STRIPE_UNSUPPORTED_CURRENCIES } from "./stripe-core.ts";

export interface StripePaymentGatewayOptions {
  manifest: IntegrationManifestFile;
  connection?: Record<string, unknown> | null;
  fetcher: IntegrationFetcher;
  /**
   * Story 2.3: the endpoint's signing secret (`whsec_...`). Required when webhooks are used: without it
   * `verifyWebhook` fails NOT_CONFIGURED instead of accepting anything.
   */
  webhookSecret?: string;
  /** The clock used for the webhook timestamp window. Tests inject one. */
  now?: () => number;
}

/**
 * Stripe through the Stripe integration manifest's `createPaymentIntent` and `getPaymentIntent` operations. The order,
 * fetch and webhook rules are the shared Stripe core (story 3.6); this adapter only supplies the transport.
 */
export function createStripePaymentGateway(options: StripePaymentGatewayOptions): PaymentGateway {
  const { manifest, connection = null, fetcher, webhookSecret } = options;
  return createStripeGatewayCore({
    webhookSecret,
    now: options.now,
    providerError: (message, status) => new IntegrationCallError(message, { code: "PROVIDER_ERROR", status }),
    call: async (operation, args, { idempotencyKey }) => {
      const res = await callOperation(manifest, operation, args, {
        connection,
        fetcher,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return { status: res.status, body: res.body ?? res.data };
    },
  });
}
