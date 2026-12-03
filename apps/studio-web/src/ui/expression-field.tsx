import { BracketsCurlyIcon, CodeIcon } from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import { Button } from "./button.tsx";
import { fieldAria, useFieldControl } from "./field.tsx";
import { Input, WELL_CLASS, WELL_HEIGHT } from "./input.tsx";
import { cn } from "./lib/utils.ts";
import { Menu } from "./menu.tsx";

// Expression field (component-specs 3, step settings): the Geist Mono pill editor. "Data from earlier steps" opens a
// picker of the upstream fields, grouped by step (a two-level tree the arrow keys walk), and an inserted field shows
// as a pill with its name, not the raw `{{…}}`. The raw toggle switches to the plain text and back without losing a
// character: a pill keeps the exact text it was made from. The upstream fields come in as props; this component never
// fetches them.

interface UpstreamField {
  /** The expression path, as written between the braces: `steps.trigger.body.email`. */
  path: string;
  /** The name the pill shows: `email`. */
  label: string;
}

export interface UpstreamStep {
  id: string;
  /** The step's name in the picker: "Webhook received". */
  label: string;
  icon?: Icon;
  fields: UpstreamField[];
}

export interface ExpressionFieldProps {
  upstream: UpstreamStep[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Starts in raw text instead of pills. */
  defaultRaw?: boolean;
  /** Labels the editor when it is not inside a Field. */
  "aria-label"?: string;
  /** Layout classes only. */
  className?: string;
}

type Segment = { kind: "text"; text: string } | { kind: "pill"; raw: string; path: string };

const TOKEN = /\{\{([^{}]*)\}\}/g;

/** Text and `{{path}}` tokens, in order. Joining every segment's text gives the input back exactly. */
export function parseExpression(value: string): Segment[] {
  const segments: Segment[] = [];
  let last = 0;
  for (const match of value.matchAll(TOKEN)) {
    if (match.index > last) segments.push({ kind: "text", text: value.slice(last, match.index) });
    segments.push({ kind: "pill", raw: match[0], path: match[1]!.trim() });
    last = match.index + match[0].length;
  }
  if (last < value.length) segments.push({ kind: "text", text: value.slice(last) });
  return segments;
}

/** The expression text of the editor's DOM: text as typed, each pill as the exact token it came from. */
function serialize(node: Node, stop?: { container: Node; offset: number }): { text: string; done: boolean } {
  let text = "";
  const children = [...node.childNodes];
  for (let i = 0; i < children.length; i++) {
    if (stop && stop.container === node && i === stop.offset) return { text, done: true };
    const child = children[i]!;
    if (child.nodeType === Node.TEXT_NODE) {
      if (stop && stop.container === child) return { text: text + (child.textContent ?? "").slice(0, stop.offset), done: true };
      text += child.textContent ?? "";
    } else if (child instanceof HTMLElement && child.dataset.raw !== undefined) {
      text += child.dataset.raw;
    } else if (child instanceof HTMLElement && child.tagName !== "BR") {
      const inner = serialize(child, stop);
      text += inner.text;
      if (inner.done) return { text, done: true };
    }
  }
  return { text, done: stop !== undefined && stop.container === node };
}

export function ExpressionField({ upstream, value, defaultValue = "", onValueChange, defaultRaw = false, className, ...own }: ExpressionFieldProps) {
  const field = useFieldControl();
  const aria = fieldAria(field, {});
  const disabled = field?.disabled ?? false;
  const [text, setText] = useState(value ?? defaultValue);
  const [raw, setRaw] = useState(defaultRaw);
  // The editor's DOM is the browser's while you type. It is rebuilt from `text` only when the text changes from
  // outside the editor (an insert, the raw view, a new `value`), which bumps the version.
  const [version, setVersion] = useState(0);
  const [rendered, setRendered] = useState(text);
  const rebuild = (next: string) => {
    setRendered(next);
    setVersion((v) => v + 1);
  };
  const emitted = useRef(text);
  const editor = useRef<HTMLDivElement>(null);
  const caret = useRef<number | null>(null);

  useEffect(() => {
    if (value !== undefined && value !== emitted.current) {
      emitted.current = value;
      setText(value);
      rebuild(value);
    }
  }, [value]);

  const labels = useMemo(() => {
    const map = new Map<string, { label: string; icon?: Icon }>();
    for (const step of upstream) for (const f of step.fields) map.set(f.path, { label: f.label, icon: step.icon });
    return map;
  }, [upstream]);

  const commit = (next: string, rebuildEditor: boolean) => {
    emitted.current = next;
    setText(next);
    if (rebuildEditor) rebuild(next);
    onValueChange?.(next);
  };

  const rememberCaret = () => {
    const el = editor.current;
    const selection = el ? el.ownerDocument.getSelection() : null;
    if (!el || !selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!el.contains(range.startContainer)) return;
    caret.current = serialize(el, { container: range.startContainer, offset: range.startOffset }).text.length;
  };

  const insert = (path: string) => {
    const token = `{{${path}}}`;
    const at = raw ? text.length : Math.min(caret.current ?? text.length, text.length);
    caret.current = at + token.length;
    commit(text.slice(0, at) + token + text.slice(at), true);
  };

  // Pills are rendered from the text of the last rebuild; React leaves the browser's edits alone in between.
  const content = useMemo(
    () =>
      parseExpression(rendered).map((segment, i) => {
        if (segment.kind === "text") return segment.text;
        const known = labels.get(segment.path);
        const PillIcon = known?.icon;
        return (
          <span
            key={i}
            contentEditable={false}
            data-raw={segment.raw}
            data-slot="expression-pill"
            title={segment.path}
            className="mx-0.5 inline-flex items-center gap-1 rounded-sm bg-surface-4 px-1.5 align-baseline type-mono text-text-primary ring-1 ring-border-3"
          >
            {PillIcon ? <PillIcon size={12} aria-hidden="true" className="shrink-0 text-text-secondary" /> : null}
            {known?.label ?? (segment.path.split(".").pop() || segment.path)}
          </span>
        );
      }),
    [rendered, labels],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter") event.preventDefault(); // one line
  };
  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    // Plain text only, so pasted markup never becomes part of the expression.
    event.preventDefault();
    rememberCaret();
    const pasted = event.clipboardData.getData("text/plain").replace(/[\r\n]+/g, " ");
    const at = caret.current ?? text.length;
    caret.current = at + pasted.length;
    commit(text.slice(0, at) + pasted + text.slice(at), true);
  };

  const picker = (
    <Menu
      trigger={
        disabled ? (
          <Button size="dense" icon={BracketsCurlyIcon} disabled disabledReason={field?.disabledReason ?? ""}>
            Data from earlier steps
          </Button>
        ) : (
          <Button size="dense" icon={BracketsCurlyIcon}>
            Data from earlier steps
          </Button>
        )
      }
      items={upstream.map((step) => ({
        group: step.label,
        items: step.fields.map((f) => ({ label: f.label, icon: step.icon, onSelect: () => insert(f.path) })),
      }))}
    />
  );

  return (
    <div data-slot="expression-field" className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {raw ? (
        <Input
          mono
          id={aria.id}
          aria-label={own["aria-label"]}
          aria-describedby={aria["aria-describedby"]}
          aria-invalid={aria["aria-invalid"]}
          value={text}
          disabled={disabled}
          onChange={(event) => commit(event.target.value, false)}
          spellCheck={false}
        />
      ) : (
        <div
          key={version}
          ref={editor}
          id={aria.id}
          role="textbox"
          aria-multiline="false"
          aria-label={own["aria-label"]}
          aria-labelledby={own["aria-label"] ? undefined : field?.labelId}
          aria-describedby={aria["aria-describedby"]}
          aria-invalid={aria["aria-invalid"]}
          aria-disabled={disabled || undefined}
          contentEditable={!disabled}
          suppressContentEditableWarning
          spellCheck={false}
          tabIndex={disabled ? -1 : 0}
          data-slot="expression-editor"
          onInput={(event) => commit(serialize(event.currentTarget).text, false)}
          onKeyDown={onKeyDown}
          onKeyUp={rememberCaret}
          onMouseUp={rememberCaret}
          onBlur={rememberCaret}
          onPaste={onPaste}
          className={cn(WELL_CLASS, WELL_HEIGHT.default, "block cursor-text overflow-x-auto overflow-y-hidden py-1.5 whitespace-pre type-mono")}
        >
          {content}
        </div>
      )}
      <div className="flex items-center gap-2">
        {picker}
        <Button
          size="dense"
          variant="ghost"
          icon={CodeIcon}
          aria-pressed={raw}
          onClick={() => {
            if (raw) rebuild(text);
            setRaw(!raw);
          }}
        >
          {raw ? "Show as pills" : "Edit as text"}
        </Button>
      </div>
    </div>
  );
}
