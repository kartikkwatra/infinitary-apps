import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readyPanel } from "../../../tests/helpers/readyPanel";
import {
  CLOCK,
  click as clickOn,
  edit,
  FASTER,
  HOME,
  KEPT,
  numbered,
  read,
  SLOWER,
  type Swap,
  shares as sharesOf,
  shareTheClock,
  strip as stripOf,
  swap,
  under,
  ZONE_NOTE,
} from "../../../tests/helpers/sharedClock";
import { AUTHOR } from "../../../tests/helpers/shareGitHub";
import { KNOWN_KEY, type ShareWorld, shareWorld, TASK } from "../../../tests/helpers/shareTask";
import { commitWorkspace } from "../personal/liveWorkspace";
import { type ShareAnswer, taskPanelPreview } from "./shareCommand";

/**
 * A new version of a shared panel or runbook, through the real gateway, git and
 * a stand-in GitHub (the approved plan for a new version: it "starts from
 * GitHub's copy as it is now and adds only what changed in the person's own",
 * is refused when it "drops or reverts anything on GitHub" its card does not
 * list, and says what changed in sentences, never as lines). Every mix of the
 * two sides is versionRules.bounded.integration.test.ts's.
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 60_000 });

const NOTE = "The clock now keeps up to the second you look at it.";
const CHANGED = "The clock repaints every ten seconds instead of every thirty.";

const REPORT = "The clock repaints every ten seconds.";

let world: ShareWorld;
beforeEach(() => {
  world = shareWorld();
});
afterEach(() => vi.unstubAllEnvs());

const own = (path: string) => join(world.workspace, CLOCK.id, path);
const turn = (message: string) => commitWorkspace(world.workspace, message);
const click = (answer: ShareAnswer) => clickOn(world, answer);
const published = () => world.hub.files(HOME, "main");
const shares = () => sharesOf(world);
const strip = (answer: ShareAnswer) => stripOf(world, answer);
const sharedClock = () => shareTheClock(world);

/** Someone else's change to the shared copy. */
const onGitHub = (files: Record<string, string | null>, message: string) =>
  world.hub.commit(HOME, "main", files, message);
const theirPanel = (change: Swap) => swap(published()["panel.tsx"] as string, change);

type Started = {
  folder: string;
  was: string;
  next: Record<string, string>;
  changedInTheirs: { files: string[]; changes: { words: string }[] };
  changedOnGitHub?: { files: string[]; changes?: string };
  leftOut?: { what: string; files: string[] }[];
  clashes?: { path: string; sides: string }[];
  samples?: string;
};
async function start(name = "next"): Promise<Started> {
  const said = await world.share.version({ folder: join(world.root, name), item: CLOCK.id });
  expect(said.refused, said.text).toBeUndefined();
  return said.data as Started;
}
const draft = (folder: string, more: Partial<Parameters<ShareWorld["share"]["draft"]>[0]> = {}) =>
  world.share.draft({
    folder,
    item: CLOCK.id,
    meantPublic: [],
    note: NOTE,
    changed: [CHANGED],
    ...more,
  });
describe("a new version of a shared panel", () => {
  it("starts from GitHub's copy with only the person's changes since, and goes out with everyone's", async () => {
    await sharedClock();
    writeFileSync(own("panel.tsx"), `${KEPT}\n${read(own("panel.tsx"))}`);
    await turn("Shows my office hours.");
    const seen = (await world.copies.view(false)).items[0]?.copy?.yours?.seen ?? "";
    expect(await world.copies.change({ act: "keep", item: CLOCK, seen })).toEqual({ done: true });
    edit(own("panel.tsx"), FASTER);
    await turn(REPORT);
    const before = read(own("panel.tsx"));
    onGitHub({ "README.md": "# Tokyo clock\n" }, "Say how to add it");
    onGitHub({ "panel.tsx": theirPanel(ZONE_NOTE) }, "Note the missing daylight time");
    const writes = world.hub.asked;

    const started = await start();
    expect(started).toMatchObject({
      was: "1.0.0",
      next: { fix: "1.0.1", adds: "1.1.0", breaks: "2.0.0" },
      keeps: { name: "Tokyo clock", description: "The time in Tokyo.", license: "MIT" },
      changedInTheirs: { files: ["panel.tsx"], changes: [{ words: REPORT }] },
      changedOnGitHub: { files: ["README.md", "panel.tsx"] },
      leftOut: [{ what: "Shows my office hours.", files: ["panel.tsx"] }],
    });
    expect(started.changedOnGitHub?.changes).toContain("Say how to add it (ana-r)");
    expect(started.clashes).toBeUndefined();
    const panel = read(join(started.folder, "panel.tsx"));
    for (const [, now] of [ZONE_NOTE, FASTER]) expect(panel).toContain(now);
    expect(panel).not.toContain(KEPT);
    expect(existsSync(join(started.folder, "README.md"))).toBe(true);
    expect(read(own("panel.tsx"))).toBe(before);
    expect(world.hub.asked).toBe(writes);

    const answer = await draft(numbered(started.folder, "1.0.1"));
    const html = await strip(answer);
    expect(html).toContain("1.0.1, after 1.0.0");
    expect(html).toContain(NOTE);
    expect(under(html, "Changed")).toContain(CHANGED);
    expect(under(html, "Kept from GitHub")).toContain("Say how to add it, by ana-r");
    const left = under(html, "Left out, because you keep it to yourself");
    expect(left).toContain("Shows my office hours.");
    expect(left).toContain("panel.tsx");
    expect(html).not.toContain(KEPT);
    // Its pictures are the last version's, so they are only counted among the files nobody touched.
    expect(html).toContain("3 files are the same as in 1.0.0");
    expect(html).not.toContain("data-inf-share-pictures");

    expect((await click(answer)).ok).toBe(true);
    const files = published();
    expect(files["CHANGES.md"]).toContain(NOTE);
    expect(files["README.md"]).toBe("# Tokyo clock\n");
    expect(files["panel.tsx"]).toBe(panel);
    expect(world.hub.git(HOME, "log", "-1", "--format=%s", "main")).toBe("Share Tokyo clock 1.0.1");
    expect((await world.copies.view(false)).items[0]).toMatchObject({
      copy: { stands: "in-step" },
    });
  });

  it("is refused for each change it loses from GitHub until its card says so in words", async () => {
    await sharedClock();
    onGitHub(
      { "README.md": "# Tokyo clock\n", "panel.tsx": theirPanel(ZONE_NOTE) },
      "Say more of the clock",
    );
    const { folder } = await start();
    numbered(folder, "1.0.1");
    rmSync(join(folder, "README.md"));
    edit(join(folder, "panel.tsx"), [ZONE_NOTE[1], ZONE_NOTE[0]]);

    const refused = await draft(folder);
    expect(refused.refused).toBe("refused");
    for (const path of ["README.md", "panel.tsx"])
      expect(refused.text).toContain(`GitHub gained a change in ${path} since the last share`);
    const words = "Someone added a page on adding it. This version leaves that page out.";
    const half = await draft(folder, { settles: [{ path: "README.md", words }] });
    expect(half.refused).toBe("refused");
    expect(half.text).not.toContain("a change in README.md");
    expect(half.text).toContain("a change in panel.tsx");
    expect(shares().filter(({ share }) => share.version)).toEqual([]);

    const both = [
      { path: "README.md", words },
      { path: "panel.tsx", words: "Someone noted the zone. This version drops the note." },
    ];
    const undone = under(
      await strip(await draft(folder, { settles: both })),
      "Changed on GitHub and undone here",
    );
    for (const { path, words } of both) {
      expect(undone).toContain(path);
      expect(undone).toContain(words);
    }
  });

  it("gives a place both sides changed to the crewmate, whose words are all the card shows of it", async () => {
    await sharedClock();
    edit(own("panel.tsx"), FASTER);
    await turn(REPORT);
    onGitHub({ "README.md": "# Tokyo clock\n" }, "Say how to add it");
    onGitHub({ "panel.tsx": theirPanel(SLOWER) }, "Save battery");

    const { folder, clashes } = await start();
    expect(clashes?.map(({ path }) => path)).toEqual(["panel.tsx"]);
    const sides = clashes?.[0]?.sides ?? "";
    expect(["before", "github", "own"].map((side) => read(join(sides, side)))).toEqual(
      [FASTER[0], SLOWER[1], FASTER[1]].map((line) => expect.stringContaining(line)),
    );
    edit(join(folder, "panel.tsx"), [SLOWER[1], "}, 20_000);"]);
    numbered(folder, "1.0.1");
    const silent = await draft(folder);
    expect(silent.refused).toBe("refused");
    expect(silent.text).toContain("this version has another in the same place");

    const words =
      "You made it repaint every ten seconds, and someone every sixty. This version does every twenty.";
    const answer = await draft(folder, { settles: [{ path: "panel.tsx", words }] });
    const html = await strip(answer);
    expect(under(html, "Changed on both sides")).toContain(words);
    // What the version drops of theirs is told of there alone.
    expect(under(html, "Kept from GitHub")).toContain("Say how to add it, by ana-r");
    expect(html).not.toContain("Save battery");
    // The file itself opens whole, once, as it will be; no other side of it is on the card.
    expect(html).toContain("}, 20_000);");
    for (const [, line] of [FASTER, SLOWER]) expect(html).not.toContain(line);

    // "Sharing moves both": the proposed line is the change's answer, so nothing asks about it again.
    expect((await click(answer)).ok).toBe(true);
    world.listed = [world.hub.accept(101)];
    expect((await world.copies.view(false)).items[0]?.copy?.stands).toBe("in-step");
    const next = await start("later");
    expect(next.changedInTheirs.files).toEqual([]);
    expect(next.clashes).toBeUndefined();
    expect((await draft(numbered(next.folder, "1.0.2"))).refused).toBeUndefined();
  });

  it("calls a manifest's fact left behind where GitHub's stands, whatever the version's number", async () => {
    await sharedClock();
    const called = (text: string, title: string) =>
      `${JSON.stringify({ ...JSON.parse(text), title }, null, 2)}\n`;
    const manifest = "manifest.json";
    writeFileSync(own(manifest), called(read(own(manifest)), "Tokyo seconds"));
    await turn("Names the clock for its seconds.");
    const theirs = called(published()[manifest] as string, "Tokyo for travelers");
    onGitHub({ [manifest]: theirs }, "Name who it is for");

    const { folder, clashes } = await start();
    expect(clashes?.map(({ path }) => path)).toEqual([manifest]);
    const words =
      "You named it for its seconds, and someone for travelers. This version keeps theirs.";
    const answer = await draft(numbered(folder, "1.0.1"), {
      settles: [{ path: manifest, words }],
    });
    expect(under(await strip(answer), "Changed on both sides")).toContain(words);
    expect((await click(answer)).ok).toBe(true);
    expect((await world.copies.view(false)).items[0]?.copy).toMatchObject({
      stands: "yours",
      yours: { files: [manifest] },
    });
  });

  // "Nothing is picked silently": the approved plan's words on a clash.
  it("tells of a place both sides changed where GitHub's side stands, and still calls the person's change", async () => {
    await sharedClock();
    edit(own("panel.tsx"), FASTER);
    await turn(REPORT);
    writeFileSync(own("notes.md"), "Osaka is next.\n");
    await turn("Adds a page of notes.");
    onGitHub({ "panel.tsx": theirPanel(SLOWER) }, "Save battery");

    const { folder } = await start();
    numbered(folder, "1.0.1");
    const silent = await draft(folder);
    expect(silent.refused).toBe("refused");
    expect(silent.text).toContain(
      "The captain changed panel.tsx in their own since the last share",
    );
    expect(silent.text).not.toContain("notes.md");

    const words =
      "You made it repaint every ten seconds, and someone every sixty. This version keeps sixty.";
    const answer = await draft(folder, { settles: [{ path: "panel.tsx", words }] });
    const html = await strip(answer);
    expect(under(html, "Changed on both sides")).toContain(words);
    expect(under(html, "Kept from GitHub")).toContain("Save battery, by ana-r");

    expect((await click(answer)).ok).toBe(true);
    world.listed = [world.hub.accept(101)];
    expect((await world.copies.view(false)).items[0]?.copy).toMatchObject({
      stands: "yours",
      yours: { files: ["panel.tsx"], changes: [{ words: REPORT }] },
    });
    expect((await start("later")).changedInTheirs).toMatchObject({
      files: ["panel.tsx"],
      changes: [{ words: REPORT }],
    });
  });

  it("tells of a clash with wording only the shared copy has, whichever wording goes out", async () => {
    await sharedClock();
    // Shared at sixty and thirty at home, as when a first share was reworded for everyone.
    const slow = await start();
    edit(join(slow.folder, "panel.tsx"), SLOWER);
    numbered(slow.folder, "1.0.1");
    expect((await click(await draft(slow.folder))).ok).toBe(true);
    world.listed = [world.hub.accept(101)];
    edit(own("panel.tsx"), FASTER);
    await turn(REPORT);

    const { folder, clashes, changedOnGitHub } = await start("later");
    expect(changedOnGitHub).toBeUndefined();
    expect(clashes?.map(({ path }) => path)).toEqual(["panel.tsx"]);
    numbered(folder, "1.0.2");
    expect((await draft(folder)).text).toContain("The captain changed panel.tsx in their own");
    const words = "You made it repaint every ten seconds. This version stays at sixty.";
    const settles = [{ path: "panel.tsx", words }];
    const left = "Changed in yours but not in this version";
    expect(under(await strip(await draft(folder, { settles })), left)).toContain(words);

    edit(join(folder, "panel.tsx"), [SLOWER[1], FASTER[1]]);
    const brought = await strip(await draft(folder, { settles }));
    expect(under(brought, "Changed on both sides")).toContain(words);
  });

  it("leaves a change made after the version was started for a later one, and says so", async () => {
    await sharedClock();
    edit(own("panel.tsx"), FASTER);
    await turn(REPORT);
    const { folder } = await start();
    numbered(folder, "1.0.1");
    writeFileSync(own("notes.md"), "Osaka is next.\n");
    await turn("Adds a page of notes.");
    const silent = await draft(folder);
    expect(silent.refused).toBe("refused");
    expect(silent.text).toContain("The captain changed notes.md in their own since the last share");
    expect(silent.text).not.toContain("changed panel.tsx");

    const words = "You added a page of notes since. This version comes without it.";
    const answer = await draft(folder, { settles: [{ path: "notes.md", words }] });
    const left = under(await strip(answer), "Changed in yours but not in this version");
    expect(left).toContain("notes.md");
    expect(left).toContain(words);
    expect((await click(answer)).ok).toBe(true);
    expect((await world.copies.view(false)).items[0]?.copy).toMatchObject({
      stands: "yours",
      yours: { files: ["notes.md"], changes: [{ words: "Adds a page of notes." }] },
    });
  });

  it("asks for words on every file it holds otherwise once GitHub's branch was rewritten", async () => {
    await sharedClock();
    onGitHub(
      { "README.md": "# Tokyo clock\n", "panel.tsx": theirPanel(ZONE_NOTE) },
      "Say more of the clock",
    );
    const anew = world.hub.git(HOME, "commit-tree", "main^{tree}", "-m", "Start the history over");
    world.hub.git(HOME, "update-ref", "refs/heads/main", anew);

    const { folder, changedOnGitHub } = await start();
    expect(changedOnGitHub?.files).toEqual(["README.md", "panel.tsx"]);
    numbered(folder, "1.0.1");
    edit(join(folder, "panel.tsx"), FASTER);
    const refused = await draft(folder);
    expect(refused.refused).toBe("refused");
    expect(refused.text).toContain("GitHub gained a change in panel.tsx since the last share");
    expect(refused.text).not.toContain("README.md");

    const words = "Someone noted the zone. This version keeps the note and repaints sooner.";
    const html = await strip(await draft(folder, { settles: [{ path: "panel.tsx", words }] }));
    expect(under(html, "Changed on both sides")).toContain(words);
    const kept = under(html, "Kept from GitHub");
    expect(kept).toContain("README.md");
    // No commit is known to have brought only what stays.
    expect(kept).not.toContain("Start the history over");
  });

  it("keeps a task's key, a kept change and a held name out of the public note, and asks for both texts", async () => {
    await sharedClock();
    writeFileSync(own("panel.tsx"), `${KEPT}\n${read(own("panel.tsx"))}`);
    await turn("Shows my office hours.");
    const seen = (await world.copies.view(false)).items[0]?.copy?.yours?.seen ?? "";
    await world.copies.change({ act: "keep", item: CLOCK, seen });
    const { folder } = await start();
    numbered(folder, "1.0.1");
    for (const [note, why] of [
      [`Done in ${KNOWN_KEY}.`, `names the task ${KNOWN_KEY}`],
      ["The clock shows my office hours.", "a change the captain keeps to themself"],
      ["Asked for by monalisa.", '"monalisa", the person\'s account name'],
    ] as const) {
      const said = await draft(folder, { note });
      expect(said.refused, note).toBe("refused");
      expect(said.text).toContain(why);
    }
    const bare = await world.share.draft({ folder, item: CLOCK.id, meantPublic: [] });
    expect(bare.text).toContain("needs a note for the people who added it");
    expect(bare.text).toContain("nothing to say changed");
    const older = await draft(numbered(folder, "0.9.0"));
    expect(older.text).toContain("1.0.0 is already listed, and 0.9.0 does not come after it");
  });

  it("hands the next version the made-up data its pictures were drawn from", async () => {
    const samples = { reads: [], store: { cities: ["Osaka"] }, integrations: [] };
    const file = join(world.root, "samples.json");
    writeFileSync(file, JSON.stringify(samples));
    const white = (theme: string) =>
      new Uint8Array(640 * 120 * 4).fill(theme === "dark" ? 40 : 255);
    world.draws = (theme) => ({
      pixels: { width: 640, height: 120, rgba: white(theme) },
      cut: false,
      unanswered: [],
    });
    const drawIn = async (folder: string, from: string) => {
      const drawn = await taskPanelPreview(world.host, TASK)?.({ folder, samples: from });
      expect(drawn).toMatchObject({ ok: true });
      return drawn;
    };
    const copy = readyPanel(join(world.root, "first"));
    await drawIn(copy, file);
    cpSync(copy, join(world.workspace, CLOCK.id), { recursive: true });
    await turn("A clock for Tokyo.");
    const drafted = await world.share.draft({
      folder: copy,
      item: CLOCK.id,
      name: "Tokyo clock",
      description: "The time in Tokyo.",
      license: "MIT",
      meantPublic: [],
    });
    expect((await click(drafted)).ok, drafted.text).toBe(true);
    world.listed = [world.hub.accept(100)];

    const started = await start();
    expect(JSON.parse(read(started.samples ?? ""))).toEqual(samples);
    // The same look draws the same pictures, which stay as they are.
    expect(await drawIn(started.folder, started.samples ?? "")).toMatchObject({ same: true });
    world.draws = () => ({
      pixels: { width: 640, height: 120, rgba: white("light") },
      cut: false,
      unanswered: [],
    });
    expect(await drawIn(started.folder, started.samples ?? "")).not.toHaveProperty("same");
  });

  it("writes into no folder that is the person's own or holds files, and starts nothing never shared", async () => {
    await sharedClock();
    const version = (folder: string, item = CLOCK.id) => world.share.version({ folder, item });
    expect((await version(own("next"))).text).toContain("inside the captain's own panel");
    expect((await version(join(world.root, "first"))).text).toContain("holds files already");
    cpSync(own("."), join(world.workspace, "second"), { recursive: true });
    expect((await version(join(world.root, "next"), "second")).text).toContain("has not shared");
    expect((await version(join(world.root, "next"), "no-such")).text).toContain(
      'no item "no-such"',
    );
    expect(existsSync(join(world.root, "next"))).toBe(false);
  });
});

describe("a new version of a shared runbook", () => {
  it("keeps GitHub's change and adds the person's, as a panel's does", async () => {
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
    writeFileSync(join(folder, "guide.md"), "Keep the list short.\n\n\n\nAsk before a purchase.\n");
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
    expect((await click(first)).ok, first.text).toBe(true);
    world.listed = [world.hub.accept(100)];

    writeFileSync(
      join(folder, "guide.md"),
      "Keep the list short.\n\n\n\nAsk before a purchase or a loan.\n",
    );
    await turn("The desk asks before a loan too.");
    world.hub.commit(
      home,
      "main",
      { "guide.md": "Keep the list short, five at most.\n\n\n\nAsk before a purchase.\n" },
      "Name a limit",
    );
    const said = await world.share.version({ folder: join(world.root, "next"), item: DESK });
    expect(said.refused, said.text).toBeUndefined();
    const started = said.data as Started;
    const guide = "Keep the list short, five at most.\n\n\n\nAsk before a purchase or a loan.\n";
    expect(read(join(started.folder, "guide.md"))).toBe(guide);
    numbered(started.folder, "1.1.0", "runbook.json");
    const answer = await draft(started.folder, {
      item: DESK,
      note: "The desk asks before you borrow a book.",
      changed: ["It asks before a loan, not only a purchase."],
    });
    const html = await strip(answer);
    expect(under(html, "Kept from GitHub")).toContain("Name a limit, by ana-r");
    expect((await click(answer)).ok).toBe(true);
    expect(world.hub.files(home, "main")["guide.md"]).toBe(guide);
  });
});
