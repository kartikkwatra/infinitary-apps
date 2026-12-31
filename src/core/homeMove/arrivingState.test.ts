import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ArrivingHeldError } from "./arrivingHeld";
import { arrivingHere, OPENED_FILE, openArriving } from "./arrivingState";
import { HOME_ARRIVING_DIR } from "./record";

/**
 * Outside issue #2774: no first mate starts while a move is placed or taken
 * back on a computer (docs/devices.md, "The app while a move is placed").
 * The review of that fix: with no move under way every first mate starts,
 * whatever earlier moves and other programs left there, and a stuck undo
 * names its file and says what to do.
 */

const MOVE = "7c0f4b52-3f0e-4e0f-9d53-1f8f5a4f2f10";
const mark = { aside: true, homeNumber: 1, clones: [], guarded: true };

/** What a computer keeps in the folder of its moves with none under way, by path there. */
const LEFT: Record<string, Record<string, string>> = {
  "a file of Finder's": { ".DS_Store": "\u0000\u0000\u0000\u0001Bud1" },
  "a move that arrived": {
    "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed/arrived.json": '{"addresses":["mini"],"started":true}\n',
  },
  "one that arrived, its mark not removed yet": {
    "2c5ea4c0-4067-11e9-8bad-9b1deb4d3b7d/arrived.json": '{"addresses":["mini"],"started":true}\n',
    "2c5ea4c0-4067-11e9-8bad-9b1deb4d3b7d/arriving.json": `${JSON.stringify({ ...mark, starting: true })}\n`,
  },
  "a move this computer took back alone": {
    "3d6f0a5e-7a0c-4c56-8a57-0f1e2d3c4b5a/undone.json": "{}\n",
  },
  "a move that never reached the stop": {
    "4e7a1b6f-8b1d-4d67-9b68-1a2f3e4d5c6b/files/crewmates/task-1/notes.txt": "half of the record\n",
  },
  "a mark cut off before it took its place": {
    "5f8b2c70-9c2e-4e78-8c79-2b3a4f5e6d7c/arriving.json.0a1b2c3d4e5f.tmp": "",
  },
};

function put(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

describe("a start on a computer moves came to", () => {
  it("lets a first mate start with none under way, whatever is left there, and still sees one that is", async () => {
    const homeData = scratchDir("infinitary-arriving-state-");
    const arrivals = join(homeData, "work", HOME_ARRIVING_DIR);
    const kinds = Object.keys(LEFT);
    const broken: string[] = [];
    for (let some = 0; some < 2 ** kinds.length; some++) {
      const left = kinds.filter((_, at) => some & (2 ** at));
      const say = (line: string) => broken.push(`${left.join(", ") || "nothing"}: ${line}`);
      rmSync(arrivals, { recursive: true, force: true });
      for (const kind of left) put(arrivals, LEFT[kind] as Record<string, string>);
      const shut = (await arrivingHere(homeData)) ?? (await openArriving(homeData));
      if (shut) say(`kept from starting: ${JSON.stringify(shut)}`);
      put(arrivals, { [`${MOVE}/arriving.json`]: JSON.stringify({ ...mark, undoing: true }) });
      if ((await openArriving(homeData))?.doing !== "undoing") say("started over an undo");
      if (existsSync(join(arrivals, MOVE, OPENED_FILE))) say("noted an open it may not make");
    }
    expect(broken).toEqual([]);
  });

  it.each([
    ["empty", ""],
    ["full of zeros", "\u0000".repeat(180)],
    ["cut short", JSON.stringify({ ...mark, undoing: true }).slice(0, 40)],
  ])("names a mark that is %s, and says the undo cannot go on by itself", async (_how, text) => {
    const homeData = scratchDir("infinitary-arriving-damaged-");
    const file = join(homeData, "work", HOME_ARRIVING_DIR, MOVE, "arriving.json");
    put(dirname(file), { "arriving.json": text });
    const hold = await openArriving(homeData);
    expect(hold && new ArrivingHeldError(hold).refusal).toEqual({
      title: "Infinitary could not put this computer back as it was",
      message: `Your first mate could not finish moving here. Infinitary cannot read ${file}, which says how far the move went, so it cannot take back what the move changed by itself, and starts no first mate here.`,
      next: "Leave that file where it is, and write to help@getinfinitary.com for help.",
    });
  });
});
