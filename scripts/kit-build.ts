#!/usr/bin/env node
// pnpm kit:build (story 11.2): builds the deploy kit of this working tree, the prebuilt modules compose turns a build into
// a Worker from (packages/deploy/src/kit). The same commit always gives the same kit and the same kit hash.
//
//   pnpm kit:build                         build it into out/kits/<catalogVersion>/ and print its pin
//   pnpm kit:build -- --assets <dir>       also lay out Studio's static assets: <dir>/__kits/<catalogVersion>/{manifest.json,
//                                          kit.pack} for this kit and for every kit pinned in packages/deploy/kits.lock.json
//                                          found in --from <dir> (checked against its pin; a pinned kit that is missing is
//                                          reported, never replaced). Prints PX_KIT_HASH for Studio's deploy.
//   pnpm kit:build -- --release-files <dir>  write kit-<catalogVersion>.manifest.json and kit-<catalogVersion>.pack, the files
//                                          a release attaches (a later Studio build collects them with --from)
//   pnpm kit:build -- --pin <tag>          append this kit to packages/deploy/kits.lock.json as release <tag> (refused when its
//                                          catalog version is already pinned to another hash: entries are append-only)
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { KITS_LOCK_FILE, LOCAL_KITS_DIR, buildLocalKit, createFsKitSource, readKitsLock } from "../packages/deploy/src/kit/fs-source.ts";
import { KIT_MANIFEST_FILE, KIT_PACK_FILE, KITS_ASSET_PREFIX, loadKit } from "../packages/deploy/src/kit/source.ts";
import type { KitPin } from "../packages/deploy/src/kit/manifest.ts";

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

/** Appends a pin to the lock (append-only): the same pin again is a no-op; another hash for a pinned catalog is refused. */
export function appendPin(lock: { kits: KitPin[] }, pin: KitPin): { kits: KitPin[]; added: boolean } {
  const same = lock.kits.find((k) => k.catalogVersion === pin.catalogVersion);
  if (same) {
    if (same.kitHash !== pin.kitHash)
      throw new Error(
        `catalog ${pin.catalogVersion.slice(0, 12)} is already pinned to kit ${same.kitHash.slice(0, 12)} (${same.release}); a pinned kit never changes`,
      );
    return { kits: lock.kits, added: false };
  }
  return { kits: [...lock.kits, pin], added: true };
}

async function main(): Promise<number> {
  const pin = await buildLocalKit();
  const folder = join(LOCAL_KITS_DIR, pin.catalogVersion);
  console.log(JSON.stringify({ catalogVersion: pin.catalogVersion, kitHash: pin.kitHash, folder }, null, 2));

  const releaseFiles = option("--release-files");
  if (releaseFiles) {
    mkdirSync(releaseFiles, { recursive: true });
    copyFileSync(join(folder, KIT_MANIFEST_FILE), join(releaseFiles, `kit-${pin.catalogVersion}.manifest.json`));
    copyFileSync(join(folder, KIT_PACK_FILE), join(releaseFiles, `kit-${pin.catalogVersion}.pack`));
    console.log(`release files written to ${resolve(releaseFiles)}`);
  }

  const tag = option("--pin");
  if (tag) {
    const lock = readKitsLock();
    const next = appendPin(lock, { ...pin, release: tag });
    if (next.added) writeFileSync(KITS_LOCK_FILE, JSON.stringify({ ...lock, kits: next.kits }, null, 2) + "\n");
    console.log(next.added ? `pinned in ${KITS_LOCK_FILE} as ${tag}` : "already pinned");
  }

  const assets = option("--assets");
  if (assets) {
    const root = join(assets, ...KITS_ASSET_PREFIX.split("/").filter(Boolean));
    rmSync(root, { recursive: true, force: true });
    const place = (cv: string, manifest: string, pack: string) => {
      mkdirSync(join(root, cv), { recursive: true });
      copyFileSync(manifest, join(root, cv, KIT_MANIFEST_FILE));
      copyFileSync(pack, join(root, cv, KIT_PACK_FILE));
    };
    place(pin.catalogVersion, join(folder, KIT_MANIFEST_FILE), join(folder, KIT_PACK_FILE));
    const from = option("--from");
    const missing: string[] = [];
    for (const pinned of readKitsLock().kits) {
      if (pinned.catalogVersion === pin.catalogVersion) continue;
      const manifest = from ? join(from, `kit-${pinned.catalogVersion}.manifest.json`) : "";
      const pack = from ? join(from, `kit-${pinned.catalogVersion}.pack`) : "";
      if (!from || !existsSync(manifest) || !existsSync(pack)) {
        missing.push(`${pinned.release} (${pinned.catalogVersion.slice(0, 12)})`);
        continue;
      }
      place(pinned.catalogVersion, manifest, pack);
      // Checked against its pin now, so a wrong file fails the Studio build rather than a deploy.
      await loadKit(createFsKitSource(root), pinned, { verifyModules: true });
    }
    await loadKit(createFsKitSource(root), pin, { verifyModules: true });
    console.log(`Studio assets: ${readdirSync(root).length} kit(s) in ${resolve(root)}`);
    if (missing.length > 0) console.log(`not included (deploys of builds that need them answer KIT_NOT_FOUND): ${missing.join(", ")}`);
    console.log(`PX_KIT_HASH=${pin.kitHash}`);
  }
  return 0;
}

if (import.meta.main) process.exit(await main());
