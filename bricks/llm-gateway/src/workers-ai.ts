import type { LlmProviderAdapter, ProviderOutput } from "./gateway.ts";

/**
 * Story 3.5: the part of a Worker's `AI` binding (Workers AI) this adapter uses. The real binding satisfies it; a test
 * passes a fake, so no test reaches the network.
 */
export interface AiBindingLike {
  run(model: string, input: Record<string, unknown>, options?: Record<string, unknown>): Promise<unknown>;
}

/** The provider name the adapter registers under; also llm-gateway's default `defaultProvider` setting. */
export const WORKERS_AI_PROVIDER = "workers-ai";
/** How long one model call may take before the gateway gives up on it (504 PROVIDER_TIMEOUT). */
export const WORKERS_AI_TIMEOUT_MS = 30_000;

/** Thrown when a provider does not answer within its time limit; the gateway answers 504 PROVIDER_TIMEOUT. */
export class ProviderTimeoutError extends Error {
  constructor(provider: string, timeoutMs: number) {
    super(`${provider} did not answer within ${timeoutMs} ms`);
    this.name = "ProviderTimeoutError";
  }
}

/**
 * Story 3.5: thrown when Workers AI answered without any text. The account may have paid for that call, so the gateway
 * charges the caller the reservation instead of refunding it.
 */
export class ProviderEmptyAnswerError extends Error {
  constructor() {
    super("Workers AI returned no text");
    this.name = "ProviderEmptyAnswerError";
  }
}

/**
 * Story 3.5: what a Workers AI error becomes before anything can log it: its class, its code when it has a short one,
 * and a short hash of its message (to tell errors apart in the log). Never the message text, which can echo the prompt.
 */
export async function describeProviderError(error: unknown): Promise<string> {
  const className = error instanceof Error ? error.name || "Error" : typeof error;
  const rawCode = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  const code = (typeof rawCode === "string" || typeof rawCode === "number") && /^[A-Za-z0-9_.-]{1,32}$/.test(String(rawCode)) ? ` code ${String(rawCode)}` : "";
  const message = error instanceof Error ? error.message : String(error);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(message));
  const hash = [...new Uint8Array(digest)]
    .slice(0, 6)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${/^[A-Za-z0-9_]{1,64}$/.test(className) ? className : "Error"}${code} #${hash}`;
}

/** True when `value` looks like a Workers AI binding (an object with a `run` function). */
export function isAiBinding(value: unknown): value is AiBindingLike {
  return typeof value === "object" && value !== null && typeof (value as { run?: unknown }).run === "function";
}

/**
 * Story 3.5: text generation through the Worker's `AI` binding (Workers AI). No key and no external account: the model
 * runs on the account the app is deployed to, which pays for it. The gateway decides everything about cost before this
 * is called (allowlist, maxTokens ceiling, daily caps, the wallet reservation); this adapter only sends the call, with
 * `max_tokens` always set, and gives up after `timeoutMs`.
 *
 * Neither the prompt nor the output is ever logged. An error from Workers AI is rethrown as its class, code and a
 * short hash of its message (describeProviderError), never the message itself.
 */
export class WorkersAiAdapter implements LlmProviderAdapter {
  readonly name: string = WORKERS_AI_PROVIDER;
  private readonly ai: AiBindingLike;
  private readonly timeoutMs: number;

  constructor(ai: AiBindingLike, options: { timeoutMs?: number } = {}) {
    if (!isAiBinding(ai)) throw new Error("llm-gateway: WorkersAiAdapter needs an AI binding with a run() method");
    const timeoutMs = options.timeoutMs ?? WORKERS_AI_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("llm-gateway: the Workers AI timeout must be a whole number of milliseconds");
    this.ai = ai;
    this.timeoutMs = timeoutMs;
  }

  async generate(prompt: string, model: string, options: { temperature?: number; maxTokens?: number } = {}): Promise<ProviderOutput> {
    const maxTokens = options.maxTokens;
    // Never an open-ended call: the gateway always passes its clamped maxTokens, and without one nothing is sent.
    if (typeof maxTokens !== "number" || !Number.isSafeInteger(maxTokens) || maxTokens < 1) {
      throw new Error("Workers AI call refused: maxTokens is required");
    }
    const input: Record<string, unknown> = {
      messages: [{ role: "user", content: prompt }],
      max_tokens: maxTokens,
      ...(typeof options.temperature === "number" ? { temperature: options.temperature } : {}),
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProviderTimeoutError(this.name, this.timeoutMs)), this.timeoutMs);
    });
    let raw: unknown;
    try {
      raw = await Promise.race([this.ai.run(model, input), timeout]);
    } catch (error: unknown) {
      if (error instanceof ProviderTimeoutError) throw error;
      // The gateway logs a provider's message, so only the error's class, code and a short hash go on.
      throw new Error(`Workers AI error: ${await describeProviderError(error)}`);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    return readWorkersAiOutput(raw, model);
  }
}

/**
 * Reads a Workers AI text answer: `{ response, usage: { prompt_tokens, completion_tokens } }`, or the OpenAI-style
 * `{ choices: [{ message: { content } }], usage }` some models return. Token counts are passed on only when Workers AI
 * reported them; without them the gateway bills the reserved worst case. An answer with no text (or empty text) is a
 * ProviderEmptyAnswerError.
 */
export function readWorkersAiOutput(raw: unknown, model: string): ProviderOutput {
  const body = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  let text: unknown = body.response;
  if (typeof text !== "string") {
    const choice = Array.isArray(body.choices) ? (body.choices[0] as { message?: { content?: unknown }; text?: unknown } | undefined) : undefined;
    text = choice?.message?.content ?? choice?.text;
  }
  if (typeof text !== "string" || text.length === 0) throw new ProviderEmptyAnswerError();
  const usage = typeof body.usage === "object" && body.usage !== null ? (body.usage as Record<string, unknown>) : undefined;
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
  const promptTokens = count(usage?.prompt_tokens);
  const completionTokens = count(usage?.completion_tokens);
  return {
    text,
    modelUsed: model,
    ...(promptTokens !== undefined && completionTokens !== undefined ? { promptTokens, completionTokens } : {}),
  };
}
