// Story 4.9: `pnpm docs:contributors` (scripts/check-contributor-docs.ts). Every `pnpm` command in the shell fences of
// CONTRIBUTING.md and docs/brick-authoring.md is a real root script (or a pnpm built-in), and the issue templates, their
// config.yml and the pull request template are well formed.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { checkContributorDocs, checkGuideCommands, checkIssueTemplate, checkTemplateConfig, pnpmCommandsOf } from "../check-contributor-docs.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const GOOD_TEMPLATE = ["---", "name: Bug report", "about: Something is broken", "labels: bug", "---", "", "Body"].join("\n");
const GOOD_CONFIG = [
  "blank_issues_enabled: false",
  "contact_links:",
  "  - name: Questions",
  "    url: https://example.com/discussions",
  "    about: Ask here.",
].join("\n");

/** A throwaway repository with the given files. */
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "px-contributor-docs-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe("story 4.9: the guides' pnpm commands", () => {
  test("reads pnpm commands in sh/bash/shell fences and in inline code spans, with their line, ignoring shell comments", () => {
    const markdown = [
      "Run `pnpm prose` inline.", // 1: an inline code span outside a fence
      "```sh", // 2
      "pnpm install --frozen-lockfile", // 3
      "pnpm format          # rewrites files; pnpm commented-out", // 4
      "CI=1 pnpm check:changed && pnpm --filter @tangebricks/sdk test", // 5
      "```", // 6
      "```powershell", // 7
      "pnpm windows-only", // 8
      "```", // 9
      "~~~bash", // 10
      "pnpm vitest run bricks/audit-trail", // 11
      "~~~", // 12
    ].join("\n");
    expect(pnpmCommandsOf(markdown)).toEqual([
      { line: 1, word: "prose" },
      { line: 3, word: "install" },
      { line: 4, word: "format" },
      { line: 5, word: "check:changed" },
      { line: 5, word: "--filter" },
      { line: 11, word: "vitest" },
    ]);
  });

  test("a real script passes; a missing one fails naming file:line", () => {
    const scripts = { "catalog:conformance": "node scripts/check-manifests.ts" };
    const markdown = ["# Guide", "", "```sh", "pnpm catalog:conformance", "pnpm nope", "pnpm install", "```"].join("\n");
    expect(checkGuideCommands("docs/brick-authoring.md", markdown, scripts)).toEqual([
      { file: "docs/brick-authoring.md", line: 5, why: "pnpm nope: no such script in package.json and not a pnpm built-in" },
    ]);
  });
});

describe("story 4.9: issue templates and config.yml", () => {
  test("a template with name, about and labels passes", () => {
    expect(checkIssueTemplate("t.md", GOOD_TEMPLATE)).toEqual([]);
    expect(checkIssueTemplate("t.md", GOOD_TEMPLATE.replace(/\n/g, "\r\n"))).toEqual([]);
  });

  test("a template without front matter, without name or about, or with an empty one fails naming the file", () => {
    expect(checkIssueTemplate("a.md", "# no front matter")).toEqual([{ file: "a.md", line: 1, why: expect.stringContaining("no front matter") }]);
    expect(checkIssueTemplate("b.md", "---\nname: x\n")).toEqual([{ file: "b.md", line: 1, why: expect.stringContaining("never closed") }]);
    expect(checkIssueTemplate("c.md", "---\nlabels: bug\n---\n").map((p) => p.why)).toEqual(["the front matter has no name", "the front matter has no about"]);
    expect(checkIssueTemplate("d.md", '---\nname: ""\nabout: ok\nlabels: bug\n---\n')).toEqual([{ file: "d.md", line: 2, why: "name is empty" }]);
    expect(checkIssueTemplate("e.md", "---\nname: x\nabout: y\n---\n")).toEqual([{ file: "e.md", line: 1, why: "the front matter has no labels" }]);
  });

  test("config.yml needs blank_issues_enabled: false and complete contact_links", () => {
    expect(checkTemplateConfig("config.yml", GOOD_CONFIG)).toEqual([]);
    expect(checkTemplateConfig("config.yml", "contact_links:\n  - name: a\n    url: b\n    about: c\n").map((p) => p.why)).toEqual(["no blank_issues_enabled"]);
    expect(checkTemplateConfig("config.yml", "blank_issues_enabled: true\n").map((p) => p.why)).toEqual([
      "blank_issues_enabled is true, expected false",
      "no contact_links",
    ]);
    expect(checkTemplateConfig("config.yml", "blank_issues_enabled: false\ncontact_links:\n  - name: a\n    about: c\n")).toEqual([
      { file: "config.yml", line: 3, why: "a contact link has no url" },
    ]);
    expect(checkTemplateConfig("config.yml", "blank_issues_enabled: false\ncontact_links: []\n").map((p) => p.why)).toEqual(["contact_links lists no link"]);
  });
});

describe("story 4.9: a whole repository", () => {
  test("this repository's guides and templates pass", () => {
    const { problems, commands, templates } = checkContributorDocs(repoRoot);
    expect(problems).toEqual([]);
    expect(commands).toBeGreaterThan(5);
    expect(templates).toBeGreaterThanOrEqual(2);
  });

  test("a broken repository reports each problem by file", () => {
    const root = repo({
      "package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
      "CONTRIBUTING.md": "```sh\npnpm test\npnpm nope\n```\n",
      ".github/ISSUE_TEMPLATE/bug.md": "# no front matter\n",
      ".github/ISSUE_TEMPLATE/config.yml": "contact_links:\n",
    });
    expect(checkContributorDocs(root).problems.map((p) => `${p.file}:${p.line}: ${p.why}`)).toEqual([
      "CONTRIBUTING.md:3: pnpm nope: no such script in package.json and not a pnpm built-in",
      "docs/brick-authoring.md:0: missing",
      ".github/ISSUE_TEMPLATE/bug.md:1: no front matter: the file must start with a --- line",
      ".github/ISSUE_TEMPLATE/config.yml:0: no blank_issues_enabled",
      ".github/ISSUE_TEMPLATE/config.yml:1: contact_links lists no link",
      ".github/pull_request_template.md:0: missing",
    ]);
  });
});
