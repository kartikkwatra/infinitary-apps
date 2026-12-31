import type { AttachmentRef } from "@shared/attachments";
import { attachmentPath } from "../attachments";
import { keptCopy } from "../keptFile";
import type { MessageFile } from "../overflow";
import type { CrewMachines } from "../placed/crewMachines";
import { LOCAL_MACHINE_ID } from "../session/session";
import { sha256OfFile } from "../tasks/handoverFiles";
import type { HandedFile, HandedPicture, MissingFile } from "./handedPictures";

/**
 * The one split of a message's pictures for a crewmate (`docs/task-capture.md`,
 * "Pictures stay with the task"): `ridingAndMore` gives the first `TURN_IMAGES_MAX`
 * to ride with the words, and each one past them is delivered into the task's
 * hand-over folder on the computer it runs on and named there by its path. A steer
 * delivers its extras through `handOverMore` after it is recorded (`CrewSteer.steerInternal`);
 * a crewmate's brief splits the same way and also delivers a copy of each riding
 * picture it read (`CrewBrief.briefPictures`).
 */

/** What the split reads of the task's computer. */
export type PictureHandoverHost = {
  /** False when the task runs on a computer that cannot take files into its hand-over folder. */
  receives: boolean;
  /** Delivers the file at `path`, verified against `sha256`, and answers its path there. */
  deliver(path: string, name: string, sha256: string): Promise<string>;
};

/**
 * The hand-over folder of a task on `machine`: this computer's always takes files; another
 * takes them only when its build receives files sent from here.
 */
export function handoverHost(
  machine: string,
  machines: CrewMachines | undefined,
  deliver: PictureHandoverHost["deliver"],
): PictureHandoverHost {
  return {
    receives:
      machine === LOCAL_MACHINE_ID ||
      Boolean(machines?.sourceFile && machines.takesHandover?.(machine)),
    deliver,
  };
}

/** The words a task whose computer cannot take its pictures refuses them with, before anything is sent. */
// i18n-exempt: thrown as an Error, as the brief's refusal always was
export const HANDOVER_UPDATE_REFUSAL =
  "Update Infinitary on the work computer before it can receive this message’s attachments.";

/** The same refusal for a message refused whole, before any of it is recorded or sent. */
// i18n-exempt: thrown as an Error, as the brief's refusal always was
export const HANDOVER_UPDATE_REFUSED = `${HANDOVER_UPDATE_REFUSAL} Nothing was sent.`;

/**
 * Delivers one kept picture into the task's folder, answering its path there, or
 * undefined when its copy is gone or changed since its message kept it. The delivered
 * copy is verified against that same digest, so a name never stands for other bytes.
 */
export async function handOverPicture(
  host: PictureHandoverHost,
  ref: AttachmentRef,
): Promise<HandedPicture | undefined> {
  const intact = (await sha256OfFile(attachmentPath(ref)).catch(() => undefined)) === ref.sha256;
  return intact ? handOverRead(host, ref) : undefined;
}

/**
 * Delivers a picture whose copy its caller has just read and checked, as `loadImages` does; the
 * delivery itself verifies the copy against the digest its message recorded (`deliver`).
 */
export async function handOverRead(
  host: PictureHandoverHost,
  ref: AttachmentRef,
): Promise<HandedPicture> {
  return { name: ref.name, path: await host.deliver(attachmentPath(ref), ref.name, ref.sha256) };
}

/** A message's pictures past those that ride, once crossed: each delivered copy by its path, and how many did not arrive. */
export type HandedOver = { handed: HandedPicture[]; missing: number };

/**
 * Delivers a message's pictures past those that ride (`ridingAndMore`'s `more`) into the task's
 * folder, each on its own: one that is gone, changed or refused on the way counts as missing, and
 * the rest still arrive and are named.
 */
export async function handOverMore(
  host: PictureHandoverHost,
  more: readonly AttachmentRef[],
): Promise<HandedOver> {
  const handed: HandedPicture[] = [];
  if (!host.receives) return { handed, missing: more.length };
  for (const ref of more) {
    const named = await handOverPicture(host, ref).catch(() => undefined);
    if (named) handed.push(named);
  }
  return { handed, missing: more.length - handed.length };
}

/**
 * Delivers one kept non-text or >5 MB file into the task's hand-over folder on whichever
 * computer runs the task, verifying its copy against its recorded digest first.
 */
export async function handOverFile(
  host: PictureHandoverHost,
  file: MessageFile,
): Promise<HandedFile | undefined> {
  const copy = await keptCopy(file);
  if (!copy) return undefined;
  const path = await host.deliver(copy, file.name, file.sha256);
  return { name: file.name, bytes: file.bytes, path };
}

/**
 * Delivers a message's kept non-text or >5 MB files into the task's hand-over folder through
 * one path for home and work computers alike; any missing, changed or undeliverable copy is
 * reported in `missing` while the rest still arrive.
 */
export async function handOverFiles(
  host: PictureHandoverHost,
  files: readonly MessageFile[],
): Promise<{ handed: HandedFile[]; missing: MissingFile[] }> {
  const handed: HandedFile[] = [];
  const missing: MissingFile[] = [];
  if (!host.receives) {
    return {
      handed,
      missing: files.map((file) => ({ name: file.name, bytes: file.bytes })),
    };
  }
  for (const file of files) {
    const delivered = await handOverFile(host, file).catch(() => undefined);
    if (delivered) handed.push(delivered);
    else missing.push({ name: file.name, bytes: file.bytes });
  }
  return { handed, missing };
}
