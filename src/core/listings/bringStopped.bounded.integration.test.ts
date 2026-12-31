import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLOCK,
  click,
  edit,
  FASTER,
  HOME,
  numbered,
  shares,
  shareTheClock,
  swap,
  ZONE_NOTE,
} from "../../../tests/helpers/sharedClock";
import { type ShareWorld, shareWorld, TASK } from "../../../tests/helpers/shareTask";
import { commitWorkspace } from "../personal/liveWorkspace";
import { git } from "../workspace/git";

/**
 * Rule (the approved plan: "Nothing in your own panel changes before your
 * yes", "a change made on GitHub is never lost"): a person's yes to bring
 * changes in, cut off by a quit at any step and then finished by a new start
 * of the app, leaves their copy exactly as the card held it, in one commit,
 * with both saved states level; and work they did in between is left alone.
 * Bounded: every step of the click stopped on each side, for both choices.
 */

/** The step to quit at, counted from 0; a quit step never answers, and nothing after it runs. */
const quit = vi.hoisted(() => ({
  at: -1,
  when: "before" as "before" | "after",
  steps: 0,
  names: [] as string[],
  reached: () => {},
  counts: false,
}));
const step = vi.hoisted(() => async <T>(name: string, run: () => T | Promise<T>): Promise<T> => {
  if (!quit.counts) return run();
  quit.names.push(name);
  const here = quit.steps++ === quit.at;
  const stop = () => {
    quit.reached();
    return new Promise<never>(() => {});
  };
  if (here && quit.when === "before") return stop();
  const answer = await run();
  return here ? stop() : answer;
});

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const inWorkspace = (path: unknown) => String(path).includes(`${sep}workspace${sep}`);
  return {
    ...real,
    rm: (...args: Parameters<typeof real.rm>) =>
      inWorkspace(args[0]) && !String(args[0]).includes(`${sep}.git${sep}`)
        ? step("take a file away", () => real.rm(...args))
        : real.rm(...args),
    rename: (...args: Parameters<typeof real.rename>) =>
      inWorkspace(args[1])
        ? step("put a file in place", () => real.rename(...args))
        : real.rename(...args),
  };
});
vi.mock("../personal/liveWorkspace", async (importOriginal) => {
  const real = await importOriginal<typeof import("../personal/liveWorkspace")>();
  return {
    ...real,
    commitWorkspace: (...args: Parameters<typeof real.commitWorkspace>) =>
      step("commit", () => real.commitWorkspace(...args)),
  };
});
vi.setConfig({ testTimeout: 60_000 });
afterEach(() => {
  vi.unstubAllEnvs();
  Object.assign(quit, { at: -1, steps: 0, names: [], counts: false });
});

const own = (world: ShareWorld, path: string) => join(world.workspace, CLOCK.id, path);

/** A card with both choices: a file GitHub changed, one it added and one it took away, beside the person's own change. */
async function carded() {
  const world = shareWorld();
  await shareTheClock(world, { "notes.md": "To sort out.\n" });
  edit(own(world, "panel.tsx"), FASTER);
  await commitWorkspace(world.workspace, "The clock repaints every ten seconds.");
  const panel = swap(world.hub.files(HOME, "main")["panel.tsx"] as string, ZONE_NOTE);
  world.hub.commit(
    HOME,
    "main",
    { "panel.tsx": panel, "README.md": "# Tokyo clock\n", "notes.md": null },
    "Say more of the clock",
  );
  const started = await world.share.bring({ folder: join(world.root, "bring"), item: CLOCK.id });
  const only = await world.share.bringDraft({
    folder: (started.data as { folder: string }).folder,
    item: CLOCK.id,
    says: ["The clock says more of itself."],
    reach: "It reads and changes nothing more than before.",
    settles: [],
  });
  const next = await world.share.version({ folder: join(world.root, "next"), item: CLOCK.id });
  const both = await world.share.draft({
    folder: numbered((next.data as { folder: string }).folder, "1.0.1"),
    item: CLOCK.id,
    meantPublic: [],
    note: "It keeps up to the second you look at it.",
    changed: ["It repaints every ten seconds instead of every thirty."],
  });
  for (const { refused, text } of [only, both]) expect(refused, text).toBeUndefined();
  const bring = shares(world).find(({ share }) => share.change === "bring")?.share.bring;
  if (!bring) throw new Error("nothing is kept to bring in");
  // Its two sides are the quits before anything is touched and once both states are saved.
  const { bringIn } = world.gateway;
  world.gateway.bringIn = (...args) => step("bring it in", async () => bringIn?.(...args));
  return { world, bring, answers: { only, both } };
}
type Carded = Awaited<ReturnType<typeof carded>>;
type Choice = keyof Carded["answers"];

/** Presses the button and quits at one step, then starts the app again. */
async function quitAt(
  { world, answers }: Carded,
  choice: Choice,
  stop: Pick<typeof quit, "at" | "when">,
) {
  const reached = new Promise<void>((done) => {
    Object.assign(quit, { ...stop, steps: 0, reached: done, counts: true });
  });
  void click(world, answers[choice]);
  await reached;
  quit.counts = false;
  const again = shareWorld(world);
  // As the app does at its start (`tellCutShares`).
  const outcome = { kind: "unknown" as const, why: "the app closed" };
  const ask = String((answers[choice].data as { ask: string }).ask);
  again.tasks.delivery.recordWriteAskOutcome(TASK, ask, outcome);
  return again;
}

async function endsAsTheCardHeld({ bring }: Carded, world: ShareWorld, choice: Choice) {
  const held = await git(world.workspace, ["ls-tree", "-r", "--name-only", bring.to.tree]);
  for (const path of held.split("\n")) {
    const blob = await git(world.workspace, ["rev-parse", `${bring.to.tree}:${path}`]);
    expect(await git(world.workspace, ["hash-object", own(world, path)]), path).toBe(blob);
  }
  expect(existsSync(own(world, "notes.md"))).toBe(false);
  expect(await git(world.workspace, ["status", "--porcelain"])).toBe("");
  const log = await git(world.workspace, ["log", "--format=%s"]);
  expect(log.match(/Brings in what changed on GitHub/g)).toHaveLength(1);
  const copy = (await world.copies.view(true)).items[0]?.copy;
  expect(copy?.stands).toBe(choice === "both" ? "in-step" : "yours");
  const versions = world.hub.git(HOME, "log", "--format=%s", "main").match(/Share Tokyo clock/g);
  expect(versions).toHaveLength(choice === "both" ? 2 : 1);
}

const STEPS = [
  "bring it in",
  "take a file away",
  "put a file in place",
  "put a file in place",
  "commit",
];
const stops = STEPS.flatMap((name, at) =>
  (["before", "after"] as const).map((when) => ({ name, at, when })),
);

describe("a yes to bring changes in, cut off by a quit", () => {
  it.each(["only", "both"] as const)(
    "takes exactly those steps when nothing stops it: %s",
    async (choice) => {
      const card = await carded();
      quit.counts = true;
      expect((await click(card.world, card.answers[choice])).ok).toBe(true);
      quit.counts = false;
      expect(quit.names).toEqual(STEPS);
      await endsAsTheCardHeld(card, card.world, choice);
    },
  );

  it.each(
    (["only", "both"] as const).flatMap((choice) => stops.map((stop) => ({ choice, ...stop }))),
  )("finishes ($choice) after a quit $when step $at, $name", async ({ choice, at, when }) => {
    const card = await carded();
    const again = await quitAt(card, choice, { at, when });
    const finished = await again.share.finish();
    expect(finished.refused, finished.text).toBeUndefined();
    await endsAsTheCardHeld(card, again, choice);
  });

  it("leaves what the person changed since the quit as it is", async () => {
    const card = await carded();
    const again = await quitAt(card, "both", { at: 2, when: "after" });
    const mine = "// A line of today.\n";
    writeFileSync(own(again, "panel.tsx"), mine);
    const finished = await again.share.finish();
    expect(finished.refused).toBe("refused");
    expect(finished.text).toContain("changed since the card was shown");
    // GitHub's removal is in their copy already, so nothing may say that none of it came in.
    expect(existsSync(own(again, "notes.md"))).toBe(false);
    expect(finished.text).toContain("may already hold GitHub's changes");
    expect(readFileSync(own(again, "panel.tsx"), "utf8")).toBe(mine);
    expect(again.hub.git(HOME, "log", "-1", "--format=%s", "main")).toBe("Say more of the clock");
  });

  it("goes on past work the person did once the changes were in", async () => {
    const card = await carded();
    const again = await quitAt(card, "only", { at: STEPS.indexOf("commit"), when: "after" });
    const mine = `${readFileSync(own(again, "panel.tsx"), "utf8")}// A line of today.\n`;
    writeFileSync(own(again, "panel.tsx"), mine);
    await commitWorkspace(again.workspace, "The clock has a line of today.");
    const finished = await again.share.finish();
    expect(finished.refused, finished.text).toBeUndefined();
    expect(readFileSync(own(again, "panel.tsx"), "utf8")).toBe(mine);
    const log = await git(again.workspace, ["log", "--format=%s"]);
    expect(log.match(/Brings in what changed on GitHub/g)).toHaveLength(1);
    const copy = (await again.copies.view(true)).items[0]?.copy;
    expect(copy?.stands).toBe("yours");
  });
});
