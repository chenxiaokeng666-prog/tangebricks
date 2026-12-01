import type { DefectClass } from "./classes.ts";
import type { MeasureOptions } from "./measure.ts";

export interface MeasureContext {
  readonly flag: (c: DefectClass, opId: string, detail?: Record<string, unknown>) => void;
  readonly notes: string[];
  readonly spec0: any;
  readonly rawDocs: any[];
  readonly options: MeasureOptions | undefined;
}

/**
 * Story 6.14: spec operations whose ids sanitize to the same id. `flagKeys` are the ones the class has always flagged
 * (every member after the first); `memberIds` is the id the importer gave each member (undefined when it produced none).
 * The class clears only when every member has a distinct, sanitize-stable id that imports on its own.
 */
export interface CollisionGroup {
  readonly sanitizedId: string;
  readonly flagKeys: readonly string[];
  readonly memberIds: ReadonlyArray<string | undefined>;
}

export interface ExtractedOps {
  /** What the importer-aware checks read (the importer's output, or a test's degraded copy of it). */
  readonly extracted: Map<string, any>;
  /** The importer's real output: extractedOps, importability and the baseUrl check always use it. */
  readonly rawExtracted: Map<string, any>;
  readonly specOps: number;
  readonly collisionGroups: readonly CollisionGroup[];
}
