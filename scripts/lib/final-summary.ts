// Story 3.9: benchmark line 8 ("final summary"). The building agent ends its last reply with a fixed, delimited block that
// reads the brief back: the app's purpose, the entities and bricks it chose and why, the decisions it made where the brief
// was ambiguous, and the preview URL it deployed. The harness checks the block against what exists (the final blueprint
// and the preview Studio deployed), never against the prompt, so echoing the brief cannot pass it.
//
// The check is deterministic. Case and whitespace are normalised (and markdown `*` and backticks dropped). It needs:
// - the block, between a `SUMMARY:` line and an `END SUMMARY` line (the last such block of the message);
// - the five fields, each with some text: Purpose, Entities, Bricks, Decisions, Preview;
// - every entity of the final blueprint and every enabled brick id named inside the block (as a whole word);
// - the preview URL inside the block;
// - nothing listed under Entities or Bricks that is not in the blueprint. A listed item is a line (the least indented
//   ones; or, on a one-line field, a comma- or semicolon-separated part) that starts with a name followed by nothing,
//   ":", "(", " - " or a dash.

/** The block the agent is asked for, as the prompt shows it. */
export const SUMMARY_TEMPLATE = [
  "SUMMARY:",
  "Purpose: <what the app is for, in a sentence or two>",
  "Entities:",
  "- <each entity of the final blueprint, by its exact name>: <why>",
  "Bricks:",
  "- <each enabled brick, by its exact id>: <why>",
  "Decisions: <each decision you made where the brief was ambiguous>",
  "Preview: <the preview workerUrl>",
  "END SUMMARY",
].join("\n");

const FIELDS = ["purpose", "entities", "bricks", "decisions", "preview"] as const;
type Field = (typeof FIELDS)[number];

export interface FinalSummaryExpectation {
  entities: string[];
  bricks: string[];
  /** The preview's worker URL as Studio recorded it; null when nothing was deployed. */
  previewUrl: string | null;
}

export interface FinalSummaryJudgement {
  outcome: "pass" | "fail";
  evidence: string;
  /** What the block lacks: fields, entities, bricks, the URL. */
  missing: string[];
  /** Names listed under Entities or Bricks that the blueprint does not have. */
  unknown: string[];
}

const normalise = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[*`]/g, "").toLowerCase();

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

/** The text between the last `SUMMARY:` line and the `END SUMMARY` line after it, or null. */
export function summaryBlockOf(message: string | null | undefined): string | null {
  if (!message) return null;
  const lines = normalise(message).split("\n");
  let start = -1;
  let block: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim().replace(/^#+\s*/, "");
    if (line.startsWith("summary:")) start = i;
    else if (/^end summary\b/.test(line) && start >= 0) {
      const first = lines[start]!.trim()
        .replace(/^#+\s*/, "")
        .slice("summary:".length);
      block = [first, ...lines.slice(start + 1, i)].join("\n");
      start = -1;
    }
  }
  return block;
}

/** The block's fields: each label's text, from its line to the next label. */
function fieldsOf(block: string): Map<Field, string> {
  const fields = new Map<Field, string>();
  let current: Field | null = null;
  for (const raw of block.split("\n")) {
    // A label starts its line (a heading's # aside); a bulleted "- preview: ..." is an item of the field above.
    const line = raw.trim().replace(/^#+\s*/, "");
    const label = new RegExp(`^(${FIELDS.join("|")})\\s*:\\s*(.*)$`).exec(line);
    if (label) {
      current = label[1] as Field;
      fields.set(current, label[2]!);
    } else if (current) fields.set(current, `${fields.get(current)}\n${raw}`);
  }
  return fields;
}

/** Splits on commas and semicolons outside parentheses. */
function topLevelParts(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
    if (ch === "(" || ch === "[") depth += 1;
    else if ((ch === ")" || ch === "]") && depth > 0) depth -= 1;
    if ((ch === "," || ch === ";") && depth === 0) {
      parts.push(current);
      current = "";
    } else current += ch;
  }
  parts.push(current);
  return parts;
}

/** The names a field lists (see the file comment); prose that does not start with a name is not an item. */
function listedNames(text: string): string[] {
  // Nested lines (an entity's fields under it, say) are not items: only the least-indented lines below the label count.
  const [first = "", ...rest] = text.split("\n");
  const below = rest.filter((l) => l.trim() !== "");
  const indent = (l: string) => l.length - l.trimStart().length;
  const top = below.length > 0 ? Math.min(...below.map(indent)) : 0;
  const lines = [first, ...below.filter((l) => indent(l) <= top)].map((l) => l.trim()).filter(Boolean);
  const items = lines.length > 1 ? lines : topLevelParts(lines[0] ?? "");
  const names: string[] = [];
  for (const item of items) {
    const stripped = item
      .trim()
      .replace(/^(?:[-*•]|\d+[.)])\s*/, "")
      .replace(/^["']/, "");
    const m = /^([a-z][a-z0-9_-]*)["']?\s*(?:$|[:(—–]|\s-\s)/.exec(stripped);
    if (m) names.push(m[1]!.replace(/-+$/, ""));
  }
  return names;
}

const named = (haystack: string, name: string) =>
  new RegExp(`(?<![a-z0-9_-])${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9_-])`).test(haystack);

const urlKey = (url: string) => collapse(url.toLowerCase()).replace(/\/+$/, "");

/** Judges the agent's final message against the final blueprint and the deployed preview. */
export function judgeFinalSummary(message: string | null | undefined, expected: FinalSummaryExpectation): FinalSummaryJudgement {
  const block = summaryBlockOf(message);
  if (block === null)
    return {
      outcome: "fail",
      evidence: "no final summary: the agent's last message has no SUMMARY: ... END SUMMARY block",
      missing: ["the summary block"],
      unknown: [],
    };
  const fields = fieldsOf(block);
  const missing: string[] = [];
  for (const field of FIELDS) if (!collapse(fields.get(field) ?? "")) missing.push(`the ${field[0]!.toUpperCase()}${field.slice(1)} field`);
  const flat = collapse(block);
  for (const entity of expected.entities) if (!named(flat, entity)) missing.push(`entity ${entity}`);
  for (const brick of expected.bricks) if (!named(flat, brick)) missing.push(`brick ${brick}`);
  if (!expected.previewUrl) missing.push("a preview URL (nothing was deployed)");
  else if (!flat.includes(urlKey(expected.previewUrl))) missing.push("the preview URL");
  const entitySet = new Set(expected.entities.map((e) => e.toLowerCase()));
  const brickSet = new Set(expected.bricks.map((b) => b.toLowerCase()));
  const unknown = [
    ...listedNames(fields.get("entities") ?? "")
      .filter((n) => !entitySet.has(n))
      .map((n) => `entity ${n}`),
    ...listedNames(fields.get("bricks") ?? "")
      .filter((n) => !brickSet.has(n))
      .map((n) => `brick ${n}`),
  ];
  const pass = missing.length === 0 && unknown.length === 0;
  const reads = `${expected.entities.length} entit${expected.entities.length === 1 ? "y" : "ies"} (${expected.entities.join(", ") || "none"}), ${expected.bricks.length} brick(s) and the preview URL`;
  return {
    outcome: pass ? "pass" : "fail",
    evidence: pass
      ? `the final summary names the purpose, ${reads}, and the decisions made, as the blueprint and preview have them`
      : `the final summary${missing.length > 0 ? ` misses ${missing.join(", ")}` : ""}${missing.length > 0 && unknown.length > 0 ? ";" : ""}${
          unknown.length > 0 ? ` lists ${unknown.join(", ")}, not in the final blueprint` : ""
        }`,
    missing,
    unknown,
  };
}
