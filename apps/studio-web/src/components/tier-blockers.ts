const TIER_BLOCKER_DESCRIPTIONS: Record<string, string> = {
  ASSERTIONS_BELOW_MIN: "Test assertions below production minimum",
  CONFORMANCE_KIT_MISSING: "Missing shared brick conformance kit suite",
  BEHAVIOUR_TEST_NOT_EXECUTED: "Behaviour test has not been executed",
  BEHAVIOUR_TEST_FAILED: "Behaviour test failed",
  DEFAULT_ADAPTER_FAKE: "Default adapter is a fake/stub implementation",
  FIDELITY_UNACKNOWLEDGED_LOSS: "Unacknowledged fidelity loss in integration spec",
  LIVE_CANARY_STALE: "Live canary check is stale or missing",
  ROUTE_PERMISSIONS_UNCHECKED: "A mutating route checks no permission",
  ROUTE_PERMISSIONS_INVALID: "A route permission exemption is incomplete or unused",
};

export function humanizeBlocker(blocker: string): string {
  return TIER_BLOCKER_DESCRIPTIONS[blocker] ?? blocker.replace(/_/g, " ").toLowerCase();
}

/**
 * Story 7.10 (AD-10): a maturity reason as copy. Some catalog reasons start with their blocker code
 * ("CONFORMANCE_KIT_MISSING: Missing shared …"); the sentence after it says the same, so the code is dropped.
 */
export function plainMaturityReason(reason: string): string;
export function plainMaturityReason(reason: string | undefined): string | undefined;
export function plainMaturityReason(reason: string | undefined): string | undefined {
  if (!reason) return reason;
  const prefixed = /^[A-Z][A-Z0-9]*_[A-Z0-9_]+:\s*(\S[\s\S]*)$/.exec(reason);
  return prefixed ? prefixed[1]! : reason;
}
