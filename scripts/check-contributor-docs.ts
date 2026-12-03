#!/usr/bin/env node
/**
 * scripts/check-contributor-docs.ts (`pnpm docs:contributors`, story 4.9; part of `pnpm ci:gates`)
 *
 * The contributor guides and GitHub templates stay true:
 * - every `pnpm <word>` in a `sh`/`bash`/`shell` code fence of CONTRIBUTING.md and docs/brick-authoring.md names a
 *   script of the root package.json, or one of the pnpm built-ins a guide may use (PNPM_BUILTINS);
 * - every .github/ISSUE_TEMPLATE/*.md has front matter with a non-empty `name` and `about` and a `labels` key;
 * - .github/ISSUE_TEMPLATE/config.yml sets `blank_issues_enabled: false` and lists `contact_links`, each with a name,
 *   url and about;
 * - .github/pull_request_template.md exists.
 * The front matter and config are read line by line (no YAML library at the root). Exit 1 lists each problem as
 * file:line and why; exit 0 says what was checked. Nothing is written.
 *
 * Usage: node scripts/check-contributor-docs.ts [--root <dir>]   (default: this repository)
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** The guides whose shell fences are checked, relative to the root. */
const GUIDES = ["CONTRIBUTING.md", "docs/brick-authoring.md"];
/** pnpm's own commands (and the vitest binary) a guide may run; anything else must be a root package.json script. */
const PNPM_BUILTINS = new Set(["install", "exec", "vitest", "--filter", "add", "dlx", "remove"]);
/** A fence line: its marker and its info string. */
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const SHELL_INFO = /^(sh|bash|shell)$/i;

export interface ContributorDocProblem {
  /** Relative to the root, with forward slashes. */
  file: string;
  /** 1-based; 0 when the problem is the whole file. */
  line: number;
  why: string;
}

/** The `pnpm <word>` commands inside sh/bash/shell fences and in inline code spans, with their 1-based line. Shell comments are ignored. */
export function pnpmCommandsOf(markdown: string): Array<{ line: number; word: string }> {
  const out: Array<{ line: number; word: string }> = [];
  /** The open fence's marker and whether it is a shell fence; null outside a fence. */
  let fence: { marker: string; shell: boolean } | null = null;
  markdown
    .replace(/\r\n/g, "\n")
    .split("\n")
    .forEach((raw, i) => {
      if (fence === null) {
        const open = FENCE.exec(raw);
        if (open) {
          fence = { marker: open[1]!, shell: SHELL_INFO.test(open[2]!.trim()) };
          return;
        }
        // Outside a fence: a command written inline in prose, as a code span (`pnpm <word> ...`).
        for (const span of raw.matchAll(/`([^`]+)`/g))
          for (const m of span[1]!.matchAll(/(?:^|[\s;&|(])pnpm\s+([^\s;&|)]+)/g)) out.push({ line: i + 1, word: m[1]! });
        return;
      }
      const close = FENCE.exec(raw);
      if (close && close[1]!.startsWith(fence.marker) && close[2]!.trim() === "") {
        fence = null;
        return;
      }
      if (!fence.shell) return;
      const code = raw.replace(/(^|\s)#.*$/, "");
      for (const m of code.matchAll(/(?:^|[\s;&|(])pnpm\s+([^\s;&|)]+)/g)) out.push({ line: i + 1, word: m[1]! });
    });
  return out;
}

/** The problems with one guide: each fenced `pnpm <word>` that is neither a script in `scripts` nor a built-in. */
export function checkGuideCommands(file: string, markdown: string, scripts: Readonly<Record<string, string>>): ContributorDocProblem[] {
  return pnpmCommandsOf(markdown)
    .filter(({ word }) => !PNPM_BUILTINS.has(word) && !Object.hasOwn(scripts, word))
    .map(({ line, word }) => ({ file, line, why: `pnpm ${word}: no such script in package.json and not a pnpm built-in` }));
}

/** `key: value` pairs of a front matter block or a YAML mapping at column 0 (no nesting), with their line. */
function topLevelKeys(lines: readonly string[], offset: number): Map<string, { value: string; line: number }> {
  const keys = new Map<string, { value: string; line: number }>();
  lines.forEach((line, i) => {
    const m = /^([A-Za-z_][\w-]*):(.*)$/.exec(line);
    if (m) keys.set(m[1]!, { value: m[2]!.trim().replace(/^(["'])(.*)\1$/, "$2"), line: offset + i + 1 });
  });
  return keys;
}

/** The problems with one Markdown issue template: front matter with a non-empty `name` and `about`, and `labels`. */
export function checkIssueTemplate(file: string, text: string): ContributorDocProblem[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") return [{ file, line: 1, why: "no front matter: the file must start with a --- line" }];
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return [{ file, line: 1, why: "the front matter is never closed with a --- line" }];
  const keys = topLevelKeys(lines.slice(1, end), 1);
  const problems: ContributorDocProblem[] = [];
  for (const key of ["name", "about"]) {
    const entry = keys.get(key);
    if (!entry) problems.push({ file, line: 1, why: `the front matter has no ${key}` });
    else if (entry.value === "") problems.push({ file, line: entry.line, why: `${key} is empty` });
  }
  if (!keys.has("labels")) problems.push({ file, line: 1, why: "the front matter has no labels" });
  return problems;
}

/** The problems with ISSUE_TEMPLATE/config.yml: `blank_issues_enabled: false` and `contact_links` with complete entries. */
export function checkTemplateConfig(file: string, text: string): ContributorDocProblem[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const keys = topLevelKeys(lines, 0);
  const problems: ContributorDocProblem[] = [];
  const blank = keys.get("blank_issues_enabled");
  if (!blank) problems.push({ file, line: 0, why: "no blank_issues_enabled" });
  else if (blank.value !== "false") problems.push({ file, line: blank.line, why: `blank_issues_enabled is ${blank.value || "empty"}, expected false` });
  const links = keys.get("contact_links");
  if (!links) {
    problems.push({ file, line: 0, why: "no contact_links" });
    return problems;
  }
  // The entries: from the line after `contact_links:` to the next top-level key, split at each `- `.
  const entries: Array<{ line: number; fields: Set<string> }> = [];
  for (let i = links.line; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\S/.test(line)) break;
    const item = /^\s*-\s+([A-Za-z_][\w-]*):/.exec(line);
    if (item) entries.push({ line: i + 1, fields: new Set([item[1]!]) });
    else {
      const field = /^\s+([A-Za-z_][\w-]*):/.exec(line);
      if (field && entries.length > 0) entries.at(-1)!.fields.add(field[1]!);
    }
  }
  if (entries.length === 0) problems.push({ file, line: links.line, why: "contact_links lists no link" });
  for (const entry of entries) {
    const missing = ["name", "url", "about"].filter((f) => !entry.fields.has(f));
    if (missing.length > 0) problems.push({ file, line: entry.line, why: `a contact link has no ${missing.join(", ")}` });
  }
  return problems;
}

/** Every problem in the repository at `root`, and how many commands and templates were checked. */
export function checkContributorDocs(root: string): { problems: ContributorDocProblem[]; commands: number; templates: number } {
  const read = (path: string) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined);
  const problems: ContributorDocProblem[] = [];
  const scripts = (JSON.parse(read("package.json") ?? "{}") as { scripts?: Record<string, string> }).scripts ?? {};
  let commands = 0;
  for (const guide of GUIDES) {
    const text = read(guide);
    if (text === undefined) {
      problems.push({ file: guide, line: 0, why: "missing" });
      continue;
    }
    commands += pnpmCommandsOf(text).length;
    problems.push(...checkGuideCommands(guide, text, scripts));
  }
  const dir = ".github/ISSUE_TEMPLATE";
  const templates = existsSync(join(root, dir))
    ? readdirSync(join(root, dir))
        .filter((f) => f.endsWith(".md"))
        .sort()
    : [];
  if (templates.length === 0) problems.push({ file: dir, line: 0, why: "no Markdown issue templates" });
  for (const name of templates) problems.push(...checkIssueTemplate(`${dir}/${name}`, read(`${dir}/${name}`)!));
  const config = read(`${dir}/config.yml`);
  if (config === undefined) problems.push({ file: `${dir}/config.yml`, line: 0, why: "missing" });
  else problems.push(...checkTemplateConfig(`${dir}/config.yml`, config));
  if (read(".github/pull_request_template.md") === undefined) problems.push({ file: ".github/pull_request_template.md", line: 0, why: "missing" });
  return { problems, commands, templates: templates.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--root");
  const root = at > 0 && process.argv[at + 1] ? resolve(process.argv[at + 1]!) : repoRoot;
  const { problems, commands, templates } = checkContributorDocs(root);
  if (problems.length > 0) {
    console.error(`docs:contributors: ${problems.length} problem(s):`);
    for (const p of problems) console.error(`  ${p.file}:${p.line}: ${p.why}`);
    process.exitCode = 1;
  } else
    console.log(
      `docs:contributors: ${commands} pnpm commands in ${GUIDES.length} guides are real scripts; ${templates} issue templates, config.yml and the PR template are well formed.`,
    );
}
