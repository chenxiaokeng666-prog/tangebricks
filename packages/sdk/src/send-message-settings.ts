/**
 * Story 9.13 (J2): Send message (omnichannel-outbound.send_message) can take its recipient, subject and body from its
 * own settings, which the canvas inspector fills with text or with data from earlier steps. Each setting that holds
 * text after its expressions are resolved wins over the same field of the step's input (the `in` port's message); an
 * empty setting leaves the input's field as it was, so a workflow that sends its input as the message works as before.
 * The brick's executor and Studio's test-mode preview (packages/runtime dry-run.ts) both read the message through this
 * one function.
 */

/** The step setting that fills each message field: the inspector's "Send to" is `to`. */
export const SEND_MESSAGE_SETTINGS = { recipient: "to", subject: "subject", body: "body" } as const;

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The settings that hold text (after resolution), by message field. */
function settingsWithText(data: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [field, key] of Object.entries(SEND_MESSAGE_SETTINGS)) {
    const value = data[key];
    if (typeof value === "string" && value.trim().length > 0) out[field] = value;
    else if (typeof value === "number" || typeof value === "boolean") out[field] = String(value);
  }
  return out;
}

/**
 * The message a Send message step sends: its input with the settings that hold text laid over it. Null when the input
 * is not an object and no setting holds text (there is no message at all).
 */
export function sendMessageFromStep(data: Readonly<Record<string, unknown>>, input: unknown): Record<string, unknown> | null {
  const settings = settingsWithText(data);
  if (!isPlainObject(input) && Object.keys(settings).length === 0) return null;
  return { ...(isPlainObject(input) ? input : {}), ...settings };
}
