import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { ShareAnswer } from "../../src/core/listings/shareCommand";
import { shareStrip } from "../../src/core/listings/shareStrip";
import { commitWorkspace } from "../../src/core/personal/liveWorkspace";
import type { ShareAskFacts } from "../../src/shared/listingShare";
import { readyPanel } from "./readyPanel";
import { AUTHOR } from "./shareGitHub";
import { type ShareWorld, TASK } from "./shareTask";

/**
 * The clock panel in a person's workspace, shared once on the stand-in GitHub
 * under another name, and the edits each side then makes to it.
 */

export const CLOCK = { kind: "panel" as const, id: "clock" };
export const HOME = `${AUTHOR.login}/tokyo-clock`;

/** One line as it was and as an edit leaves it. */
export type Swap = readonly [from: string, to: string];

/** Breaks the fixture's one-line timer over two, so a change to its pace is a line of its own. */
const TIMER: Swap = [
  "setInterval(() => setNow(Date.now()), 30_000);",
  "setInterval(() => {\n      setNow(Date.now());\n    }, 30_000);",
];
/** Two edits of one line, and one of a line that is no neighbor of it. */
export const FASTER: Swap = ["}, 30_000);", "}, 10_000);"];
export const SLOWER: Swap = ["}, 30_000);", "}, 60_000);"];
export const ZONE_NOTE: Swap = [
  'const ZONE = "Asia/Tokyo";',
  'const ZONE = "Asia/Tokyo"; // no daylight time',
];
/** A line only the person has, which goes above the first. */
export const KEPT = "// My office hours are nine to five.";

export const read = (path: string) => readFileSync(path, "utf8");
export const swap = (text: string, [from, to]: Swap) => {
  // An edit of a line the file does not hold would change nothing, and the test would prove nothing.
  expect(text).toContain(from);
  return text.replace(from, to);
};
export const edit = (path: string, change: Swap) => writeFileSync(path, swap(read(path), change));

/** What a card's block says under one heading, up to the next. */
export const under = (html: string, heading: string) =>
  (html.split(`>${heading}</p>`)[1] ?? "").split(/<p(?: style="[^"]*")?>(?!<span)/)[0] ?? "";

const asked = (answer: ShareAnswer) => String((answer.data as { ask?: string } | undefined)?.ask);

/** Presses the card's button for this draft. */
export const click = (world: ShareWorld, answer: ShareAnswer) =>
  world.gateway.sendAsk(TASK, asked(answer));

/** Every share the task keeps, oldest first. */
export const shares = (world: ShareWorld): { id: string; share: ShareAskFacts }[] =>
  (world.tasks.get(TASK)?.delivery?.writeAsks ?? []).flatMap((one) =>
    "share" in one && one.share ? [{ id: one.id, share: one.share }] : [],
  );

/** What the card draws for this draft. */
export async function strip(world: ShareWorld, answer: ShareAnswer): Promise<string> {
  expect(answer.refused, answer.text).toBeUndefined();
  const share = shares(world).find(({ id }) => id === asked(answer))?.share;
  if (!share) throw new Error("nothing was kept for the click");
  return shareStrip(share);
}

export function numbered(folder: string, version: string, file = "manifest.json"): string {
  const manifest = JSON.parse(read(join(folder, file)));
  writeFileSync(join(folder, file), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
  return folder;
}

/** The clock shared as 1.0.0, from an own panel of another name that reads alike, with `files` beside its own. */
export async function shareTheClock(
  world: ShareWorld,
  files: Record<string, string> = {},
): Promise<void> {
  const copy = readyPanel(join(world.root, "first"), { files });
  edit(join(copy, "panel.tsx"), TIMER);
  cpSync(copy, join(world.workspace, CLOCK.id), { recursive: true });
  await commitWorkspace(world.workspace, "A clock for Tokyo.");
  const drafted = await world.share.draft({
    folder: copy,
    item: CLOCK.id,
    name: "Tokyo clock",
    description: "The time in Tokyo.",
    license: "MIT",
    meantPublic: [],
  });
  expect(drafted.refused, drafted.text).toBeUndefined();
  expect((await click(world, drafted)).ok).toBe(true);
  world.listed = [world.hub.accept(100)];
}
