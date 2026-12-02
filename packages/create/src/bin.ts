#!/usr/bin/env node
// `npm create @tangebricks@latest <dir>` runs this (npm exec @tangebricks/create). With a terminal it asks for what is
// missing (the folder, the preset); with no terminal, or with --yes, it uses the defaults.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { DEFAULT_PRESET, USAGE, createApp, parseArgs, readTemplates } from "./index.ts";
import type { CreateOptions, PresetInfo } from "./index.ts";

export interface Io {
  /** Whether a person can answer questions (stdin and stdout are a terminal). */
  interactive: boolean;
  ask: (question: string) => Promise<string>;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Asks which preset, listing them; an empty answer is the default. */
async function choosePreset(presets: PresetInfo[], io: Io): Promise<string> {
  io.out("Which app?");
  presets.forEach((p, i) => io.out(`  ${i + 1}. ${p.name}${p.name === DEFAULT_PRESET ? " (default)" : ""}: ${p.description}`));
  for (;;) {
    const answer = (await io.ask(`Choose 1-${presets.length} [${DEFAULT_PRESET}]: `)).trim();
    if (answer === "") return DEFAULT_PRESET;
    const byNumber = presets[Number(answer) - 1];
    if (/^\d+$/.test(answer) && byNumber) return byNumber.name;
    if (presets.some((p) => p.name === answer)) return answer;
    io.out(`"${answer}" is not one of them.`);
  }
}

/** The command; returns the exit code. `options` reaches createApp (tests pass stand-ins). */
export async function main(argv: string[], io: Io, options: Partial<CreateOptions> = {}): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    io.err(`create-tangebricks: ${args}\n${USAGE}`);
    return 1;
  }
  if (args.help) {
    io.out(USAGE);
    return 0;
  }
  const ask = io.interactive && !args.yes;
  let dir = args.dir;
  if (!dir) {
    if (!ask) {
      io.err(`create-tangebricks: name the folder to create\n${USAGE}`);
      return 1;
    }
    dir = (await io.ask("Folder for the new app: ")).trim();
    if (!dir) {
      io.err("create-tangebricks: no folder given");
      return 1;
    }
  }
  let preset = args.preset;
  if (!preset && ask) {
    try {
      preset = await choosePreset(readTemplates(options.templatesDir).presets, io);
    } catch (error) {
      io.err(`create-tangebricks: ${(error as Error).message}`);
      return 1;
    }
  }
  const result = createApp({ ...options, dir, ...(preset ? { preset } : {}), install: args.install, log: io.out });
  if (!result.ok) {
    io.err(`create-tangebricks: ${result.error}`);
    return 1;
  }
  io.out("");
  io.out(result.steps);
  return 0;
}

/** Whether this module is the command: process.argv[1] names it, directly or through a node_modules/.bin link. */
function isCommand(argv1: string | undefined): boolean {
  if (!argv1) return false;
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  return real(resolve(argv1)) === real(fileURLToPath(import.meta.url));
}

if (isCommand(process.argv[1])) {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const io: Io = {
    interactive,
    // A terminal reader only while a question is open: it is closed again before createApp runs npm install, so the
    // terminal is out of raw mode and Ctrl+C stops the install.
    ask: async (question) => {
      if (!interactive) return "";
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    },
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  };
  main(process.argv.slice(2), io).then((code) => {
    process.exitCode = code;
  });
}
