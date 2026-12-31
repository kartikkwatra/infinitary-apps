import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ShareAskFacts } from "@shared/listingShare";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pngOf } from "../../../tests/helpers/pngs";
import { readyPanel } from "../../../tests/helpers/readyPanel";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AUTHOR, REGISTRY, ShareGitHubStandIn } from "../../../tests/helpers/shareGitHub";
import { type ShareAnswer, taskShare } from "./shareCommand";
import { ShareGitHub } from "./shareGitHub";
import { publishShare } from "./sharePublish";

/**
 * Rule (the person's words: "we need to make sure picture is always required for all panel
 * submissions"): a panel, or a new version of one, passes the check and is kept for sharing only when
 * both its pictures, dark and light, are at its top and fit to show; a runbook and a take-back need
 * none. Bounded: every mix of what may stand for each picture, checked and drafted as a first share and
 * as a new version, on real git.
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const DARK = "preview-dark.png";
const LIGHT = "preview-light.png";

type Stand = {
  what: string;
  /** The file it puts beside the panel's own, for the picture of this name. */
  file: (name: string) => { path: string; bytes: Buffer } | undefined;
  /** What the answers then say of that picture. */
  says: "nothing" | "missing" | "unfit";
};

/** What may stand where a picture belongs. */
const STANDS: Stand[] = [
  {
    what: "a right one",
    file: (path) => ({ path, bytes: pngOf(640, 460) }),
    says: "nothing",
  },
  { what: "none", file: () => undefined, says: "missing" },
  {
    what: "one of the wrong width",
    file: (path) => ({ path, bytes: pngOf(320, 200) }),
    says: "unfit",
  },
  {
    what: "one named in another case",
    file: (name) => ({ path: name.replace("preview", "Preview"), bytes: pngOf(640, 460) }),
    says: "missing",
  },
  {
    what: "one in a folder",
    file: (name) => ({ path: `pictures/${name}`, bytes: pngOf(640, 460) }),
    says: "missing",
  },
];

/** A GitHub, the share command over it, and every share that command kept for the click. */
function world(root: string) {
  const hub = new ShareGitHubStandIn(join(root, "github"));
  const kept: ShareAskFacts[] = [];
  const share = taskShare(
    {
      registry: REGISTRY,
      builtinRunbooksDir: join(process.cwd(), "resources/runbooks"),
      held: async () => [],
      isTaskKey: () => false,
      now: Date.now,
      github: () => new ShareGitHub(hub),
      login: () => AUTHOR.login,
      items: async () => [],
      root: () => join(root, "share"),
      keepPicture: (_task, file) => file,
      keep: (_task, facts) => `wa${kept.push(facts)}`,
      shareOf: () => undefined,
      finish: async () => undefined,
    },
    "task",
  );
  const draft = (folder: string, more: { note?: string; changed?: string[] } = {}) =>
    share.draft({
      ...more,
      folder,
      name: "Tokyo clock",
      description: "The time in Tokyo.",
      license: "MIT",
      meantPublic: [],
    });
  const check = (folder: string) => share.check({ folder, meantPublic: [] });
  /** Its own GitHub is git's too from here on. */
  const enter = () => vi.stubEnv("GIT_CONFIG_GLOBAL", hub.gitConfig());
  return { hub, kept, share, draft, check, enter };
}
type World = ReturnType<typeof world>;

/** GitHub before the clock was ever listed, and once its version 1.0.0 is. */
let fresh: World;
let listed: World;

beforeAll(async () => {
  const root = scratchDir("infinitary-share-pictures-");
  fresh = world(join(root, "fresh"));
  cpSync(join(root, "fresh"), join(root, "listed"), { recursive: true });
  listed = world(join(root, "listed"));
  listed.enter();
  await listed.draft(readyPanel(join(root, "first")));
  const [first] = listed.kept;
  if (!first) throw new Error("the first version was not kept");
  await publishShare(first, {
    github: new ShareGitHub(listed.hub),
    at: Date.now(),
    sleep: async () => {},
  });
  listed.hub.accept(100);
  listed.hub.asked = 0;
});
afterAll(() => vi.unstubAllEnvs());

/** The clock with these standing for its pictures. */
function clock(version: string, dark: Stand, light: Stand): string {
  const folder = readyPanel(scratchDir("infinitary-share-clock-"), { version });
  for (const { name, stand } of [
    { name: DARK, stand: dark },
    { name: LIGHT, stand: light },
  ]) {
    rmSync(join(folder, name));
    const file = stand.file(name);
    if (!file) continue;
    const at = join(folder, file.path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, file.bytes);
  }
  return folder;
}

const mixes = STANDS.flatMap((dark) => STANDS.map((light) => ({ dark, light })));

describe.each([
  { share: "a first share", version: "1.0.0", at: () => fresh, told: {} },
  {
    share: "a new version",
    version: "1.1.0",
    at: () => listed,
    told: { note: "The clock has a new look.", changed: ["The clock looks different."] },
  },
])("$share of a panel", ({ version, at, told }) => {
  it.each(mixes)(
    "with $dark.what for its dark picture and $light.what for its light one",
    async ({ dark, light }) => {
      const { kept, check, draft, enter, hub } = at();
      enter();
      const before = kept.length;
      const folder = clock(version, dark, light);
      const passes = dark.says === "nothing" && light.says === "nothing";
      const answered = (answer: ShareAnswer) => {
        expect(answer.refused).toBe(passes ? undefined : "refused");
        for (const [name, says] of [
          [DARK, dark.says],
          [LIGHT, light.says],
        ]) {
          expect(answer.text?.includes(`no ${name}`) ?? false).toBe(says === "missing");
          expect(answer.text?.includes(`${name}\` is 320 pixels wide`) ?? false).toBe(
            says === "unfit",
          );
        }
      };
      answered(await check(folder));
      expect(kept).toHaveLength(before);
      answered(await draft(folder, told));
      expect(kept.slice(before).map((share) => share.listing.versions.at(-1)?.version)).toEqual(
        passes ? [version] : [],
      );
      expect(hub.asked).toBe(0);
    },
  );
});

describe("what needs no picture", () => {
  it("a runbook, though it brings a panel", async () => {
    const folder = join(scratchDir("infinitary-share-desk-"), "reading-desk");
    cpSync("tests/fixtures/panel-cards/reading-list", join(folder, "reading"), { recursive: true });
    writeFileSync(
      join(folder, "runbook.json"),
      JSON.stringify({
        id: "reading-desk",
        name: "Reading desk",
        description: "Keeps a reading list beside your work.",
        author: AUTHOR.login,
        version: "1.0.0",
        panels: ["reading"],
      }),
    );
    writeFileSync(join(folder, "guide.md"), "Keep the list short.\n");
    writeFileSync(join(folder, "LICENSE.txt"), "MIT License\n");
    const { kept, check, draft, enter } = fresh;
    enter();
    expect((await check(folder)).refused).toBeUndefined();
    const before = kept.length;
    expect((await draft(folder)).refused).toBeUndefined();
    expect(kept.slice(before).map(({ listing }) => [listing.kind, listing.id])).toEqual([
      ["runbook", "reading-desk"],
    ]);
  });

  it("taking a listed panel back", async () => {
    const { kept, share, enter } = listed;
    enter();
    const before = kept.length;
    expect((await share.withdraw({ id: "tokyo-clock" })).refused).toBeUndefined();
    expect(kept.slice(before).map(({ change, files }) => [change, files])).toEqual([
      ["withdraw", undefined],
    ]);
  });
});
