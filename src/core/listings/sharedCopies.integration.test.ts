import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ShareAskFacts } from "@shared/listingShare";
import type { Listing } from "@shared/listings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AUTHOR, ShareGitHubStandIn } from "../../../tests/helpers/shareGitHub";
import { commitWorkspace } from "../personal/liveWorkspace";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";
import { keptInDraft } from "./keptChanges";
import { SharedCopies } from "./sharedCopies";
import { SharedCopyStore } from "./sharedCopyStore";
import { shareMarker } from "./shareFromApp";
import { ShareGitHub } from "./shareGitHub";
import { blobOf } from "./shareTree";

/**
 * A person's own panel and the copy they shared, through real git, a real
 * record and a stand-in GitHub (the approved plan for linked copies: "one
 * saved link to its shared copy", "Read each shared repository at most once a
 * day and when Mine opens", "never guess when it cannot be read").
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 60_000 });

const CLOCK = { kind: "panel" as const, id: "tokyo-clock" };
const LISTED = "octo-tokyo-clock";
const HOME = `${AUTHOR.login}/tokyo-clock`;
/** Apart from the numbers the stand-in gives its own repositories. */
const REPOSITORY = 4242;
const DAY = 24 * 60 * 60 * 1000;
const REPORT = "The clock shows seconds. They follow the system clock.";
/** A report's headline, which is all its line has room for. */
const HEADLINE = "The clock shows seconds.";

let root: string;
let workspace: string;
let hub: ShareGitHubStandIn;
let tasks: TaskService;
let store: SharedCopyStore;
let listings: Listing[] | null;
let signedIn: boolean;
let now: number;
let copies: SharedCopies;
/** Runs once as the next read of GitHub begins, its link already in hand. */
let asReadBegins: (() => void) | undefined;
/** The shared copy's files at the share, whose ids differ from the person's own. */
let shared: Record<string, string>;
let first: string;

const write = (path: string, text: string) => writeFileSync(join(workspace, path), text);
const panel = (text: string) => write("tokyo-clock/panel.tsx", text);
const stamp = (taskId: string) => {
  const file = join(workspace, "tokyo-clock/manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, `${JSON.stringify({ ...manifest, origin: { taskId } }, null, 2)}\n`);
};
const turn = (message: string) => commitWorkspace(workspace, message);

const listing = (change: Partial<Listing> = {}): Listing => ({
  id: LISTED,
  kind: "panel",
  name: "Tokyo clock",
  description: "The time in Tokyo.",
  author: AUTHOR.login,
  repository: `https://github.com/${HOME}`,
  repositoryId: REPOSITORY,
  license: "MIT",
  versions: [{ version: "1.0.0", commit: first, listedOn: "2026-12-26" }],
  ...change,
});

/** A share as the app kept it: `own` only from this version on. */
const facts = (commit: string, more: Partial<ShareAskFacts> = {}) =>
  ({
    change: "list",
    login: AUTHOR.login,
    listing: {
      id: LISTED,
      kind: "panel",
      name: "Tokyo clock",
      versions: [{ version: "1.0.0", commit }],
    },
    repository: { name: "tokyo-clock", create: true },
    files: Object.entries(shared).map(([path, text]) => ({
      path,
      size: text.length,
      blob: blobOf(Buffer.from(text)),
    })),
    dir: root,
    ...more,
  }) as unknown as ShareAskFacts;

const mine = async (fresh = false) => (await copies.view(fresh)).items[0];
const open = () => mine(true);

beforeEach(async () => {
  root = scratchDir("infinitary-shared-copies-");
  workspace = join(root, "workspace");
  mkdirSync(workspace);
  await git(workspace, ["init", "--quiet", "--initial-branch=main"]);
  cpSync(
    join(process.cwd(), "tests/fixtures/personal-skills/tokyo-clock"),
    join(workspace, "tokyo-clock"),
    { recursive: true },
  );
  await turn("A clock for Tokyo.");
  now = Date.now();
  hub = new ShareGitHubStandIn(join(root, "github"), () => now);
  shared = { "manifest.json": `{"id":"${LISTED}"}\n`, "panel.tsx": "shared\n" };
  hub.make(HOME, AUTHOR, { id: REPOSITORY });
  first = hub.commit(HOME, "main", shared, "Share Tokyo clock 1.0.0");
  listings = [listing()];
  signedIn = true;
  asReadBegins = undefined;
  const db = freshDatabase();
  tasks = new TaskService({ db });
  store = new SharedCopyStore(db);
  copies = new SharedCopies({
    store,
    workspaceDir: workspace,
    scratchDir: join(root, "scratch"),
    items: async () =>
      [{ ...CLOCK, name: "Tokyo", folder: join(workspace, "tokyo-clock") }].filter(({ folder }) =>
        existsSync(folder),
      ),
    login: () => (signedIn ? AUTHOR.login : undefined),
    github: () => {
      const begins = asReadBegins;
      asReadBegins = undefined;
      begins?.();
      return signedIn ? new ShareGitHub(hub) : undefined;
    },
    held: async () => listings,
    facts: async () => ({ adds: null, of: () => ({}) }),
    tasks,
    changeOwn: async () => {
      throw new Error("nothing here is brought in");
    },
    now: () => now,
  });
});
afterEach(() => vi.restoreAllMocks());

/** A share sent before the app kept links, as its task's record holds it. */
function sharedBefore(id = "share", at = now, share = facts(first)): void {
  seedTask(tasks, { id, title: "Share Tokyo", status: "running" });
  tasks.replaceMarkers(id, [shareMarker(CLOCK)], "host");
  tasks.delivery.keepWriteAsk(id, {
    id: `ask-${id}`,
    at,
    sentAt: at,
    service: "github",
    account: String(AUTHOR.id),
    calls: [],
    share,
    outcome: { kind: "answered", status: 201, requestId: null },
  } as never);
  tasks.close(id, { status: "done", reason: "finished", actor: "crewmate" } as never);
}

describe("a panel shared under another name before links were kept", () => {
  it("is linked from its task's record at a start, and says whose copy changed and in what words", async () => {
    sharedBefore();
    await copies.fill();
    expect(await open()).toMatchObject({
      ...CLOCK,
      stands: "shared",
      listing: LISTED,
      version: "1.0.0",
      copy: { stands: "in-step", readAt: now },
    });

    // The app's own stamp on the manifest is no change of the person's.
    stamp("seconds");
    await turn("Stamped.");
    expect((await mine())?.copy?.stands).toBe("in-step");

    seedTask(tasks, { id: "seconds", title: "Show seconds", status: "running" });
    panel("own, with seconds\n");
    await turn(REPORT);
    const { copy } = (await mine()) ?? {};
    expect(copy?.stands).toBe("yours");
    expect(copy?.yours).toMatchObject({
      files: ["panel.tsx"],
      changes: [{ words: HEADLINE, task: { id: "seconds", title: "Show seconds" } }],
    });

    // The shared copy moves too: its commit's first line, its author and its page.
    const head = hub.commit(HOME, "main", { "panel.tsx": "shared\nfixed\n" }, "Fix DST\n\nMore.");
    const both = (await open())?.copy;
    expect(both?.stands).toBe("both");
    expect(both?.theirs).toMatchObject({
      files: ["panel.tsx"],
      changes: [
        { words: "Fix DST", by: "ana-r", url: `https://github.com/${HOME}/commit/${head}` },
      ],
    });

    // The person's own goes back, so only the shared copy is ahead; no answer holds a file's text.
    await git(workspace, ["checkout", "--quiet", "HEAD~2", "--", "tokyo-clock/panel.tsx"]);
    await turn("Back to minutes.");
    const theirs = await mine();
    expect(theirs?.copy?.stands).toBe("theirs");
    expect(JSON.stringify([both, theirs])).not.toContain("own, with seconds");
  });

  it("says plainly that nothing describes a change no turn told of", async () => {
    sharedBefore();
    await copies.fill();
    panel("edited by hand\n");
    expect((await open())?.copy).toMatchObject({
      stands: "yours",
      yours: { files: ["panel.tsx"], changes: [] },
    });
  });
});

describe("what moves the link", () => {
  it("keeps a change private on the state its line showed, moving only the person's side", async () => {
    sharedBefore();
    await copies.fill();
    panel("own, with seconds\n");
    await turn(REPORT);
    const seen = (await open())?.copy?.yours?.seen ?? "";
    panel("own, with seconds and a date\n");
    expect(await copies.change({ act: "keep", item: CLOCK, seen })).toEqual({
      done: false,
      why: "changed",
    });
    panel("own, with seconds\n");
    const before = store.get(LISTED)?.shared;
    expect(await copies.change({ act: "keep", item: CLOCK, seen })).toEqual({ done: true });
    expect((await mine())?.copy?.stands).toBe("in-step");
    const link = store.get(LISTED);
    expect(link?.shared).toEqual(before);
    expect(link?.kept).toMatchObject([{ files: ["panel.tsx"], changes: [{ words: HEADLINE }] }]);

    // A later draft that holds the kept lines is found out, and one without them passes.
    const drafted = async (text: string) => {
      const place = { workspaceDir: workspace, path: "tokyo-clock", kind: "panel" as const };
      const held = await keptInDraft(place, link?.kept ?? [], join(root, "draft"), async () => ({
        shared: Buffer.from("shared\n"),
        draft: Buffer.from(text),
      }));
      return held.map(({ files }) => files.map(({ path }) => path));
    };
    expect(await drafted("shared\nown, with seconds\n")).toEqual([["panel.tsx"]]);
    expect(await drafted("shared\nand a date\n")).toEqual([]);
  });

  // A first share the registry turned down keeps its answered ask, which must not take the item back.
  it("stays on the item's newest listing over a restart, with what was kept", async () => {
    const renamed = (commit: string) => {
      const more = facts(commit);
      return { ...more, listing: { ...more.listing, id: "tokyo-time" } } as ShareAskFacts;
    };
    sharedBefore("turned-down");
    await copies.fill();
    panel("own, with seconds\n");
    await turn(REPORT);
    const seen = (await open())?.copy?.yours?.seen ?? "";
    expect(await copies.change({ act: "keep", item: CLOCK, seen })).toEqual({ done: true });
    sharedBefore("renamed", now + DAY, renamed(first));
    await copies.fill();
    await copies.fill();
    expect(copies.linkedShare(CLOCK)).toMatchObject({
      listing: "tokyo-time",
      kept: [{ files: ["panel.tsx"], changes: [{ words: HEADLINE }] }],
    });
    expect(store.get(LISTED)).toBeUndefined();
  });

  it("levels both copies when a share goes out", async () => {
    sharedBefore();
    await copies.fill();
    panel("own, with seconds\n");
    await turn(REPORT);
    expect((await open())?.copy?.stands).toBe("yours");
    const from = await copies.drafting("another", { kind: "panel", id: LISTED }, undefined);
    expect(from?.item).toEqual(CLOCK);
    if (!from?.state) throw new Error("the person's own files were not read");
    shared = { ...shared, "panel.tsx": "shared, with seconds\n" };
    const next = hub.commit(HOME, "main", shared, "Share Tokyo clock 1.1.0");
    // A change after the draft is not in what went out.
    panel("own, with seconds and a date\n");
    copies.sent(facts(next, { own: { item: from.item, state: from.state } }), now);
    listings = [
      listing({ versions: [{ version: "1.1.0", commit: next, listedOn: "2026-12-28" }] }),
    ];
    expect((await open())?.copy?.stands).toBe("yours");
    panel("own, with seconds\n");
    expect((await open())?.copy?.stands).toBe("in-step");
  });
});

describe("a listing shared without the app", () => {
  it("is linked by its name, reading what both copies held at its commit", async () => {
    listings = [listing({ id: CLOCK.id })];
    expect((await mine())?.copy?.stands).toBe("unread");
    expect((await open())?.copy?.stands).toBe("in-step");
    panel("own, with seconds\n");
    expect((await mine())?.copy?.stands).toBe("yours");
  });

  it("asks which item it belongs to, takes none of them, and takes the choice back", async () => {
    const asked = { listing: LISTED, kind: "panel", name: "Tokyo clock", version: "1.0.0" };
    expect(await copies.view(false)).toMatchObject({
      items: [{ stands: "unshared" }],
      unmatched: [asked],
    });
    const match = (item: string | null) => copies.change({ act: "match", listing: LISTED, item });
    expect(await match("no-such-panel")).toEqual({ done: false, why: "unavailable" });
    expect(await match(null)).toEqual({ done: true });
    expect((await copies.view(false)).unmatched).toEqual([{ ...asked, none: true }]);
    expect(await match(CLOCK.id)).toEqual({ done: true });
    expect(await copies.view(false)).toMatchObject({
      items: [{ listing: LISTED, copy: { stands: "in-step", chosen: true } }],
      unmatched: [],
    });
    expect(await match(null)).toEqual({ done: true });
    expect((await mine())?.stands).toBe("unshared");
    // Another person's listing is never theirs to match.
    listings = [listing({ author: "sam-r" })];
    expect(await match(CLOCK.id)).toEqual({ done: false, why: "unavailable" });
  });
});

describe("reading GitHub", () => {
  it("asks once a day and when Mine opens, and never for a listing nothing is linked to", async () => {
    await copies.refreshDaily();
    expect(hub.reads).toEqual([]);
    sharedBefore();
    await copies.fill();
    await copies.refreshDaily();
    const once = hub.reads.length;
    expect(once).toBeGreaterThan(0);
    now += DAY - 1;
    await copies.refreshDaily();
    await mine();
    expect(hub.reads).toHaveLength(once);
    await open();
    expect(hub.reads).toHaveLength(once * 2);
    now += DAY;
    await copies.refreshDaily();
    expect(hub.reads).toHaveLength(once * 3);
    expect(hub.asked).toBe(0);
  });

  it("keeps what it last read, and says how the newest read failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    sharedBefore();
    await copies.fill();
    hub.commit(HOME, "main", { "panel.tsx": "shared\nfixed\n" }, "Fix DST");
    await open();
    const readAt = now;
    now += 60_000;
    hub.readsLeft = 0;
    expect((await open())?.copy).toMatchObject({ stands: "theirs", readAt, failed: "unreachable" });
    hub.readsLeft = Number.POSITIVE_INFINITY;
    signedIn = false;
    expect((await open())?.copy).toMatchObject({ stands: "theirs", readAt, failed: "signed-out" });
    signedIn = true;
    hub.repos.delete(HOME);
    expect((await open())?.copy).toMatchObject({ stands: "theirs", readAt, failed: "gone" });
  });

  it("calls nothing in step before a first answer", async () => {
    signedIn = false;
    sharedBefore();
    await copies.fill();
    expect((await open())?.copy).toEqual({ stands: "unread", failed: "signed-out" });
  });

  it("drops an answer a share overtook", async () => {
    sharedBefore();
    await copies.fill();
    const from = await copies.drafting("another", CLOCK, undefined);
    if (!from?.state) throw new Error("the person's own files were not read");
    const { state } = from;
    let next = "";
    asReadBegins = () => {
      shared = { ...shared, "panel.tsx": "shared, again\n" };
      next = hub.commit(HOME, "main", shared, "Share Tokyo clock 1.1.0");
      copies.sent(facts(next, { own: { item: CLOCK, state } }), now);
    };
    await copies.refreshDaily();
    expect(store.get(LISTED)?.shared.commit).toBe(next);
    expect(store.get(LISTED)?.reading?.commit).toBe(next);
    expect((await mine())?.copy?.stands).toBe("in-step");
  });

  it("counts only what touches the item's own folder in a repository of several", async () => {
    const inside = (files: Record<string, string>) =>
      Object.fromEntries(Object.entries(files).map(([path, text]) => [`clock/${path}`, text]));
    first = hub.commit(HOME, "main", inside(shared), "Share Tokyo clock 1.0.0");
    listings = [listing({ id: CLOCK.id, folder: "clock" })];
    await open();
    hub.commit(HOME, "main", { "readme.md": "Clocks.\n" }, "Say what is here");
    hub.proposals.push({ repository: HOME, number: 4, files: ["readme.md"] });
    expect((await open())?.copy).not.toHaveProperty("proposed");
    expect((await mine())?.copy?.stands).toBe("in-step");
    hub.commit(HOME, "main", inside({ "panel.tsx": "fixed\n" }), "Fix DST");
    hub.proposals.push({ repository: HOME, number: 5, files: ["clock/panel.tsx"] });
    expect((await open())?.copy).toMatchObject({
      stands: "theirs",
      theirs: { files: ["panel.tsx"], changes: [{ words: "Fix DST" }] },
      proposed: { count: 1, url: `https://github.com/${HOME}/pull/5` },
    });
  });

  it("follows a renamed repository by its number", async () => {
    sharedBefore();
    await copies.fill();
    await open();
    hub.rename(HOME, `${AUTHOR.login}/clocks`);
    expect((await open())?.copy).toEqual({ stands: "in-step", readAt: now });
    expect(store.get(LISTED)?.repository).toBe(`${AUTHOR.login}/clocks`);
  });
});

it("asks nothing of an item whose folder left, and keeps its link for its return", async () => {
  sharedBefore();
  await copies.fill();
  rmSync(join(workspace, "tokyo-clock"), { recursive: true });
  await expect(copies.refreshDaily()).resolves.toBeUndefined();
  expect(store.get(LISTED)?.asked).toBeUndefined();
  expect(store.get(LISTED)?.item).toBe(CLOCK.id);
});
