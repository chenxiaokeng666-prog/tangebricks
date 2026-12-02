#!/usr/bin/env node
// `npm run deploy`: deploys this app to the Cloudflare account wrangler is logged in to (`npx wrangler login` once, or
// CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment). Plain Node, no dependencies beyond this app's own
// wrangler. Safe to run again:
//
//   1. The D1 database: when wrangler.jsonc still has the placeholder id, the database named there is reused if the
//      account has one by that name, or created; its id is written into wrangler.jsonc. Later runs use that id.
//   2. The migrations are applied with `wrangler d1 migrations apply <binding> --remote` (wrangler skips applied ones).
//   3. Each secret the app generates for itself (`required; generate one` in .dev.vars.example) that the Worker does not
//      have yet gets a new random value (never the one in .dev.vars). Secrets already set are kept as they are.
//   4. `wrangler deploy`.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The database id a new app's wrangler.jsonc carries until its first deploy. */
export const DATABASE_ID_PLACEHOLDER = "REPLACE_AT_DEPLOY";

/** wrangler.jsonc as JSON (its comments are whole lines). */
function readConfig(text) {
  return JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
}

/** The secrets .dev.vars.example marks as generated (`# <brick>: required; generate one ...`) and as required. */
export function secretsOf(example) {
  const generated = [];
  const required = [];
  const lines = example.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const m = /^([A-Z][A-Z0-9_]*)=$/.exec(lines[i]);
    if (!m) continue;
    const note = lines[i - 1] ?? "";
    if (/:\s*required; generate one/.test(note)) generated.push(m[1]);
    else if (/:\s*required\s*$/.test(note)) required.push(m[1]);
  }
  return { generated, required };
}

/** The JSON array in wrangler's stdout (it may print a banner first), or undefined. Never stderr: its warnings use brackets. */
function jsonArray(out) {
  const start = out.indexOf("[");
  const end = out.lastIndexOf("]");
  if (start === -1 || end < start) return undefined;
  try {
    const parsed = JSON.parse(out.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The id of the database named `name` in `wrangler d1 list --json` output, if the account has one. */
export function databaseIdFrom(out, name) {
  const found = (jsonArray(out) ?? []).find((d) => d && d.name === name);
  return typeof found?.uuid === "string" ? found.uuid : undefined;
}

/** The secret names in `wrangler secret list --format json` output, or undefined when it holds no JSON list. */
export function secretNamesFrom(out) {
  return jsonArray(out)?.flatMap((s) => (s && typeof s.name === "string" ? [s.name] : []));
}

const tail = (out) => out.trim().split(/\r?\n/).slice(-15).join("\n");
/** A run's stdout, where its JSON is (`out` holds stdout and stderr together, for messages). */
const stdoutOf = (run) => run.stdout ?? run.out;
/** Why wrangler could not reach the account, in its own words. */
const notReached = (what, run) =>
  `${what} failed. wrangler said:\n${tail(run.out)}\n` +
  "Is wrangler logged in (`npx wrangler login`, or CLOUDFLARE_API_TOKEN)? If your login reaches several Cloudflare accounts, " +
  "set CLOUDFLARE_ACCOUNT_ID to the one to deploy to.";

/**
 * The deploy. `wrangler(args, { echo })` runs this app's wrangler and resolves to { status, out, stdout } (`out` is
 * stdout and stderr together, for messages; JSON is read from `stdout` only); `randomHex(bytes)`
 * makes a secret value. Throws on the first step that fails; returns what it did.
 */
export async function deploy({ cwd, wrangler, randomHex, log }) {
  const configPath = join(cwd, "wrangler.jsonc");
  const original = readFileSync(configPath, "utf8");
  const config = readConfig(original);
  const db = config.d1_databases?.[0];
  if (!db?.binding || !db.database_name) throw new Error("wrangler.jsonc declares no D1 database (d1_databases[0] with binding and database_name)");

  // 1. The database.
  let databaseId = db.database_id;
  let createdDatabase = false;
  // The first deploy: wrangler.jsonc has no database id yet, so this script has never deployed the Worker.
  const firstDeploy = !databaseId || databaseId === DATABASE_ID_PLACEHOLDER;
  if (firstDeploy) {
    const listed = await wrangler(["d1", "list", "--json"], { echo: false });
    if (listed.status !== 0) throw new Error(notReached("wrangler d1 list", listed));
    databaseId = databaseIdFrom(stdoutOf(listed), db.database_name);
    if (databaseId) log(`using the existing D1 database ${db.database_name} (${databaseId})`);
    else {
      log(`creating the D1 database ${db.database_name}`);
      const created = await wrangler(["d1", "create", db.database_name], { echo: true });
      if (created.status !== 0) throw new Error(`wrangler d1 create ${db.database_name} failed:\n${tail(created.out)}`);
      // This script writes the id itself: whatever wrangler may have added to wrangler.jsonc is put back first.
      if (readFileSync(configPath, "utf8") !== original) writeFileSync(configPath, original);
      const again = await wrangler(["d1", "list", "--json"], { echo: false });
      databaseId = databaseIdFrom(stdoutOf(again), db.database_name) ?? /"database_id"\s*:\s*"([0-9a-f-]{36})"/.exec(created.out)?.[1];
      if (!databaseId) throw new Error(`created ${db.database_name}, but could not read its id; put it in wrangler.jsonc (database_id) and run again`);
      createdDatabase = true;
    }
    const placeholder = `"database_id": "${DATABASE_ID_PLACEHOLDER}"`;
    if (!original.includes(placeholder)) throw new Error(`wrangler.jsonc: cannot find ${placeholder} to replace; set database_id to ${databaseId} yourself`);
    writeFileSync(configPath, original.replace(placeholder, `"database_id": "${databaseId}"`));
    log(`wrangler.jsonc: database_id = ${databaseId}`);
  } else log(`using the D1 database in wrangler.jsonc (${databaseId})`);

  // 2. The migrations, on the remote database.
  const migrated = await wrangler(["d1", "migrations", "apply", db.binding, "--remote"], { echo: true });
  if (migrated.status !== 0) throw new Error(`wrangler d1 migrations apply ${db.binding} --remote failed:\n${tail(migrated.out)}`);

  // 3. The generated secrets the Worker does not have yet. On the first deploy the Worker has none, so a failed list
  //    means none. On a later deploy it is never guessed (a new session secret would sign everyone out): stop, put nothing.
  const examplePath = join(cwd, ".dev.vars.example");
  const { generated, required } = secretsOf(existsSync(examplePath) ? readFileSync(examplePath, "utf8") : "");
  let existing = [];
  if (generated.length > 0 || required.length > 0) {
    const listed = await wrangler(["secret", "list", "--format", "json"], { echo: false });
    const names = listed.status === 0 ? secretNamesFrom(stdoutOf(listed)) : undefined;
    if (names) existing = names;
    else if (!firstDeploy)
      throw new Error(
        `could not read the Worker's secrets (wrangler secret list ${listed.status === 0 ? "printed no JSON list" : `exited ${listed.status}`}); ` +
          `nothing was put or deployed, so the secrets already set are untouched. Run npm run deploy again.\n${tail(listed.out)}`,
      );
  }
  const missing = generated.filter((name) => !existing.includes(name));
  const skipped = generated.filter((name) => existing.includes(name));
  if (skipped.length > 0) log(`secrets already set, kept: ${skipped.join(", ")}`);
  const unset = required.filter((name) => !existing.includes(name));

  // 4. The deploy, with the new secrets in a temporary file removed straight after.
  let deployed;
  if (missing.length > 0) {
    log(`setting new random values for: ${missing.join(", ")}`);
    const dir = mkdtempSync(join(tmpdir(), "tangebricks-deploy-"));
    try {
      const file = join(dir, "secrets.json");
      writeFileSync(file, JSON.stringify(Object.fromEntries(missing.map((name) => [name, randomHex(32)]))), { mode: 0o600 });
      deployed = await wrangler(["deploy", "--secrets-file", file], { echo: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } else deployed = await wrangler(["deploy"], { echo: true });
  if (deployed.status !== 0) throw new Error(`wrangler deploy failed:\n${tail(deployed.out)}`);
  if (unset.length > 0) log(`still to set (the app needs them): ${unset.map((n) => `npx wrangler secret put ${n}`).join("; ")}`);
  const url = /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(deployed.out)?.[0];
  return { databaseId, createdDatabase, secretsPut: missing, secretsKept: skipped, unset, url };
}

/** Runs this app's own wrangler (no shell), echoing its output unless told not to, and collects it. */
function appWrangler(root) {
  return (args, { echo }) =>
    new Promise((done) => {
      const child = spawn(process.execPath, [join(root, "node_modules", "wrangler", "bin", "wrangler.js"), ...args], {
        cwd: root,
        env: process.env,
        // No input: wrangler then never stops to ask (and never edits wrangler.jsonc on its own).
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let stdout = "";
      const take = (stream, isStdout) => (chunk) => {
        const text = chunk.toString("utf8");
        out += text;
        if (isStdout) stdout += text;
        if (echo) stream.write(chunk);
      };
      child.stdout.on("data", take(process.stdout, true));
      child.stderr.on("data", take(process.stderr, false));
      child.on("error", (error) => done({ status: null, out: `${out}\n${error.message}`, stdout }));
      child.on("close", (status) => done({ status, out, stdout }));
    });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  if (!existsSync(join(root, "node_modules", "wrangler"))) {
    console.error("deploy: wrangler is not installed here; run `npm install` first");
    process.exitCode = 1;
  } else {
    deploy({ cwd: root, wrangler: appWrangler(root), randomHex: (bytes) => randomBytes(bytes).toString("hex"), log: (line) => console.log(`deploy: ${line}`) })
      .then((done) => console.log(`deploy: done${done.url ? `: ${done.url}` : ""}`))
      .catch((error) => {
        console.error(`deploy: ${error.message}`);
        process.exitCode = 1;
      });
  }
}
