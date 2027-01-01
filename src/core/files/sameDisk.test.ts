import { readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { placeLocalityChallenge } from "../devices/locality";
import { everyUsersFolder } from "../platform";
import { LocalYesRefusal } from "../policy/localYes";
import { FileReach, protectedPlaces } from "./fileReach";
import { readsThisDisk } from "./sameDisk";

/**
 * What each answer about the folder the home leaves says of where a computer
 * runs (docs/files/another-user.md, "How the home knows").
 */
describe("whether a computer reads the home's own disk", () => {
  let shared: string;
  beforeEach(() => {
    shared = scratchDir("infinitary-same-disk-shared-");
  });

  /** A computer that runs work, as its own reader answers; a refusal crosses the connection as its words alone. */
  function computer() {
    const home = scratchDir("infinitary-same-disk-home-");
    const reach = new FileReach({
      home,
      protectedPlaces: protectedPlaces({ userData: join(home, "infinitary"), home }),
      stagingDir: join(scratchDir("infinitary-same-disk-staging-"), "set-aside"),
    });
    return async (folder: string): Promise<unknown> => {
      try {
        const answer = await reach.answer("inf:files:list", [{ path: folder }]);
        return JSON.parse(JSON.stringify(answer));
      } catch (error) {
        throw new Error((error as Error).message);
      }
    };
  }

  it("says yes for one that lists the folder left for it, no for one with nothing there, and leaves nothing behind", async () => {
    const list = computer();
    expect(await readsThisDisk(list, () => placeLocalityChallenge(shared))).toBe(true);
    expect(readdirSync(shared)).toEqual([]);
    const notThere = () => {
      const left = placeLocalityChallenge(shared);
      left.dispose();
      return left;
    };
    expect(await readsThisDisk(list, notThere)).toBe(false);
  });

  // A Windows home's folder on a Mac or Linux computer, which has no such path to look at.
  it.skipIf(process.platform === "win32")(
    "says no for a computer that could not have the folder's path",
    async () => {
      const left = { folder: "C:\\ProgramData\\infinitary-here-Ab12Cd", dispose: () => {} };
      expect(await readsThisDisk(computer(), () => left)).toBe(false);
    },
  );

  // The words every released computer that runs work sends, typed: rewording them strands those.
  it.each([
    "There is nothing at /tmp/infinitary-here-Ab12Cd.",
    "Name /tmp/infinitary-here-Ab12Cd by its full path, or from the home folder as ~/...",
  ])("reads a released computer's no: %s", async (words) => {
    const left = { folder: "/tmp/infinitary-here-Ab12Cd", dispose: () => {} };
    const list = () => Promise.reject(new Error(words));
    expect(await readsThisDisk(list, () => left)).toBe(false);
  });

  const waiting = new LocalYesRefusal({
    kind: "local-yes",
    state: "waiting",
    computer: "Studio",
  });
  it.each<[string, () => Promise<unknown>]>([
    ["is out of reach", () => Promise.reject(new Error("That computer is out of reach."))],
    ["waits for a yes at that computer", () => Promise.reject(waiting)],
    [
      "may not read the folder",
      () =>
        Promise.reject(
          new Error("/tmp/infinitary-here-Ab12Cd could not be read: EIO: i/o error, realpath."),
        ),
    ],
    ["names another path", () => Promise.reject(new Error("There is nothing at /tmp/other."))],
    ["answers with something else", () => Promise.resolve({ ok: true })],
    ["answers with nothing", () => Promise.resolve(undefined)],
  ])("says neither when the computer %s, and takes the folder away", async (_, list) => {
    let gone = 0;
    const left = { folder: "/tmp/infinitary-here-Ab12Cd", dispose: () => (gone += 1) };
    await expect(readsThisDisk(list, () => left)).rejects.toThrow();
    expect(gone).toBe(1);
  });

  // docs/files/another-user.md, "How the home knows": Windows has no /tmp, so a home there leaves it elsewhere.
  it("leaves the folder where every user of that system can read", () => {
    const D = "D:\\ProgramData";
    expect(everyUsersFolder("darwin", { ProgramData: D })).toBe("/tmp");
    expect(everyUsersFolder("linux", {})).toBe("/tmp");
    expect(everyUsersFolder("win32", { ProgramData: D })).toBe(D);
    expect(everyUsersFolder("win32", { ALLUSERSPROFILE: D })).toBe(D);
    expect(everyUsersFolder("win32", {})).toBe("C:\\ProgramData");
  });
});
