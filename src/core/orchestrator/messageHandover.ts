import { TURN_IMAGES_MAX } from "@shared/cards";
import { keptCopy, keptTextsGone } from "../keptFile";
import type { MessageFile } from "../overflow";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { CrewCore } from "./crewCore";
import { handedFilesLines, referencedFilesLines } from "./handedPictures";
import {
  HANDOVER_UPDATE_REFUSED,
  handOverFiles,
  handoverHost,
  type PictureHandoverHost,
} from "./pictureHandover";

/**
 * What a message to a crewmate cannot carry with its words - pictures past those that ride and
 * the files it gives - reaches the task's hand-over folder on the computer it runs on, and a send
 * asks these refusals before it records anything (docs/task-capture.md, "Pictures stay with the
 * task").
 */

/** Where a steer's pictures past those that ride are delivered: the task's hand-over folder. */
export function pictureHost(core: CrewCore, taskId: string): PictureHandoverHost {
  return handoverHost(
    core.facts.machineOf(taskId),
    core.options.machines,
    async (path, name, sha256) =>
      (await core.sessions.deliverHandover(taskId, path, name, sha256)).path,
  );
}

/**
 * The refusal a message of `count` pictures meets when the task's computer cannot take
 * those past the ones that ride, for a send to check before it records anything.
 */
export function pictureSetRefusal(
  core: CrewCore,
  taskId: string,
  count: number,
): string | undefined {
  return count > TURN_IMAGES_MAX && !pictureHost(core, taskId).receives
    ? HANDOVER_UPDATE_REFUSED
    : undefined;
}

/**
 * Why a captain's message with text files cannot reach this task's computer, answered before
 * the message is accepted: a work computer whose Infinitary takes no hand-over files.
 */
export function filesRefusal(core: CrewCore, taskId: string): Error | undefined {
  const machine = core.facts.machineOf(taskId);
  if (machine === LOCAL_MACHINE_ID) return undefined;
  const machines = core.options.machines;
  return machines?.sourceFile && machines.takesHandover?.(machine)
    ? undefined
    : new Error(
        "Update Infinitary on the work computer before it can receive this message’s attachments.",
      );
}

/**
 * The text files a captain's message hands a task's crewmate, as it reads them (`withPastedFiles`
 * wrote each full copy here). A task on another computer gets each copy in its hand-over folder
 * first and reads that path, so its crewmate can open every file whole; a copy that cannot cross
 * throws.
 */
export async function crewmateFiles(
  core: CrewCore,
  taskId: string,
  block: string,
  kept: readonly MessageFile[],
): Promise<string> {
  if (kept.length === 0) return block;
  const textFiles = kept.filter((file) => file.kind === "text");
  const binaryFiles = kept.filter((file) => file.kind === "file");
  const referencedFiles = kept.filter(
    (file): file is Extract<MessageFile, { kind: "reference" }> => file.kind === "reference",
  );
  let there = block;
  if (textFiles.length > 0 && core.facts.machineOf(taskId) !== LOCAL_MACHINE_ID) {
    const refused = filesRefusal(core, taskId);
    if (refused) throw refused;
    for (const file of textFiles) {
      const path = await keptCopy(file);
      if (!path) throw keptTextsGone([file]);
      const copy = await core.sessions.deliverHandover(taskId, path, file.name, file.sha256);
      // The words name the copy by the path it was written at, which a home that moved no longer has.
      there = there.split(file.path).join(copy.path);
    }
  }
  if (binaryFiles.length > 0) {
    const refused = filesRefusal(core, taskId);
    if (refused) throw refused;
    const { handed, missing } = await handOverFiles(pictureHost(core, taskId), binaryFiles);
    const lines = handedFilesLines(handed, missing);
    there = [there, lines].filter(Boolean).join("\n\n");
  }
  if (referencedFiles.length > 0) {
    const lines = referencedFilesLines(referencedFiles, core.facts.machineOf(taskId));
    there = [there, lines].filter(Boolean).join("\n\n");
  }
  return there;
}
