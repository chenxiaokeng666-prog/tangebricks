// Story 11.2: finds the module specifiers of plain ES module JavaScript (already type-stripped), so compose can rewrite
// them through the kit's closed map. A small scanner, not a parser: it skips comments, string and template literals and
// regular expression literals, and reports
//   - every string literal right after `from` (import ... from "x", export ... from "x"),
//   - every string literal right after the `import` keyword (import "x"),
//   - every `import(` and `require(` (dynamic loading, which compose refuses).
// `from` directly before a string literal only occurs in module syntax, so the scan needs no grammar beyond that.

export interface SpecifierSite {
  /** The specifier's text, without quotes. */
  specifier: string;
  /** Offsets of the string literal, quotes included. */
  start: number;
  end: number;
}

export interface LexedModule {
  specifiers: SpecifierSite[];
  /** `import(` or `require(` found (at these offsets): loading decided at run time. */
  dynamic: number[];
}

interface Token {
  kind: "ident" | "string" | "punct" | "template" | "regex" | "number";
  value: string;
  start: number;
  end: number;
}

const REGEX_AFTER_KEYWORD = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "instanceof", "yield", "await"]);
const REGEX_AFTER_PUNCT = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^", "=>"]);

const isIdentStart = (c: string) => /[A-Za-z_$\u0080-￿]/.test(c);
const isIdentPart = (c: string) => /[A-Za-z0-9_$\u0080-￿]/.test(c);

export class LexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LexError";
  }
}

function tokenize(code: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = code.length;
  const last = () => tokens[tokens.length - 1];
  const regexAllowed = () => {
    const t = last();
    if (!t) return true;
    if (t.kind === "ident") return REGEX_AFTER_KEYWORD.has(t.value);
    if (t.kind === "punct") return REGEX_AFTER_PUNCT.has(t.value);
    return false;
  };
  // Template literals nest through ${ ... }: this stack holds the brace depth at which each open template resumes.
  const templateStack: number[] = [];
  let braceDepth = 0;

  const readString = (quote: string): number => {
    let j = i + 1;
    while (j < n) {
      const c = code[j]!;
      if (c === "\\") j += 2;
      else if (c === quote) return j + 1;
      else if (c === "\n" || c === "\r") throw new LexError(`unterminated string at ${i}`);
      else j += 1;
    }
    throw new LexError(`unterminated string at ${i}`);
  };
  /** Reads template text from i (just after ` or }) to the next ` (end) or ${ (hole). */
  const readTemplateChunk = (): { end: number; closed: boolean } => {
    let j = i;
    while (j < n) {
      const c = code[j]!;
      if (c === "\\") j += 2;
      else if (c === "`") return { end: j + 1, closed: true };
      else if (c === "$" && code[j + 1] === "{") return { end: j + 2, closed: false };
      else j += 1;
    }
    throw new LexError(`unterminated template literal`);
  };

  while (i < n) {
    const c = code[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v" || c === " " || c === "﻿") {
      i += 1;
      continue;
    }
    if (c === "/" && code[i + 1] === "/") {
      const nl = code.indexOf("\n", i);
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    if (c === "/" && code[i + 1] === "*") {
      const close = code.indexOf("*/", i + 2);
      if (close === -1) throw new LexError(`unterminated comment at ${i}`);
      i = close + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = readString(c);
      tokens.push({ kind: "string", value: code.slice(i + 1, end - 1), start: i, end });
      i = end;
      continue;
    }
    if (c === "`") {
      const start = i;
      i += 1;
      const chunk = readTemplateChunk();
      i = chunk.end;
      if (!chunk.closed) templateStack.push(braceDepth);
      tokens.push({ kind: "template", value: "", start, end: i });
      continue;
    }
    if (c === "}" && templateStack.length > 0 && templateStack[templateStack.length - 1] === braceDepth) {
      templateStack.pop();
      const start = i;
      i += 1;
      const chunk = readTemplateChunk();
      i = chunk.end;
      if (!chunk.closed) templateStack.push(braceDepth);
      tokens.push({ kind: "template", value: "", start, end: i });
      continue;
    }
    if (c === "/" && regexAllowed()) {
      const start = i;
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const d = code[j]!;
        if (d === "\\") j += 2;
        else if (d === "\n" || d === "\r") throw new LexError(`unterminated regular expression at ${start}`);
        else if (inClass) {
          if (d === "]") inClass = false;
          j += 1;
        } else if (d === "[") {
          inClass = true;
          j += 1;
        } else if (d === "/") {
          j += 1;
          break;
        } else j += 1;
      }
      while (j < n && isIdentPart(code[j]!)) j += 1;
      tokens.push({ kind: "regex", value: "", start, end: j });
      i = j;
      continue;
    }
    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < n && isIdentPart(code[j]!)) j += 1;
      tokens.push({ kind: "ident", value: code.slice(i, j), start: i, end: j });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(code[i + 1] ?? ""))) {
      let j = i + 1;
      while (j < n && /[0-9A-Za-z_.]/.test(code[j]!)) j += 1;
      tokens.push({ kind: "number", value: code.slice(i, j), start: i, end: j });
      i = j;
      continue;
    }
    if (c === "=" && code[i + 1] === ">") {
      tokens.push({ kind: "punct", value: "=>", start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (c === "{") braceDepth += 1;
    if (c === "}") braceDepth -= 1;
    // `)` and `]` end an expression: a following "/" divides.
    tokens.push({ kind: "punct", value: c, start: i, end: i + 1 });
    i += 1;
  }
  return tokens;
}

/** The specifiers and dynamic loads in a module's code. Throws LexError on code it cannot scan. */
export function lexModule(code: string): LexedModule {
  const tokens = tokenize(code);
  const specifiers: SpecifierSite[] = [];
  const dynamic: number[] = [];
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k]!;
    const prev = tokens[k - 1];
    const next = tokens[k + 1];
    if (t.kind === "string" && prev?.kind === "ident" && (prev.value === "from" || prev.value === "import")) {
      // `import "x"` only when the import keyword starts the statement (not `x.import "y"`, which is not JS anyway).
      const beforePrev = tokens[k - 2];
      if (prev.value === "import" && beforePrev?.kind === "punct" && beforePrev.value === ".") continue;
      specifiers.push({ specifier: t.value, start: t.start, end: t.end });
      continue;
    }
    if (t.kind === "ident" && (t.value === "import" || t.value === "require") && next?.kind === "punct" && next.value === "(") {
      if (prev?.kind === "punct" && prev.value === ".") continue; // obj.require(...) is a method, not module loading
      dynamic.push(t.start);
    }
  }
  return { specifiers, dynamic };
}

/** Replaces each specifier site's string literal with a new specifier (double-quoted). */
export function rewriteSpecifiers(code: string, sites: SpecifierSite[], to: (specifier: string) => string): string {
  let out = "";
  let at = 0;
  for (const site of [...sites].sort((a, b) => a.start - b.start)) {
    out += code.slice(at, site.start) + JSON.stringify(to(site.specifier));
    at = site.end;
  }
  return out + code.slice(at);
}
