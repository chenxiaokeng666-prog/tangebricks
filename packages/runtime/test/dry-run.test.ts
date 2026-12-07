import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { catalog } from "@tangebricks/assembler/catalog";
import type { D1Like, Executor } from "@tangebricks/sdk";
import { ensureTelemetryTables, getRunRecord, listStepEventsForRun } from "@tangebricks/telemetry";
import {
  DryRunInputError,
  buildExecutorsFromCatalog,
  buildRegistryFromCatalog,
  executeWorkflowRun,
  isDryRunExecutor,
  isNotConfiguredExecutor,
  previewBrickAction,
  rehearseStep,
  withDryBrickActions,
} from "../src/index.ts";
import type { DryRunStepOutput } from "../src/index.ts";

// Story 9.2: a test of a brick action with no executor checks its inputs and says what it would do, `sent: false`.
const db = (env as unknown as { DB: D1Like }).DB;
const registry = buildRegistryFromCatalog(catalog);
const executors = buildExecutorsFromCatalog(catalog);
const SEND = "omnichannel-outbound.send_message";
const MESSAGE = { recipient: "priya@example.com", subject: "Low balance", body: "Your balance is below 50 credits." };

const graph = {
  nodes: [
    { id: "trig", type: "trigger.manual", data: {} },
    { id: "check", type: "core.if", data: { field: "balance", operator: "lt", value: 50 } },
    { id: "send", type: SEND, data: { channel: "email" } },
  ],
  edges: [
    { id: "e1", source: "trig", sourceHandle: "out", target: "check", targetHandle: "in" },
    { id: "e2", source: "check", sourceHandle: "true", target: "send", targetHandle: "in" },
  ],
};

function preview(inputs: Record<string, unknown>, data: Record<string, unknown> = { channel: "email" }): DryRunStepOutput {
  return previewBrickAction(SEND, registry.get(SEND), { nodeId: "send", data, inputs });
}

function previewError(inputs: Record<string, unknown>, data?: Record<string, unknown>): DryRunInputError {
  try {
    preview(inputs, data);
  } catch (error) {
    if (error instanceof DryRunInputError) return error;
    throw error;
  }
  throw new Error("expected a DryRunInputError");
}

describe("previewBrickAction: Send message", () => {
  test("a valid message is described as the message that would be sent, not sent", () => {
    expect(preview({ in: { ...MESSAGE, balance: 20 } })).toEqual({
      sent: false,
      mode: "dry",
      nodeType: SEND,
      summary: "Would send an email to priya@example.com.",
      wouldDo: { channel: "email", ...MESSAGE },
      note: expect.stringMatching(/^Not sent\./),
    });
    expect(preview({ in: { recipient: "+14155550123", body: "hi" } }, { channel: "sms" }).wouldDo).toEqual({
      channel: "sms",
      recipient: "+14155550123",
      body: "hi",
    });
    expect(preview({ in: { recipient: "a@b.co", template: { name: "low_balance", variables: { n: "20" } } } }).wouldDo).toEqual({
      channel: "email",
      recipient: "a@b.co",
      template: { name: "low_balance", variables: { n: "20" } },
    });
  });

  test.each([
    ["no input", {}, "in"],
    ["input not an object", { in: "hello" }, "in"],
    ["no recipient", { in: { body: "x" } }, "recipient"],
    ["two recipients", { in: { recipient: "a@b.co, c@d.co", body: "x" } }, "recipient"],
    ["not an email", { in: { recipient: "priya", body: "x" } }, "recipient"],
    ["header break", { in: { recipient: "a@b.co\r\nBcc: x@y.z", body: "x" } }, "recipient"],
    ["no body or template", { in: { recipient: "a@b.co" } }, "body"],
    ["long subject", { in: { recipient: "a@b.co", body: "x", subject: "s".repeat(256) } }, "subject"],
    ["unknown channel", { in: { recipient: "a@b.co", body: "x", channel: "fax" } }, "channel"],
    ["template without a name", { in: { recipient: "a@b.co", template: {} } }, "template"],
  ])("%s fails with what, why and a fix", (_name, inputs, field) => {
    const err = previewError(inputs);
    expect(err.field).toBe(field);
    expect(err.why.length).toBeGreaterThan(0);
    expect(err.whatToDo.length).toBeGreaterThan(0);
    expect(err.message).toMatch(/^DRY_RUN_INVALID_INPUT: omnichannel-outbound\.send_message \(send\) was not sent:/);
  });

  test("a setting that is not valid, or still holds an unresolved expression, fails", () => {
    expect(previewError({ in: MESSAGE }, { channel: "pigeon" }).field).toBe("channel");
    expect(previewError({ in: MESSAGE }, { channel: "{{ steps.gone.output.channel }}" }).field).toBe("channel");
  });
});

describe("withDryBrickActions", () => {
  test("only NOT_CONFIGURED brick executors become dry; core and integration executors are kept", () => {
    const dry = withDryBrickActions(registry, executors);
    expect(isNotConfiguredExecutor(executors.get(SEND))).toBe(true);
    expect(isDryRunExecutor(dry.get(SEND))).toBe(true);
    expect(dry.get("core.if")).toBe(executors.get("core.if"));
    expect(dry.get("core.http_request")).toBe(executors.get("core.http_request"));
    for (const [type, fn] of executors) {
      if (!isNotConfiguredExecutor(fn)) expect(dry.get(type), type).toBe(fn);
    }
    const injected: Executor = async () => ({ out: { ran: true } });
    const withReal = withDryBrickActions(registry, new Map([[SEND, injected]]));
    expect(withReal.get(SEND)).toBe(injected);
  });
});

describe("rehearseStep with dryBrickActions", () => {
  const request = { workflowId: "wf_alert", nodeId: "send", nodeType: SEND, config: { channel: "email" }, workspaceId: "ws_dry" };

  test("passes with the message that would be sent, `mode: dry`, `sent: false`; makes no outbound call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await rehearseStep({ ...request, input: { in: MESSAGE } }, { registry, executors, dryBrickActions: true });
    expect(result.status).toBe("succeeded");
    expect(result.mode).toBe("dry");
    expect(result.sent).toBe(false);
    expect((result.output.out as DryRunStepOutput).wouldDo).toEqual({ channel: "email", ...MESSAGE });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  test("the dry executor never reads a secret, a binding or a connection", async () => {
    const secret = vi.fn();
    const binding = vi.fn();
    const connection = vi.fn();
    const dry = withDryBrickActions(registry, executors).get(SEND)!;
    const ctx = {
      nodeId: "send",
      runId: "r",
      idempotencyKey: "r:send",
      workspaceId: "ws_dry",
      data: { channel: "email" },
      inputs: { in: MESSAGE },
      secret,
      binding,
    };
    Object.defineProperty(ctx, "connection", { value: connection, enumerable: false });
    await expect(dry(ctx as never)).resolves.toMatchObject({ out: { sent: false, mode: "dry" } });
    expect(secret).not.toHaveBeenCalled();
    expect(binding).not.toHaveBeenCalled();
    expect(connection).not.toHaveBeenCalled();
  });

  test("invalid inputs fail with what, why and a fix, still `sent: false`", async () => {
    const result = await rehearseStep({ ...request, input: { in: { body: "x" } } }, { registry, executors, dryBrickActions: true });
    expect(result.status).toBe("failed");
    expect(result.mode).toBe("dry");
    expect(result.sent).toBe(false);
    expect(result.error?.field).toBe("recipient");
    expect(result.error?.whatHappened).toMatch(/tested without sending.*Nothing was sent/);
    expect(result.error?.why).toBe("The message has no recipient.");
    expect(result.error?.whatToDo).toMatch(/recipient/);
  });

  test("without dryBrickActions the same step still fails NOT_CONFIGURED", async () => {
    const result = await rehearseStep({ ...request, input: { in: MESSAGE } }, { registry, executors });
    expect(result.status).toBe("failed");
    expect(result.mode).toBe("run");
    expect(result.sent).toBeUndefined();
    expect(result.error?.message).toMatch(/^NOT_CONFIGURED: omnichannel-outbound\.send_message/);
  });

  test("a secret value in the message is shown as [REDACTED]", async () => {
    const secret = "sk_live_dry_preview_canary_4455";
    const result = await rehearseStep(
      { ...request, input: { in: { ...MESSAGE, body: `key ${secret}` } } },
      { registry, executors, dryBrickActions: true, secretValues: [secret] },
    );
    expect(result.status).toBe("succeeded");
    expect(JSON.stringify(result)).not.toContain(secret);
    expect((result.output.out as DryRunStepOutput).wouldDo.body).toBe("key [REDACTED]");
  });
});

describe("executeWorkflowRun with testMode", () => {
  beforeEach(async () => {
    await ensureTelemetryTables(db);
    await db.batch([db.prepare("DELETE FROM px_step_events"), db.prepare("DELETE FROM px_runs")]);
  });

  test("trigger, If and Send message: a test run passes, Send message is not sent, the run is recorded as a test", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await executeWorkflowRun(
      { runId: "run_dry_1", workflowId: "wf_alert", workspaceId: "ws_dry", triggerPayload: { balance: 20, ...MESSAGE }, graph },
      { registry, executors, db, testMode: true },
    );
    expect(res.runStatus).toBe("succeeded");
    expect(res.mode).toBe("test");
    expect(res.triggerType).toBe("test");
    expect(res.notSent).toEqual(["send"]);
    expect(res.stepErrors).toEqual({});
    const out = res.outputs.send?.out as DryRunStepOutput;
    expect(out.sent).toBe(false);
    expect(out.mode).toBe("dry");
    expect(out.wouldDo).toEqual({ channel: "email", ...MESSAGE });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    expect((await getRunRecord(db, "run_dry_1", { workspaceId: "ws_dry" }))?.triggerType).toBe("test");
    const sendEvent = (await listStepEventsForRun(db, "run_dry_1", { workspaceId: "ws_dry" })).find((e) => e.nodeId === "send" && e.status === "succeeded");
    expect(sendEvent?.outputPreview).toContain('"sent":false');
    expect(sendEvent?.outputPreview).toContain('"mode":"dry"');
  });

  test("invalid inputs fail the test run with what, why and a fix", async () => {
    const res = await executeWorkflowRun(
      { runId: "run_dry_2", workflowId: "wf_alert", workspaceId: "ws_dry", triggerPayload: { balance: 20, recipient: "priya" }, graph },
      { registry, executors, testMode: true },
    );
    expect(res.runStatus).toBe("failed");
    expect(res.notSent).toEqual(["send"]);
    expect(res.failed.send).toMatch(/^DRY_RUN_INVALID_INPUT/);
    expect(res.stepErrors?.send).toMatchObject({ field: "recipient", why: "The recipient is not one valid email address." });
    expect(res.stepErrors?.send?.whatToDo).toMatch(/name@example\.com/);
  });

  test("a real run of the same workflow still fails NOT_CONFIGURED", async () => {
    const res = await executeWorkflowRun(
      { runId: "run_real_1", workflowId: "wf_alert", workspaceId: "ws_dry", triggerPayload: { balance: 20, ...MESSAGE }, graph },
      { registry, executors },
    );
    expect(res.runStatus).toBe("failed");
    expect(res.mode).toBe("run");
    expect(res.triggerType).toBe("manual");
    expect(res.notSent).toEqual([]);
    expect(res.stepErrors).toBeUndefined();
    expect(res.failed.send).toMatch(/^NOT_CONFIGURED: omnichannel-outbound\.send_message/);
  });

  test("a test run is refused in production", async () => {
    await expect(
      executeWorkflowRun(
        { workflowId: "wf_alert", workspaceId: "ws_dry", triggerPayload: {}, graph },
        { registry, executors, testMode: true, pxEnv: "production" },
      ),
    ).rejects.toThrow(/^REHEARSAL_FORBIDDEN_IN_PRODUCTION/);
  });
});
