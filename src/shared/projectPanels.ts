import { z } from "zod";
import { PERSONAL_ID_MAX_LENGTH, PERSONAL_ID_PATTERN } from "./personal/storeRequest";
import { PROJECT_PANELS_FOLDER, PROJECT_RUNBOOKS_FOLDER } from "./projectFiles";
import { projectFolderWaitingSchema } from "./runbooks";

/**
 * Panels from a repository's own `.infinitary` folder (docs/project-files.md,
 * "Panels"): a folder under `.infinitary/panels/`, or one a project's
 * runbook lists. Each has three names, none of which another panel holds:
 *
 * - its switch's id, `<folder>@<repository>`, as a project runbook's is;
 * - the id it is shown under on the rails, its folder's name and a short
 *   mark of where its saved data is kept, so two panels of one name, in two
 *   repositories or two places in one, never share it, and a move to another
 *   project keeps it;
 * - where its saved data is kept, its repository and the folder's path,
 *   which no other panel's slice can name (an `@` starts no panel id).
 */

/** The longest folder name whose shown id still fits a panel id. */
export const PROJECT_PANEL_FOLDER_MAX = PERSONAL_ID_MAX_LENGTH - 9;

/** Whether a folder under `.infinitary/panels/` can name a panel. */
export function projectPanelFolderNamed(folder: string): boolean {
  return PERSONAL_ID_PATTERN.test(folder) && folder.length <= PROJECT_PANEL_FOLDER_MAX;
}

/** A standalone project panel's switch id: its folder and its repository's id. */
export function projectPanelItemId(repoId: string, folder: string): string {
  return `${folder}@${repoId}`;
}

/** The repository and folder a project panel's switch id names, or undefined for any other id. */
export function projectPanelItemOf(id: string): { repoId: string; folder: string } | undefined {
  const at = id.indexOf("@");
  if (at <= 0) return undefined;
  const folder = id.slice(0, at);
  const repoId = id.slice(at + 1);
  return projectPanelFolderNamed(folder) && /^[A-Za-z0-9_-]{1,64}$/.test(repoId)
    ? { repoId, folder }
    : undefined;
}

/** The add card a standalone project panel puts up; Settings brings it forward. */
export function projectPanelCardId(id: string): string {
  return `card-plugin-project-panel-${id.replace("@", "-")}`;
}

/**
 * Eight hex digits (FNV-1a) of a panel's slice, which names its repository
 * and its path there: the hyphens that join a shown id's names cannot tell
 * runbook `a`'s panel `b-c` from runbook `a-b`'s panel `c` or a standalone
 * folder `a-b-c`, and their slices differ. The same on every computer.
 */
function placeMark(slice: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < slice.length; at++) {
    hash ^= slice.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** The id a standalone project panel is shown under on the rails. */
export function projectPanelShownId(repoId: string, folder: string): string {
  return `${folder}-${placeMark(projectPanelSlice(repoId, folder))}`;
}

/**
 * The id a panel a project's runbook lists is shown under: its runbook's
 * folder, the panel folder's own name and the mark of its slice. Undefined
 * when that cannot name a panel, which leaves the panel off with the reason.
 */
export function projectRunbookPanelShownId(
  repoId: string,
  runbook: string,
  folder: string,
): string | undefined {
  const name =
    folder
      .replace(/[/\\]+$/, "")
      .split(/[/\\]/)
      .pop() ?? folder;
  const id = `${runbook}-${name}-${placeMark(projectRunbookPanelSlice(repoId, runbook, folder))}`;
  return PERSONAL_ID_PATTERN.test(id) && id.length <= PERSONAL_ID_MAX_LENGTH ? id : undefined;
}

/** Where a standalone project panel keeps its saved data. */
export function projectPanelSlice(repoId: string, folder: string): string {
  return `@${repoId}:${PROJECT_PANELS_FOLDER}/${folder}`;
}

/** Where a panel a project's runbook lists keeps its saved data. */
export function projectRunbookPanelSlice(repoId: string, runbook: string, folder: string): string {
  return `@${repoId}:${PROJECT_RUNBOOKS_FOLDER}/${runbook}/${folder.replace(/^\.\//, "").replace(/\/+$/, "")}`;
}

/** Whether a saved-data slice belongs to a project panel of repository `repoId`. */
export function isProjectPanelSliceOf(slice: string, repoId: string): boolean {
  return slice.startsWith(`@${repoId}:`);
}

/**
 * One standalone project panel as Settings, Panels lists it under From your
 * projects: what a read offered or the captain added, by its project.
 */
export const projectPanelViewSchema = z.strictObject({
  /** Its switch's id (`projectPanelItemId`). */
  id: z.string(),
  /** The id it is shown under on the rails. */
  panel: z.string(),
  title: z.string(),
  enabled: z.boolean(),
  /** Why it cannot be added, such as a tree holding server.ts; no switch shows. */
  error: z.string().optional(),
  project: z.strictObject({ id: z.string(), name: z.string() }),
  repository: z.strictObject({ id: z.string(), name: z.string() }),
  /** Its folder's name under `.infinitary/panels/`. */
  folder: z.string(),
  /** The commit it draws, once added, or the one its folder was last read at. */
  commit: z.string().optional(),
  /** Its add card is up, waiting for the captain's Add it. */
  asking: z.literal(true).optional(),
  waiting: projectFolderWaitingSchema().optional(),
});
export type ProjectPanelView = z.infer<typeof projectPanelViewSchema>;
