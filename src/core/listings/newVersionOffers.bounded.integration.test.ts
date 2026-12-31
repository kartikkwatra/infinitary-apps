import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import type { ShareAskFacts } from "@shared/listingShare";
import type { Listing } from "@shared/listings";
import { expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AUTHOR, ShareGitHubStandIn } from "../../../tests/helpers/shareGitHub";
import { commitLiveTurn } from "../orchestrator/personalCommit";
import { commitWorkspace } from "../personal/liveWorkspace";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";
import { NewVersionOffers } from "./newVersionOffers";
import { SharedCopies } from "./sharedCopies";
import { SharedCopyStore } from "./sharedCopyStore";
import { shareMarker, TAKE_BACK_MARKER } from "./shareFromApp";
import { ShareGitHub } from "./shareGitHub";
import { blobOf } from "./shareTree";

/**
 * When a card offers a new version (docs/listing-share.md, "Offered when a
 * change is finished"; the ask: "When a crewmate finishes a change to a panel
 * or runbook the person has shared, offer a new version", "an item that is not
 * shared shows no offer", "never start a second one while one is open").
 *
 * The rule: a card offers a new version of an item exactly when the item is
 * shared, its own copy holds a change neither shared nor kept private since,
 * the card is a note a crewmate still has up, that crewmate's task changed the
 * item since then and works on nothing now, and the item is not being taken
 * back. While a share of the item is open, the card says so in place of a button.
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 180_000 });

const CLOCK = { kind: "panel" as const, id: "tokyo-clock" };
const LISTED = "octo-tokyo-clock";
const HOME = `${AUTHOR.login}/tokyo-clock`;
const REPOSITORY = 4242;
const MAKERS = ["first-change", "second-change"] as const;
type Maker = (typeof MAKERS)[number];

/** `undo` puts the shared files back, in a third task's turn. */
type Step = Maker | "keep" | "share" | "undo";
const SETTLES: readonly Step[] = ["keep", "share", "undo"];

/** Every order of up to `most` steps, less those that settle nothing or repeat the step before. */
function histories(most: number): Step[][] {
  const found: Step[][] = [[]];
  for (let from = 0; from < found.length; from++) {
    const before = found[from] ?? [];
    if (before.length === most) continue;
    const last = before.at(-1);
    const open = last !== undefined && !SETTLES.includes(last);
    for (const step of [...MAKERS, ...(open ? SETTLES : [])])
      if (step !== last) found.push([...before, step]);
  }
  return found;
}

/** Whose change a history leaves for a next version, from the rule alone: none once the files are back as shared. */
function changedBy(history: readonly Step[]): ReadonlySet<Step> {
  if (history.at(-1) === "undo") return new Set();
  const settled = history.findLastIndex((step) => step === "keep" || step === "share");
  return new Set(history.slice(settled + 1).filter((step) => step !== "undo"));
}

/** One person's workspace, public list and record, taken through a history by the app's own code. */
async function world(history: readonly Step[]) {
  const root = scratchDir("infinitary-new-version-offers-");
  const workspace = join(root, "workspace");
  const source = join(workspace, CLOCK.id, "panel.tsx");
  mkdirSync(workspace);
  await git(workspace, ["init", "--quiet", "--initial-branch=main"]);
  cpSync(
    join(process.cwd(), "tests/fixtures/personal-skills/tokyo-clock"),
    join(workspace, CLOCK.id),
    { recursive: true },
  );
  await commitWorkspace(workspace, "A clock for Tokyo.");
  const now = Date.now();
  const hub = new ShareGitHubStandIn(join(root, "github"), () => now);
  hub.make(HOME, AUTHOR, { id: REPOSITORY });
  let version = 0;
  let listing: Listing | undefined;
  const publish = (own?: ShareAskFacts["own"]) => {
    const files = { "panel.tsx": readFileSync(source, "utf8") };
    const number = `1.${version++}.0`;
    const commit = hub.commit(HOME, "main", files, `Share Tokyo clock ${number}`);
    listing = {
      id: LISTED,
      kind: "panel",
      name: "Tokyo clock",
      description: "The time in Tokyo.",
      author: AUTHOR.login,
      repository: `https://github.com/${HOME}`,
      repositoryId: REPOSITORY,
      license: "MIT",
      versions: [{ version: number, commit, listedOn: "2026-12-26" }],
    };
    return {
      change: "list",
      login: AUTHOR.login,
      listing,
      repository: { name: "tokyo-clock", create: false },
      files: Object.entries(files).map(([path, text]) => ({
        path,
        size: text.length,
        blob: blobOf(Buffer.from(text)),
      })),
      dir: root,
      ...(own ? { own } : {}),
    } as unknown as ShareAskFacts;
  };

  const db = freshDatabase();
  const tasks = new TaskService({ db });
  for (const id of [...MAKERS, "undoes", "shares"])
    seedTask(tasks, { id, title: id, status: "idle" });
  let listings: Listing[] | null = null;
  const copiesOver = (store: SharedCopyStore) =>
    new SharedCopies({
      store,
      workspaceDir: workspace,
      scratchDir: join(root, "scratch"),
      items: async () => [{ ...CLOCK, name: "Tokyo", folder: join(workspace, CLOCK.id) }],
      login: () => AUTHOR.login,
      github: () => new ShareGitHub(hub),
      held: async () => listings,
      facts: async () => ({ adds: null, of: () => ({}) }),
      tasks,
      changeOwn: async () => {
        throw new Error("nothing here is brought in");
      },
      now: () => now,
    });
  const copies = copiesOver(new SharedCopyStore(db));
  const drafted = async () => {
    const from = await copies.drafting("shares", { kind: "panel", id: LISTED }, CLOCK.id);
    if (!from?.state) throw new Error("the person's own files were not read");
    return { item: CLOCK, state: from.state };
  };
  const level = readFileSync(source, "utf8");
  copies.sent(publish(await drafted()), now);
  listings = listing ? [listing] : null;

  /** A crewmate's turn from its files to its saved report, noted on its task as the app notes it. */
  const turn = async (taskId: string, text: string) => {
    writeFileSync(source, text);
    const saved = await commitLiveTurn(
      { options: { tasks } } as unknown as Parameters<typeof commitLiveTurn>[0],
      { id: taskId, title: taskId } as Parameters<typeof commitLiveTurn>[1],
      `The clock changed, by ${taskId}.`,
      {
        commitTurn: async (_: string, message: string) => ({
          ...(await commitWorkspace(workspace, message)),
          touched: [CLOCK.id],
          findings: [],
        }),
      } as unknown as Parameters<typeof commitLiveTurn>[3],
    );
    if (!saved) throw new Error("the turn was not saved");
  };
  let settled = level;
  for (const [at, step] of history.entries()) {
    if (step === "undo") await turn("undoes", settled);
    else if (step === "keep") {
      const { items } = await copies.view(true);
      const seen = items[0]?.copy?.yours?.seen ?? "";
      const kept = await copies.change({ act: "keep", item: CLOCK, seen });
      if (!("done" in kept) || !kept.done) throw new Error("the change was not kept");
    } else if (step === "share") {
      copies.sent(publish(await drafted()), now);
      listings = listing ? [listing] : null;
    } else await turn(step, `${settled}\n// Step ${at}.\n`);
    if (step === "keep" || step === "share") settled = readFileSync(source, "utf8");
  }
  return {
    tasks,
    standing: {
      shared: { copies, listings },
      "taken back": {
        copies,
        listings: listing ? [{ ...listing, withdrawn: { reason: "author" as const } }] : null,
      },
      "never shared": { copies: copiesOver(new SharedCopyStore(freshDatabase())), listings: [] },
    },
    listed: (next: Listing[] | null) => {
      listings = next;
    },
    version: listing?.versions.at(-1)?.version ?? "",
  };
}

const AUTHORS = ["crewmate", "firstmate", "host"] as const;
const ACTIVITIES = ["starting", "running", "idle", "interrupted"] as const;
const SHARES = ["none", "share", "take-back"] as const;
const CARDS = ["note", "question", "ended note"] as const;

it("offers a new version on exactly the cards whose own finished change is not shared yet", async () => {
  const wrong: string[] = [];
  let looked = 0;
  let offered = 0;
  const check = async (history: readonly Step[]) => {
    const { tasks, standing, listed, version } = await world(history);
    const makers = changedBy(history);
    for (const [stands, { copies, listings }] of Object.entries(standing)) {
      listed(listings);
      const offers = new NewVersionOffers({
        ahead: () => copies.ahead(),
        tasks,
        relist: async () => undefined,
        redraw: () => {},
      });
      await offers.refresh();
      for (const share of SHARES) {
        const markers = share === "none" ? [] : [shareMarker(CLOCK)];
        if (share === "take-back") markers.push(TAKE_BACK_MARKER);
        tasks.replaceMarkers("shares", markers, "host");
        for (const taskId of MAKERS)
          for (const activity of ACTIVITIES) {
            tasks.turns.setActivity(taskId, activity);
            for (const author of AUTHORS)
              for (const up of CARDS) {
                const card = {
                  author,
                  taskId,
                  actions: up === "question" ? [{ id: "yes", label: "Yes" }] : [],
                  ...(up === "ended note" ? { ended: { by: author, at: 1, line: "Ended" } } : {}),
                } as Pick<Card, "author" | "actions" | "taskId" | "ended">;
                const may =
                  stands === "shared" &&
                  makers.has(taskId) &&
                  (activity === "idle" || activity === "interrupted") &&
                  author === "crewmate" &&
                  up === "note" &&
                  share !== "take-back";
                const expected = may
                  ? [
                      {
                        ...CLOCK,
                        name: "Tokyo",
                        version,
                        ...(share === "share" ? { preparing: true } : {}),
                      },
                    ]
                  : undefined;
                const said = offers.of(card);
                looked++;
                if (said) offered++;
                if (JSON.stringify(said) !== JSON.stringify(expected))
                  wrong.push(
                    `${history.join(", ") || "no change"}; ${stands}; ${share}; ${taskId} ${activity}; ${author}'s ${up}: ${JSON.stringify(said)}`,
                  );
              }
          }
      }
    }
  };
  const all = histories(3);
  // Each world waits on git alone, so a few run side by side.
  const next = all.values();
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (const history of next) await check(history);
    }),
  );
  expect(wrong.slice(0, 10)).toEqual([]);
  // 31 histories: none, two changes, and what may follow each, up to three steps.
  expect(all).toHaveLength(31);
  expect(looked).toBe(31 * 3 * 3 * 2 * 4 * 3 * 3);
  expect(offered).toBeGreaterThan(0);
});
