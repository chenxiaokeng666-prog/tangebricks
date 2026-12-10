import { catalog } from "@tangebricks/assembler/catalog";
import kitsLockJson from "../../../packages/deploy/kits.lock.json" with { type: "json" };
import { ComposeRefusal, compose } from "../../../packages/deploy/src/kit/compose.ts";
import type { ComposeResult } from "../../../packages/deploy/src/kit/compose.ts";
import { KitsLockSchema } from "../../../packages/deploy/src/kit/manifest.ts";
import type { KitPin } from "../../../packages/deploy/src/kit/manifest.ts";
import { createAssetsKitSource, loadKitOncePerIsolate, lockedBricks, mismatchedBricks, selectKitPin } from "../../../packages/deploy/src/kit/source.ts";
import type { KitSource } from "../../../packages/deploy/src/kit/source.ts";

// Story 11.2: how Studio builds a real Worker without a bundler. The build's assembled files and the kit for the build's
// lock go through compose (packages/deploy/src/kit/compose.ts), the same function the CLI runs, so a hosted deploy and a
// CLI deploy of one build upload the same bytes. Which kits exist: the released ones pinned in
// packages/deploy/kits.lock.json, plus this Studio's own kit (pinned by PX_KIT_HASH at its deploy). Where they are read
// from: Studio's static assets (KITS), or a source the caller injects (the CLI's kits on disk, tests).

export interface StudioKitConfig {
  source: KitSource;
  /** Every kit Studio may compose with, oldest first. */
  pins: KitPin[];
  /** This Studio's own catalog version: its kit is preferred when it fits a build's lock. */
  current?: string;
}

const releasedPins: KitPin[] = KitsLockSchema.parse(kitsLockJson).kits;
/** The catalog version Studio serves (its own kit's). */
const currentCatalogVersion = catalog.catalogVersion ?? "current";

/** The brick versions of the catalog Studio serves. */
function currentBricks(): Record<string, string> {
  return Object.fromEntries(Object.entries(catalog.bricks).map(([id, b]) => [id, b.manifest.version]));
}

/**
 * The kits a deploy composes with: an injected config (the CLI, tests), else Studio's KITS assets with the released pins
 * and this Studio's own kit. Null when there are none: the deploy then needs an injected bundler.
 */
function studioKitConfig(env: { KITS?: StudioApiKitsBinding; PX_KIT_HASH?: string }, injected?: StudioKitConfig): StudioKitConfig | null {
  if (injected) return injected;
  if (!env.KITS) return null;
  const own = typeof env.PX_KIT_HASH === "string" && /^[0-9a-f]{64}$/.test(env.PX_KIT_HASH.trim()) ? env.PX_KIT_HASH.trim() : null;
  const pins = [...releasedPins];
  if (own && !pins.some((p) => p.kitHash === own))
    pins.push({ catalogVersion: currentCatalogVersion, kitHash: own, release: "this-studio", bricks: currentBricks() });
  return { source: createAssetsKitSource(env.KITS), pins, current: currentCatalogVersion };
}

type StudioApiKitsBinding = { fetch(request: Request): Promise<Response> };

/** A deploy that cannot be composed: the code, the message and the details Studio answers with (nothing is uploaded). */
interface KitDeployRefusal {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/**
 * Composes one build for a deploy. `kitHash` (a rollback or redeploy of a recorded deployment) asks for exactly that kit;
 * otherwise the kit is chosen by the build's lock. Throws a KitDeployRefusal (as { refusal }) when it cannot.
 */
export async function composeBuildForDeploy(params: {
  config: StudioKitConfig;
  buildHash: string;
  files: Record<string, string>;
  envName: string;
  assetsHash?: string;
  kitHash?: string;
}): Promise<ComposeResult> {
  const { config, files } = params;
  const locked = lockedBricks(files);
  let pin: KitPin | null;
  if (params.kitHash) {
    pin = config.pins.find((p) => p.kitHash === params.kitHash) ?? null;
    if (!pin)
      throw kitRefusal({
        code: "KIT_NOT_FOUND",
        message: `The build ${params.buildHash} was deployed with kit ${params.kitHash.slice(0, 12)}, which this Studio does not keep; nothing was uploaded.`,
        details: { kitHash: params.kitHash },
      });
  } else {
    pin = selectKitPin(config.pins, locked, config.current);
    if (!pin) {
      const nearest = config.pins.find((p) => p.catalogVersion === config.current) ?? config.pins[config.pins.length - 1];
      const mismatched = mismatchedBricks(nearest, locked);
      throw kitRefusal({
        code: "BUILD_SOURCE_MISMATCH",
        message: `The build ${params.buildHash} was assembled for ${mismatched.map((b) => `${b.brick}@${b.locked}`).join(", ")}, but no kit this Studio keeps has those brick versions; nothing was uploaded. Deploy a new revision assembled with the current catalog.`,
        details: { mismatched },
      });
    }
  }
  try {
    const kit = await loadKitOncePerIsolate(config.source, pin);
    return await compose({
      files,
      kit,
      environment: params.envName,
      ...(params.assetsHash ? { assetsHash: params.assetsHash } : {}),
    });
  } catch (error) {
    if (error instanceof ComposeRefusal) throw kitRefusal({ code: error.code, message: error.message, details: error.details });
    throw error;
  }
}

class KitDeployRefusalError extends Error {
  readonly refusal: KitDeployRefusal;
  constructor(refusal: KitDeployRefusal) {
    super(refusal.message);
    this.name = "KitDeployRefusalError";
    this.refusal = refusal;
  }
}

function kitRefusal(refusal: KitDeployRefusal): KitDeployRefusalError {
  return new KitDeployRefusalError(refusal);
}

/**
 * Story 11.2: the kits a real deploy composes with, or null when it uses the injected Node bundler: no kits, or
 * "esbuild" asked for (deploy option `builder`, or PX_DEPLOY_BUILDER) while a bundler is there (a dev fallback).
 */
export function kitsForDeploy(
  env: { KITS?: StudioApiKitsBinding; PX_KIT_HASH?: string; PX_DEPLOY_BUILDER?: string },
  deploy: { kits?: StudioKitConfig; builder?: "kit" | "esbuild"; bundle?: unknown } | undefined,
): StudioKitConfig | null {
  const config = studioKitConfig(env, deploy?.kits);
  const builder = (deploy?.builder ?? env.PX_DEPLOY_BUILDER ?? "").trim().toLowerCase();
  return config && !(builder === "esbuild" && deploy?.bundle) ? config : null;
}

/** What a composed Worker adds to Studio's prepared upload, and what its deployment records (an exact rollback replays it). */
export interface ComposedUploadFields {
  modules?: ComposeResult["modules"];
  mainModule?: string;
  kit?: { kitHash: string; catalogVersion: string };
}

/** Composes for a deploy, a refusal thrown as the caller's own refusal error (`refuse`); nothing is uploaded on one. */
export async function composeOrRefuse(
  config: StudioKitConfig,
  params: Omit<Parameters<typeof composeBuildForDeploy>[0], "config">,
  refuse: (code: string, message: string, details?: Record<string, unknown>) => Error,
): Promise<ComposeResult & { bundleCode: string; fields: ComposedUploadFields }> {
  let composed: ComposeResult;
  try {
    composed = await composeBuildForDeploy({ config, ...params });
  } catch (error) {
    if (error instanceof KitDeployRefusalError) throw refuse(error.refusal.code, error.refusal.message, error.refusal.details);
    throw error;
  }
  const main = composed.modules.find((m) => m.name === composed.mainModule)!;
  return {
    ...composed,
    bundleCode: new TextDecoder().decode(main.content),
    fields: { modules: composed.modules, mainModule: composed.mainModule, kit: { kitHash: composed.kitHash, catalogVersion: composed.catalogVersion } },
  };
}

/** The kit fields a deployment's state records for an upload (none for a bundler-built one). */
export function kitRecordOf(upload: ComposedUploadFields | null | undefined): { kitHash?: string; kitCatalogVersion?: string } {
  return upload?.kit ? { kitHash: upload.kit.kitHash, kitCatalogVersion: upload.kit.catalogVersion } : {};
}

/** The composed parts of an upload, for the provisioner's bundle (none for a bundler-built one). */
export function composedBundleParts(upload: ComposedUploadFields | null | undefined): { modules?: ComposeResult["modules"]; mainModule?: string } {
  return upload?.modules && upload.mainModule ? { modules: upload.modules, mainModule: upload.mainModule } : {};
}
