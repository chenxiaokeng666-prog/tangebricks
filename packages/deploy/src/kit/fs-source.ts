import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../bundle.ts";
import { buildKit, writeKit } from "./build-kit.ts";
import type { BuildKitOptions } from "./build-kit.ts";
import { KitManifestSchema, KitsLockSchema, kitHashOf } from "./manifest.ts";
import type { KitPin, KitsLock } from "./manifest.ts";
import { KIT_MANIFEST_FILE } from "./source.ts";
import type { KitRef, KitSource } from "./source.ts";

// Story 11.2, Node side: kits on disk (<dir>/<catalogVersion>/{manifest.json,kit.pack}), the committed pin file, and the
// kit the CLI composes with, built from the working tree. The CLI and hosted Studio run the same compose; a kit built from
// the same commit has the same hash, so they upload the same bytes.

export const KITS_LOCK_FILE = join(REPO_ROOT, "packages", "deploy", "kits.lock.json");
/** Where the CLI keeps the kits it builds (git-ignored). */
export const LOCAL_KITS_DIR = join(REPO_ROOT, "out", "kits");

/**
 * Kits on disk under one or more folders (<dir>/<catalogVersion>/...). With several folders (the upgrade drill keeps one
 * per release), the kit read is the one whose manifest has the asked-for hash.
 */
export function createFsKitSource(dirs: string | readonly string[]): KitSource {
  const folders = typeof dirs === "string" ? [dirs] : dirs;
  const folderOf = async (kit: KitRef): Promise<string | null> => {
    if (!/^[A-Za-z0-9._-]+$/.test(kit.catalogVersion)) return null;
    let first: string | null = null;
    for (const dir of folders) {
      const folder = join(dir, kit.catalogVersion);
      const manifest = join(folder, KIT_MANIFEST_FILE);
      if (!existsSync(manifest)) continue;
      first ??= folder;
      try {
        if ((await kitHashOf(KitManifestSchema.parse(JSON.parse(readFileSync(manifest, "utf8"))))) === kit.kitHash) return folder;
      } catch {
        // an unreadable manifest is answered as it is: loadKit refuses it
      }
    }
    return first;
  };
  return {
    async read(kit, file) {
      const folder = await folderOf(kit);
      if (!folder) return null;
      const path = join(folder, file);
      return existsSync(path) ? new Uint8Array(readFileSync(path)) : null;
    },
  };
}

/** The committed pins (packages/deploy/kits.lock.json). */
export function readKitsLock(path = KITS_LOCK_FILE): KitsLock {
  return KitsLockSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

/**
 * Builds the kit of this working tree (or of a release tree) into `dir` and returns its pin (release "local"). The CLI
 * composes with it; Studio's build ships it in its assets with the same pin.
 */
export async function buildLocalKit(options: BuildKitOptions & { dir?: string } = {}): Promise<KitPin> {
  const kit = await buildKit(options);
  writeKit(options.dir ?? LOCAL_KITS_DIR, kit);
  return { catalogVersion: kit.manifest.catalogVersion, kitHash: kit.kitHash, release: "local", bricks: kit.manifest.bricks };
}
