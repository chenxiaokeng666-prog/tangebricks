// Story 7.4: the expression field and the secret field (component-specs 3). Inserting an upstream field as a pill, the
// raw toggle round trip without loss, and the secret field's masked value and `sec_` handles.
import { LightningIcon, TableIcon } from "@phosphor-icons/react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExpressionField, parseExpression } from "../../src/ui/expression-field.tsx";
import type { UpstreamStep } from "../../src/ui/expression-field.tsx";
import { Field } from "../../src/ui/field.tsx";
import { SecretField } from "../../src/ui/secret-field.tsx";

afterEach(cleanup);

const UPSTREAM: UpstreamStep[] = [
  {
    id: "trigger",
    label: "Webhook received",
    icon: LightningIcon,
    fields: [
      { path: "steps.trigger.body.email", label: "email" },
      { path: "steps.trigger.body.amount", label: "amount" },
    ],
  },
  { id: "lookup", label: "Find customer", icon: TableIcon, fields: [{ path: "steps.lookup.row.name", label: "name" }] },
];

describe("parseExpression", () => {
  it("splits text and tokens, and joining them gives the input back exactly", () => {
    const input = "Hi {{ steps.lookup.row.name }}, you owe {{steps.trigger.body.amount}}{{x}} {not a token} {{";
    const segments = parseExpression(input);
    expect(segments.filter((s) => s.kind === "pill").map((s) => (s.kind === "pill" ? s.path : ""))).toEqual([
      "steps.lookup.row.name",
      "steps.trigger.body.amount",
      "x",
    ]);
    expect(segments.map((s) => (s.kind === "text" ? s.text : s.raw)).join("")).toBe(input);
  });
});

describe("ExpressionField", () => {
  const editor = () => screen.getByRole("textbox", { name: "Send to" });

  it("shows tokens as pills with the field name, not the raw text", () => {
    render(
      <Field label="Send to">
        <ExpressionField upstream={UPSTREAM} defaultValue="To {{steps.trigger.body.email}}" />
      </Field>,
    );
    const pills = editor().querySelectorAll("[data-slot=expression-pill]");
    expect(pills).toHaveLength(1);
    expect(pills[0]!.textContent).toBe("email");
    expect(editor().textContent).not.toContain("{{");
    expect(editor().getAttribute("contenteditable")).toBe("true");
  });

  it("inserts an upstream field from the picker (a two-level menu the keyboard walks) as a pill", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <Field label="Send to">
        <ExpressionField upstream={UPSTREAM} onValueChange={onValueChange} />
      </Field>,
    );
    const picker = screen.getByRole("button", { name: "Data from earlier steps" });
    picker.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("Webhook received")).toBeTruthy();
    expect(within(menu).getByText("Find customer")).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("menuitem"));
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}"); // email, amount, then name
    await waitFor(() => expect(onValueChange).toHaveBeenLastCalledWith("{{steps.lookup.row.name}}"));
    const pill = editor().querySelector("[data-slot=expression-pill]")!;
    expect(pill.textContent).toBe("name");
    await waitFor(() => expect(document.activeElement).toBe(picker));
  });

  it("the raw toggle shows the {{…}} text, takes edits, and goes back to pills without losing a character", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const original = "Invoice for {{ steps.lookup.row.name }} ({{steps.trigger.body.amount}})";
    render(
      <Field label="Send to">
        <ExpressionField upstream={UPSTREAM} defaultValue={original} onValueChange={onValueChange} />
      </Field>,
    );
    expect(editor().querySelectorAll("[data-slot=expression-pill]")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Edit as text" }));
    const raw = screen.getByRole("textbox", { name: "Send to" }) as HTMLInputElement;
    expect(raw.tagName).toBe("INPUT");
    expect(raw.value).toBe(original);

    await user.click(screen.getByRole("button", { name: "Show as pills" }));
    expect(editor().getAttribute("role")).toBe("textbox");
    expect([...editor().querySelectorAll<HTMLElement>("[data-slot=expression-pill]")].map((p) => p.textContent)).toEqual(["name", "amount"]);
    expect(onValueChange).not.toHaveBeenCalled();

    // Back to raw: still exactly the original, spacing inside the braces included.
    await user.click(screen.getByRole("button", { name: "Edit as text" }));
    const again = screen.getByRole("textbox", { name: "Send to" }) as HTMLInputElement;
    expect(again.value).toBe(original);

    // An edit in the raw view becomes a pill.
    await user.click(again);
    await user.keyboard("{End} to {{{{steps.trigger.body.email}}");
    expect(onValueChange).toHaveBeenLastCalledWith(`${original} to {{steps.trigger.body.email}}`);
    await user.click(screen.getByRole("button", { name: "Show as pills" }));
    expect([...editor().querySelectorAll<HTMLElement>("[data-slot=expression-pill]")].map((p) => p.textContent)).toEqual(["name", "amount", "email"]);
  });

  it("typing in the pill editor keeps the pills' text in the value", () => {
    const onValueChange = vi.fn();
    render(
      <Field label="Send to">
        <ExpressionField upstream={UPSTREAM} defaultValue="{{steps.trigger.body.email}}" onValueChange={onValueChange} />
      </Field>,
    );
    const el = editor();
    el.append(document.createTextNode(" and more"));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    expect(onValueChange).toHaveBeenLastCalledWith("{{steps.trigger.body.email}} and more");
  });

  it("disabled with reason: not editable, the picker says why", () => {
    render(
      <Field label="Send to" disabledReason="Connect an email provider to edit this.">
        <ExpressionField upstream={UPSTREAM} defaultValue="{{steps.trigger.body.email}}" />
      </Field>,
    );
    expect(editor().getAttribute("contenteditable")).toBe("false");
    expect(editor().getAttribute("aria-disabled")).toBe("true");
    const picker = screen.getByRole("button", { name: "Data from earlier steps" });
    expect(picker.getAttribute("aria-disabled")).toBe("true");
    const ids = (picker.getAttribute("aria-describedby") ?? "").split(" ");
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toContain("Connect an email provider to edit this.");
  });
});

describe("SecretField", () => {
  it("lists only sec_ handles and picks one", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<SecretField label="Stripe key" handles={["sec_stripe_live", "sec_sendgrid", "api_key_legacy"]} onValueChange={onValueChange} />);
    expect(screen.getByRole("radio", { name: "Use a saved secret" }).getAttribute("aria-checked")).toBe("true");
    const select = screen.getByRole("combobox", { name: "Saved secret" });
    select.focus();
    await user.keyboard("{Enter}");
    const listbox = await screen.findByRole("listbox");
    expect(
      within(listbox)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["sec_stripe_live", "sec_sendgrid"]);
    await user.click(within(listbox).getByRole("option", { name: "sec_sendgrid" }));
    await waitFor(() => expect(onValueChange).toHaveBeenLastCalledWith({ kind: "saved", handle: "sec_sendgrid" }));
  });

  it("adds a new value in a masked input", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<SecretField label="Stripe key" handles={["sec_stripe_live"]} onValueChange={onValueChange} />);
    await user.click(screen.getByRole("radio", { name: "Add new" }));
    const input = screen.getByLabelText("Secret value") as HTMLInputElement;
    expect(input.type).toBe("password");
    await user.type(input, "abc");
    expect(onValueChange).toHaveBeenLastCalledWith({ kind: "new", value: "abc" });
  });

  it("with no saved secrets, starts on Add new and says why the saved option is off", () => {
    render(<SecretField label="SendGrid key" handles={["api_key_legacy"]} />);
    const saved = screen.getByRole("radio", { name: "Use a saved secret" });
    expect(saved.hasAttribute("disabled") || saved.getAttribute("aria-disabled") === "true").toBe(true);
    expect(screen.getByText("No saved secrets yet. Add one below.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Add new" }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByLabelText("Secret value") as HTMLInputElement).type).toBe("password");
  });
});
