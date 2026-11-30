import { scoped } from "@tangebricks/sdk";
import type { D1Like } from "@tangebricks/sdk";

export async function getT(db: D1Like, workspaceId: string, id: string) {
  return scoped(db, workspaceId).first("t", "id = ?", [id]);
}
