import { describe, expect, it } from "vitest";
import { SEND_MESSAGE_SETTINGS, sendMessageFromStep } from "../src/send-message-settings.ts";
import { TRIGGER_OUTPUT_SHAPES, correctedTriggerPath, triggerOutputFields, triggerOutputShape } from "../src/trigger-outputs.ts";

// Story 9.13 (J2): the paths a trigger's output has, said once for the runtime and the canvas's 'Data from earlier steps'.
describe("triggerOutputFields", () => {
  it("Entity Record Created holds the record under record: a bound table's columns are record.<column>", () => {
    expect(
      triggerOutputFields("dynamic-entities.record_created", [
        { name: "id", dataType: "string" },
        { name: "status", dataType: "string" },
      ])?.map((f) => [f.path, f.label]),
    ).toEqual([
      ["entity", "entity"],
      ["record", "record"],
      ["record.id", "id"],
      ["record.status", "status"],
    ]);
  });

  it("the inbound webhook holds its event under event", () => {
    expect(triggerOutputFields("webhook-gateway.inbound_webhook", [{ name: "type", dataType: "string" }])?.map((f) => f.path)).toEqual([
      "verified",
      "event",
      "event.type",
    ]);
  });

  it("a trigger that spreads its payload has its fields at the top, beside its fixed fields", () => {
    expect(triggerOutputFields("core.brick_event", [{ name: "balance", dataType: "number" }])?.map((f) => f.path)).toEqual(["trigger", "event", "balance"]);
    expect(triggerOutputFields("core.webhook")?.map((f) => f.path)).toEqual(["trigger", "method", "body"]);
    expect(triggerOutputFields("trigger.manual", [{ name: "status", dataType: "string" }])?.map((f) => f.path)).toEqual(["status"]);
  });

  it("a payload field named like a fixed field is offered once", () => {
    expect(triggerOutputFields("core.brick_event", [{ name: "event", dataType: "string" }])?.map((f) => f.path)).toEqual(["trigger", "event"]);
  });

  it("a step that is not a known trigger has no shape", () => {
    expect(triggerOutputShape("core.if")).toBeUndefined();
    expect(triggerOutputFields("core.if")).toBeUndefined();
    expect(triggerOutputShape("toString")).toBeUndefined();
  });
});

describe("correctedTriggerPath", () => {
  it("names where a payload field written at the top really is", () => {
    expect(correctedTriggerPath("dynamic-entities.record_created", "status")).toBe("record.status");
    expect(correctedTriggerPath("webhook-gateway.inbound_webhook", "type.name")).toBe("event.type.name");
  });

  it("says nothing for a path that is already right, a spread payload, or an unknown step", () => {
    expect(correctedTriggerPath("dynamic-entities.record_created", "record.status")).toBeUndefined();
    expect(correctedTriggerPath("dynamic-entities.record_created", "entity")).toBeUndefined();
    expect(correctedTriggerPath("core.webhook", "status")).toBeUndefined();
    expect(correctedTriggerPath("core.if", "status")).toBeUndefined();
  });

  it("every shape that holds its payload under a field lists that field among its fixed ones", () => {
    for (const [type, shape] of Object.entries(TRIGGER_OUTPUT_SHAPES)) {
      if (shape.payloadAt)
        expect(
          shape.fixed.map((f) => f.path),
          type,
        ).toContain(shape.payloadAt);
    }
  });
});

// Story 9.13: Send message's Send to, Subject and Message settings over its input's message.
describe("sendMessageFromStep", () => {
  const input = { recipient: "input@example.com", subject: "From input", body: "input body", status: "low" };

  it("settings that hold text win; empty ones leave the input's fields", () => {
    expect(sendMessageFromStep({ channel: "email", to: "set@example.com", subject: "", body: "  " }, input)).toEqual({
      ...input,
      recipient: "set@example.com",
    });
    expect(sendMessageFromStep({ to: "a@b.co", subject: "Hi", body: "Hello" }, input)).toEqual({
      ...input,
      recipient: "a@b.co",
      subject: "Hi",
      body: "Hello",
    });
  });

  it("with no settings the input is the message, as before", () => {
    expect(sendMessageFromStep({ channel: "email" }, input)).toEqual(input);
  });

  it("settings alone make a message when the input is not one; with neither there is none", () => {
    expect(sendMessageFromStep({ to: "a@b.co", body: "hi" }, "not an object")).toEqual({ recipient: "a@b.co", body: "hi" });
    expect(sendMessageFromStep({ to: "a@b.co" }, undefined)).toEqual({ recipient: "a@b.co" });
    expect(sendMessageFromStep({}, "hello")).toBeNull();
    expect(sendMessageFromStep({ to: "", body: "" }, null)).toBeNull();
  });

  it("a resolved number becomes text; an object setting is not a message field", () => {
    expect(sendMessageFromStep({ body: 42 }, {})).toEqual({ body: "42" });
    expect(sendMessageFromStep({ body: { a: 1 } }, { body: "kept" })).toEqual({ body: "kept" });
  });

  it("the settings are to, subject and body", () => {
    expect(SEND_MESSAGE_SETTINGS).toEqual({ recipient: "to", subject: "subject", body: "body" });
  });
});
