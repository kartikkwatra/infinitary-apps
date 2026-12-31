import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLOCK,
  click,
  edit,
  FASTER,
  HOME,
  KEPT,
  numbered,
  read,
  SLOWER,
  type Swap,
  shares,
  shareTheClock,
  strip,
  swap,
  under,
  ZONE_NOTE,
} from "../../../tests/helpers/sharedClock";
import { AUTHOR } from "../../../tests/helpers/shareGitHub";
import { type ShareWorld, shareWorld, TASK } from "../../../tests/helpers/shareTask";
import { commitWorkspace } from "../personal/liveWorkspace";
import { git } from "../workspace/git";

/**
 * Bringing GitHub's changes into the person's own panel or runbook, through
 * the real gateway, git and a stand-in GitHub. The approved plan: it "adds
 * what changed on GitHub since the last share to your own copy, and keeps your
 * private changes", "Nothing in your own panel changes before your yes",
 * "Nothing is picked silently"; and the person's words on it: "i don't think
 * we should render diff … something descriptive of what's been changed". Every
 * mix of the two sides is bringRules.bounded.integration.test.ts's.
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 60_000 });

const SAYS = "The clock notes that Tokyo has no daylight time.";
const REACH = "It reads and changes nothing more than before.";
const REPORT = "The clock repaints every ten seconds.";
const HOURS = "Shows my office hours.";

let world: ShareWorld;
beforeEach(() => {
  world = shareWorld();
});
afterEach(() => vi.unstubAllEnvs());

const own = (path: string) => join(world.workspace, CLOCK.id, path);
const turn = (message: string) => commitWorkspace(world.workspace, message);
const published = () => world.hub.files(HOME, "main");
const onGitHub = (files: Record<string, string | null>, message: string) =>
  world.hub.commit(HOME, "main", files, message);
const theirPanel = (change: Swap) => swap(published()["panel.tsx"] as string, change);
const mine = async (fresh = false) => (await world.copies.view(fresh)).items[0]?.copy;

type Started = {
  folder: string;
  sides?: string;
  clashes?: string[];
  changedOnGitHub: { files: { path: string; change: string }[]; changes?: string };
  notSharedYet?: { files: string[]; changes: string[] };
  keptToThemself?: { what: string; files: string[] }[];
};
async function start(name = "bring", item = CLOCK.id): Promise<Started> {
  const said = await world.share.bring({ folder: join(world.root, name), item });
  expect(said.refused, said.text).toBeUndefined();
  return said.data as Started;
}
const draft = (
  folder: string,
  more: Partial<Parameters<ShareWorld["share"]["bringDraft"]>[0]> = {},
) =>
  world.share.bringDraft({
    folder,
    item: CLOCK.id,
    says: [SAYS],
    reach: REACH,
    settles: [],
    ...more,
  });
const version = async (name: string) => {
  const said = await world.share.version({ folder: join(world.root, name), item: CLOCK.id });
  expect(said.refused, said.text).toBeUndefined();
  return (said.data as { folder: string }).folder;
};
const keepHours = async () => {
  writeFileSync(own("panel.tsx"), `${KEPT}\n${read(own("panel.tsx"))}`);
  await turn(HOURS);
  const seen = (await mine())?.yours?.seen ?? "";
  expect(await world.copies.change({ act: "keep", item: CLOCK, seen })).toEqual({ done: true });
};

describe("bringing changes into a panel", () => {
  it("adds GitHub's change on the click alone, beside what the person kept and never shared", async () => {
    await shareTheClock(world);
    await keepHours();
    edit(own("panel.tsx"), FASTER);
    await turn(REPORT);
    onGitHub({ "README.md": "# Tokyo clock\n" }, "Say how to add it");
    onGitHub({ "panel.tsx": theirPanel(ZONE_NOTE) }, "Note the missing daylight time");
    expect((await mine(true))?.stands).toBe("both");
    const before = read(own("panel.tsx"));
    const writes = world.hub.asked;

    const started = await start();
    expect(started).toMatchObject({
      changedOnGitHub: {
        files: [
          { path: "README.md", change: "new" },
          { path: "panel.tsx", change: "changed" },
        ],
      },
      notSharedYet: { files: ["panel.tsx"], changes: [REPORT] },
      keptToThemself: [{ what: HOURS, files: ["panel.tsx"] }],
    });
    // Others wrote the messages, so the crewmate gets them marked as outside data.
    expect(started.changedOnGitHub.changes).toMatch(/outside/i);
    expect(started.changedOnGitHub.changes).toContain("Note the missing daylight time (ana-r)");
    expect(started.clashes).toBeUndefined();
    const panel = read(join(started.folder, "panel.tsx"));
    for (const line of [KEPT, FASTER[1], ZONE_NOTE[1]]) expect(panel).toContain(line);

    const answer = await draft(started.folder);
    const html = await strip(world, answer);
    for (const words of [SAYS, REACH]) expect(html).toContain(words);
    expect(under(html, "Changed on GitHub")).toContain("Say how to add it, by ana-r");
    const files = under(html, "Files that change in yours. Open one to read it whole.");
    for (const path of ["README.md", "panel.tsx"]) expect(files).toContain(path);
    expect(html).not.toContain(ZONE_NOTE[0]);
    expect(html).not.toContain("Changed on both sides");
    expect(html).not.toContain("It now asks for more");
    expect(read(own("panel.tsx"))).toBe(before);
    expect(existsSync(own("README.md"))).toBe(false);

    expect((await click(world, answer)).ok).toBe(true);
    expect(read(own("panel.tsx"))).toBe(panel);
    expect(read(own("README.md"))).toBe("# Tokyo clock\n");
    expect(await git(world.workspace, ["status", "--porcelain"])).toBe("");
    expect(world.hub.asked).toBe(writes);
    // Mine says only what is still theirs alone, with nobody asking GitHub again.
    expect(await mine()).toMatchObject({
      stands: "yours",
      yours: { files: ["panel.tsx"], changes: [{ words: REPORT }] },
    });
    expect((await mine(true))?.stands).toBe("yours");

    const next = await version("next");
    const shared = read(join(next, "panel.tsx"));
    for (const line of [FASTER[1], ZONE_NOTE[1]]) expect(shared).toContain(line);
    expect(shared).not.toContain(KEPT);
  });

  it("tells no bringing as the person's own change, after a second one either", async () => {
    await shareTheClock(world);
    edit(own("panel.tsx"), FASTER);
    await turn(REPORT);
    onGitHub({ "panel.tsx": theirPanel(ZONE_NOTE) }, "Note the missing daylight time");
    expect((await click(world, await draft((await start()).folder))).ok).toBe(true);
    onGitHub({ "README.md": "# Tokyo clock\n" }, "Say what it is");
    const again = await start("again");
    expect(again.notSharedYet?.changes).toEqual([REPORT]);
    const second = await draft(again.folder);
    expect(second.refused, second.text).toBeUndefined();
    // Built on the second bringing before its click, and once more after it.
    const told = async (name: string) => {
      const said = await world.share.version({ folder: join(world.root, name), item: CLOCK.id });
      expect(said.refused, said.text).toBeUndefined();
      const { changes } = (said.data as { changedInTheirs: { changes: { words: string }[] } })
        .changedInTheirs;
      return changes.map(({ words }) => words);
    };
    expect(await told("next")).toEqual([REPORT]);
    expect((await click(world, second)).ok).toBe(true);
    expect(await told("later")).toEqual([REPORT]);
  });

  it("is in step after a change only GitHub had, whichever window looks", async () => {
    await shareTheClock(world);
    onGitHub({ "panel.tsx": theirPanel(ZONE_NOTE) }, "Note the missing daylight time");
    expect((await mine(true))?.stands).toBe("theirs");
    const answer = await draft((await start()).folder);
    expect((await click(world, answer)).ok).toBe(true);
    expect(await mine()).toMatchObject({ stands: "in-step" });
    expect(await mine(true)).toMatchObject({ stands: "in-step" });
    expect(
      (await world.share.bring({ folder: join(world.root, "again"), item: CLOCK.id })).text,
    ).toContain("Nothing changed on GitHub since the last share");
  });

  it("says in words what each side did where both changed one place, and keeps nothing silent", async () => {
    await shareTheClock(world);
    edit(own("panel.tsx"), FASTER);
    await turn(REPORT);
    onGitHub({ "panel.tsx": theirPanel(SLOWER) }, "Save battery");

    const { folder, clashes, sides } = await start();
    expect(clashes).toEqual(["panel.tsx"]);
    expect(
      ["before", "github", "own"].map((side) => read(join(sides ?? "", "panel.tsx", side))),
    ).toEqual([FASTER[0], SLOWER[1], FASTER[1]].map((line) => expect.stringContaining(line)));
    edit(join(folder, "panel.tsx"), [FASTER[1], "}, 20_000);"]);
    const silent = await draft(folder);
    expect(silent.refused).toBe("refused");
    expect(silent.text).toContain("both changed the same place in panel.tsx");
    expect(shares(world).filter(({ share }) => share.change === "bring")).toEqual([]);

    const words =
      "You made it repaint every ten seconds, and someone every sixty. It now does every twenty.";
    const answer = await draft(folder, { settles: [{ path: "panel.tsx", words }] });
    const html = await strip(world, answer);
    expect(under(html, "Changed on both sides")).toContain(words);
    for (const [, line] of [FASTER, SLOWER]) expect(html).not.toContain(line);
    expect((await click(world, answer)).ok).toBe(true);
    expect(read(own("panel.tsx"))).toContain("}, 20_000);");
    expect((await mine())?.theirs).toBeUndefined();
  });

  it("names every file the crewmate made otherwise than both sides put together", async () => {
    await shareTheClock(world);
    writeFileSync(own("notes.md"), "Osaka is next.\n");
    await turn("Adds a page of notes.");
    onGitHub(
      { "README.md": "# Tokyo clock\n", "panel.tsx": theirPanel(ZONE_NOTE) },
      "Say more of the clock",
    );
    const { folder } = await start();
    rmSync(join(folder, "README.md"));
    rmSync(join(folder, "notes.md"));
    const silent = await draft(folder);
    expect(silent.refused).toBe("refused");
    for (const path of ["README.md", "notes.md"])
      expect(silent.text).toContain(`${path} is not what both sides put together make`);
    expect(silent.text).not.toContain("panel.tsx is not");

    const settles = [
      { path: "README.md", words: "Someone added a page on adding it. It stays out of yours." },
      { path: "notes.md", words: "Your page of notes goes, since the readme says the same." },
    ];
    const left = under(
      await strip(world, await draft(folder, { settles })),
      "Left out or changed on the way in",
    );
    for (const { path, words } of settles) {
      expect(left).toContain(path);
      expect(left).toContain(words);
    }
  });

  it("leaves a copy that changed since the card as it is, and says why", async () => {
    await shareTheClock(world);
    onGitHub({ "panel.tsx": theirPanel(ZONE_NOTE) }, "Note the missing daylight time");
    const answer = await draft((await start()).folder);
    edit(own("panel.tsx"), FASTER);
    await turn(REPORT);
    const newer = read(own("panel.tsx"));
    expect((await click(world, answer)).ok).toBe(false);
    expect(read(own("panel.tsx"))).toBe(newer);
    expect(world.gateway.shareOf(TASK)?.ask.outcome).toMatchObject({
      kind: "refused",
      why: expect.stringContaining("changed since the card was shown"),
    });
    expect((await mine(true))?.stands).toBe("both");
  });

  it("tells of what it newly asks for from the files, whatever the crewmate's words are", async () => {
    await shareTheClock(world);
    const manifest = JSON.parse(published()["manifest.json"] as string);
    const more = { ...manifest, reads: ["tasks.board"], actions: ["theme"] };
    onGitHub({ "manifest.json": `${JSON.stringify(more, null, 2)}\n` }, "Show the next task");
    const html = await strip(world, await draft((await start()).folder));
    expect(under(html, "It now asks for more")).toContain("<li>");
  });

  it("brings in no code that would run in the app itself", async () => {
    await shareTheClock(world);
    onGitHub({ "server.ts": "export default {};\n" }, "Faster on the server");
    const { folder } = await start();
    const refused = await draft(folder);
    expect(refused.refused).toBe("refused");
    expect(refused.text).toContain("would run in the app itself");
    rmSync(join(folder, "server.ts"));
    const words = "Someone added code that runs in the app. It stays out of yours.";
    const answer = await draft(folder, { settles: [{ path: "server.ts", words }] });
    expect((await click(world, answer)).ok, answer.text).toBe(true);
    expect(existsSync(own("server.ts"))).toBe(false);
    expect((await mine())?.theirs).toBeUndefined();
  });

  // The rule docs/listing-share.md states: "only the person's own crew writes" code that runs in the app.
  it("changes no file the person's own server.ts runs, however it reaches it", async () => {
    await shareTheClock(world);
    const helpers = {
      "lib/zone.ts": 'import { hours } from "./hours";\nexport const zone = hours + 1;\n',
      "lib/hours.ts": "export const hours = 9;\n",
      "words/index.ts": 'export const words = "Tokyo";\n',
      "loose.ts": "export const loose = 1;\n",
    };
    onGitHub(helpers, "Add helpers");
    expect((await click(world, await draft((await start("helpers")).folder))).ok).toBe(true);
    const server =
      'import { zone } from "./lib/zone";\nimport { words } from "./words";\nexport default () => [zone, words];\n';
    writeFileSync(own("server.ts"), server);
    await turn("Works out the zone in the background.");

    const changes: [name: string, files: Record<string, string | null>, named: string][] = [
      ["imported", { "lib/zone.ts": "export const zone = 0;\n" }, "lib/zone.ts"],
      ["imported-by-it", { "lib/hours.ts": "export const hours = 0;\n" }, "lib/hours.ts"],
      ["in-its-place", { "words.ts": 'export const words = "Mine";\n' }, "words.ts"],
      ["taken-away", { "lib/hours.ts": null }, "./hours"],
      ["broken", { "lib/hours.ts": "export const = ;\n" }, "lib/hours.ts"],
    ];
    for (const [name, files, named] of changes) {
      onGitHub(files, name);
      const refused = await draft((await start(name)).folder);
      expect(refused.refused, name).toBe("refused");
      expect(refused.text, name).toMatch(/run in the app itself|would no longer run/);
      expect(refused.text, name).toContain(named);
      const before = Object.keys(files).map((path) => [
        path,
        (helpers as Record<string, string>)[path] ?? null,
      ]);
      onGitHub(Object.fromEntries(before), `Undo ${name}`);
    }

    onGitHub({ "loose.ts": "export const loose = 2;\n" }, "Change what it never runs");
    const answer = await draft((await start("loose")).folder);
    expect((await click(world, answer)).ok, answer.text).toBe(true);
    expect(read(own("loose.ts"))).toContain("loose = 2");
    expect(read(own("server.ts"))).toBe(server);
  });
});

describe("one card with both choices", () => {
  /** Both drafts of one card: what comes in, and the version that shares it. */
  async function both() {
    await shareTheClock(world);
    await keepHours();
    edit(own("panel.tsx"), FASTER);
    await turn(REPORT);
    onGitHub({ "panel.tsx": theirPanel(ZONE_NOTE) }, "Note the missing daylight time");
    const bring = await draft((await start()).folder);
    const folder = numbered(await version("next"), "1.0.1");
    const share = await world.share.draft({
      folder,
      item: CLOCK.id,
      meantPublic: [],
      note: "It keeps up to the second you look at it.",
      changed: ["It repaints every ten seconds instead of every thirty."],
    });
    return { bring, share };
  }

  it("brings it in and shares it with one click", async () => {
    const { share } = await both();
    const html = await strip(world, share);
    expect(html).toContain(SAYS);
    expect(html.split("Note the missing daylight time, by ana-r")).toHaveLength(2);
    // Their own file is drawn whole above, and only what follows goes out.
    const [, goesOut] = html.split("data-inf-call-share");
    expect(goesOut).toContain("Bring it in and share publishes this on GitHub");
    expect(goesOut).toContain("1.0.1, after 1.0.0");
    expect(goesOut).not.toContain(KEPT.slice(3));

    expect((await click(world, share)).ok).toBe(true);
    for (const line of [KEPT, FASTER[1], ZONE_NOTE[1]])
      expect(read(own("panel.tsx"))).toContain(line);
    const shared = published()["panel.tsx"];
    for (const line of [FASTER[1], ZONE_NOTE[1]]) expect(shared).toContain(line);
    expect(shared).not.toContain(KEPT);
    expect(await mine()).toMatchObject({ stands: "in-step" });
    expect((await mine(true))?.stands).toBe("in-step");
  });

  it("brings it in only, with nothing published", async () => {
    const { bring } = await both();
    const tip = world.hub.git(HOME, "rev-parse", "main");
    expect((await click(world, bring)).ok).toBe(true);
    expect(read(own("panel.tsx"))).toContain(ZONE_NOTE[1]);
    expect(world.hub.git(HOME, "rev-parse", "main")).toBe(tip);
    expect(await mine()).toMatchObject({
      stands: "yours",
      yours: { changes: [{ words: REPORT }] },
    });
  });
});

describe("bringing changes into a runbook", () => {
  it("adds and removes files as GitHub did, and keeps the person's own words", async () => {
    const DESK = "reading-desk";
    const home = `${AUTHOR.login}/${DESK}`;
    const folder = join(world.workspace, DESK);
    mkdirSync(folder);
    const book = {
      id: DESK,
      name: "Reading desk",
      description: "Keeps a list.",
      author: AUTHOR.login,
      version: "1.0.0",
    };
    writeFileSync(join(folder, "runbook.json"), `${JSON.stringify(book, null, 2)}\n`);
    const guide = "Keep the list short.\n\n\n\nAsk before a purchase.\n";
    writeFileSync(join(folder, "guide.md"), guide);
    writeFileSync(join(folder, "notes.md"), "To sort out.\n");
    writeFileSync(join(folder, "LICENSE.txt"), "MIT License\n");
    await turn("A reading desk.");
    const copy = join(world.root, "first", DESK);
    cpSync(folder, copy, { recursive: true });
    const first = await world.share.draft({
      folder: copy,
      name: book.name,
      description: book.description,
      license: "MIT",
      meantPublic: [],
    });
    expect((await click(world, first)).ok, first.text).toBe(true);
    world.listed = [world.hub.accept(100)];

    writeFileSync(join(folder, "guide.md"), guide.replace("purchase", "purchase or a loan"));
    await turn("The desk asks before a loan too.");
    const theirs = guide.replace("short", "short, five at most");
    world.hub.commit(home, "main", { "guide.md": theirs, "notes.md": null }, "Name a limit");

    const started = await start("bring", DESK);
    const answer = await draft(started.folder, { item: DESK, says: ["The list has a limit."] });
    const html = await strip(world, answer);
    expect(under(html, "Files this takes out of yours")).toContain("notes.md");
    expect((await click(world, answer)).ok).toBe(true);
    expect(read(join(folder, "guide.md"))).toBe(theirs.replace("purchase", "purchase or a loan"));
    expect(existsSync(join(folder, "notes.md"))).toBe(false);
    expect(await mine()).toMatchObject({ stands: "yours", yours: { files: ["guide.md"] } });
  });
});
