/**
 * What a task is told of the earlier one it replaces, starts again or names as
 * its basis. Intent: the report that a fresh replacement built on rejected work
 * and read its card's untouched defaults as the captain's submitted answers.
 */
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CardAction, CardAnswer } from "@shared/cards";
import { expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
fakeCrewTimersEachTest();

vi.setConfig({ testTimeout: 15_000 });

const REJECT =
  "No, this is not what I asked for. Throw this away and start a fresh task: a plain table, no tiles.";
const SUBMITTED = "latest submitted settings/answers";
const CONTEXT = "context, not permission; questions they left alone are not listed";
const BUILD_ON = "Build on it rather than re-deriving it";
const REPORT = "The readings page is drawn as twelve tiles.";

const radio = (name: string, value: string, label: string, more = "") =>
  `<input type="radio" name="${name}" id="${name}-${value}" value="${value}"${more}><label for="${name}-${value}">${label}</label>`;
const BODY = `<p>The readings page is drawn as tiles. Choose how it goes on.</p>
<fieldset data-inf-options-only><legend>How big the tiles are</legend>
${radio("tile-size", "large", "Large", " required data-inf-recommended")}${radio("tile-size", "small", "Small", " required")}</fieldset>
<fieldset data-inf-options-only><legend>Which colors</legend>
${radio("palette", "warm", "Warm", " data-inf-recommended")}${radio("palette", "cool", "Cool")}</fieldset>
<fieldset data-inf-options-only><legend>Tell the meter company</legend>
${radio("tell-company", "send", "Send them the readings when it is done", " data-inf-recommended")}${radio("tell-company", "no", "Tell nobody")}</fieldset>`;

const skipped = (name: string, value: string, label: string): CardAnswer => ({
  name,
  values: [value],
  labels: [label],
  changed: false,
  skipped: true,
});
const picked = (name: string, value: string, label: string): CardAnswer => ({
  name,
  values: [value],
  labels: [label],
  changed: true,
});
const DEFAULTS = [
  skipped("palette", "warm", "Warm"),
  skipped("tell-company", "send", "Send them the readings when it is done"),
];
const UNTOUCHED: CardAnswer[] = [{ name: "tile-size", values: [], changed: false }, ...DEFAULTS];
const ONE_CHANGED = [picked("tile-size", "small", "Small"), ...DEFAULTS];
const APPROVED = [
  picked("tile-size", "large", "Large"),
  picked("palette", "cool", "Cool"),
  skipped("tell-company", "send", "Send them the readings when it is done"),
];

const ACTIONS: CardAction[] = [
  { id: "build", label: "Go on with this", default: true },
  { id: "not-now", label: "Not now", declines: true },
];

/** Two ways on and no way out, so the app adds its own Decline. */
const TWO_WAYS: CardAction[] = [
  { id: "build", label: "Go on with this", default: true },
  { id: "other", label: "Try another way" },
];

/** A finished change with a committed page, whose crewmate's card waits on the captain. */
async function shownWork(actions = ACTIONS) {
  const crewmate = fakeCrewmate();
  const next = fakeCrewmate();
  const h = setup(crewmate, { realWorkspace: true, crewmates: [next] });
  const { dir } = gitRepo();
  const { repo } = await h.repos.setup({ kind: "adopt", path: dir, name: "meterlab" });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Show the readings page",
    intent: intentOf("show me the readings on one page"),
    repoId: repo.id,
  });
  const old = await vi.waitFor(() => {
    const now = h.tasks.get(taskId);
    if (!now?.worktreeDir || !existsSync(now.worktreeDir)) throw new Error("no working copy yet");
    return now;
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  writeFileSync(join(old.worktreeDir, "tiles.ts"), "export const tiles = 12;\n");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", old.worktreeDir, "-c", "user.name=T", "-c", "user.email=t@localhost", ...args],
      { stdio: "ignore" },
    );
  git("add", ".");
  git("commit", "-m", "feat: draw the readings as tiles");
  await h.specs[0]?.onCard?.({
    id: "readings-page",
    title: "The readings page is ready to look at",
    body: BODY,
    actions,
  });
  await endTurn(crewmate, taskId, REPORT);
  const shown = () => {
    const up = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
    if (!up) throw new Error("the crewmate's card is not up");
    return up;
  };
  let card = shown();
  let turns = crewmate.promptCalls.length;
  /** The crewmate's turn on what the captain sent, so its task can close; `next` titles a card it shows then. */
  const answered = async (next?: string) => {
    await vi.waitFor(() => expect(crewmate.promptCalls.length).toBeGreaterThan(turns));
    turns = crewmate.promptCalls.length;
    if (next) {
      vi.setSystemTime(Date.now() + 1_000);
      const body = "<p>The page as it stands now.</p>";
      await h.specs[0]?.onCard?.({ id: "next-page", title: next, body, actions: TWO_WAYS });
    }
    await endTurn(crewmate, taskId, next ? REPORT : "I hand this to the first mate.");
    if (!next) return;
    card = shown();
    vi.setSystemTime(Date.now() + 1_000);
  };
  const reply = async (answers: CardAnswer[]) => {
    h.supervisor.cardActions.replyToCard(card.id, REJECT, undefined, undefined, answers);
    await answered();
  };
  const press = async (action: string, answers: CardAnswer[], next?: string) => {
    h.supervisor.cardActions.act(card.id, action, "chrome", { answers });
    await answered(next);
  };
  const discard = () => h.supervisor.settling.settle.settleTask(taskId, "discard", true);
  const brief = () =>
    vi.waitFor(() => {
      const served = next.promptCalls[0];
      if (!served) throw new Error("no brief yet");
      return served;
    });
  const fresh = () =>
    h.supervisor.intake.plan({
      title: "Show the readings as a plain table",
      intent: intentOf("Throw this away and start a fresh task: a plain table, no tiles."),
      repoId: repo.id,
    });
  /** The brief of a fresh task that replaces the old one, discarded first. */
  const replaced = async () => {
    const task = fresh();
    await discard();
    h.supervisor.intake.linkTasks(taskId, task.id, "replaced-by");
    await h.supervisor.starts.startQueuedNow(task.key);
    return brief();
  };
  /** The brief of a fresh task that carries the old one's work on, which closes it done. */
  const carriedOn = async () => {
    const task = fresh();
    const closed = await h.supervisor.settling.done.close(taskId, {
      why: "carried_on",
      carriedBy: task.key,
      captainWords: REJECT,
    });
    if (!closed.ok) throw new Error(closed.text);
    await h.supervisor.starts.startQueuedNow(task.key);
    return brief();
  };
  return {
    ...h,
    taskId,
    key: old.key,
    repo,
    reply,
    press,
    discard,
    brief,
    fresh,
    replaced,
    carriedOn,
  };
}

/** Every line of the brief that answers one of the card's questions. */
const answerLines = (brief: string) =>
  brief.split("\n").filter((line) => /^- (tile-size|palette|tell-company): /.test(line));

it("gives a replacement of rejected work its ending, and no default nobody picked", async () => {
  const w = await shownWork();
  await w.reply(UNTOUCHED);
  const brief = await w.replaced();
  expect(brief).toContain(`This task replaces ${w.key} "Show the readings page"`);
  expect(brief).toContain("It ended discarded.");
  expect(brief).not.toContain(BUILD_ON);
  expect(brief).not.toContain("Recover its saved work yourself");
  expect(answerLines(brief)).toEqual([]);
  expect(brief).not.toContain(SUBMITTED);
  // The rejection, the report and the saved commit still reach it.
  expect(brief).toContain(`captain: ${REJECT}`);
  expect(brief).toContain(REPORT);
  expect(brief).toMatch(/its work is saved in the repository at refs\/infinitary\/kept\//);
});

it("lists only the option a rejecting reply changed, as context", async () => {
  const w = await shownWork();
  await w.reply(ONE_CHANGED);
  const brief = await w.replaced();
  // Once with the reply it came on, once as the card's newest settings.
  const changed = '- tile-size: "Small" (small), changed';
  expect(answerLines(brief)).toEqual([changed, changed]);
  expect(brief).toContain(CONTEXT);
  expect(brief).not.toContain(SUBMITTED);
});

it("reads a declining choice as turning the work down, never as submitting its form", async () => {
  const w = await shownWork();
  await w.press("not-now", ONE_CHANGED);
  const brief = await w.replaced();
  expect(brief).toContain('The captain closed it by choosing "Not now".');
  expect(brief).toContain("The captain's last choice on its cards turned one of them down.");
  expect(answerLines(brief)).toEqual(['- tile-size: "Small" (small), changed']);
  expect(brief).toContain(CONTEXT);
  expect(brief).not.toContain(SUBMITTED);
  expect(brief).not.toContain(BUILD_ON);
});

it("hands an approved card's answers over whole, even once its work was discarded", async () => {
  const w = await shownWork();
  await w.press("build", APPROVED);
  const brief = await w.replaced();
  expect(brief).toContain(SUBMITTED);
  expect(answerLines(brief)).toEqual([
    '- tile-size: "Large" (large), changed',
    '- palette: "Cool" (cool), changed',
    '- tell-company: skipped, default "Send them the readings when it is done" (send), as proposed',
  ]);
  expect(brief).toContain("It ended discarded.");
  expect(brief).not.toContain(BUILD_ON);
});

it("continues the saved work on Start again, without the untouched defaults", async () => {
  const w = await shownWork();
  await w.reply(UNTOUCHED);
  await w.discard();
  await vi.waitFor(() => expect(w.tasks.get(w.taskId)?.workspaceState).not.toBe("present"));
  const again = w.supervisor.starts.startAgain(w.key, "captain");
  if (!again.ok) throw new Error(again.text);
  const brief = await w.brief();
  expect(brief).toContain(`This task starts dropped work ${w.key}`);
  expect(brief).toContain("It ended discarded.");
  expect(brief).toContain("its commits are already on your branch");
  expect(brief).toContain("Starting it again continues that work");
  expect(brief).toContain("change what the captain's words above turned down");
  expect(answerLines(brief)).toEqual([]);
  expect(brief).not.toContain(SUBMITTED);
});

it.each([
  { how: "answered in words while still open", discarded: false },
  { how: "discarded", discarded: true },
])("holds the same rule for a basis $how", async ({ discarded }) => {
  const w = await shownWork();
  await w.reply(UNTOUCHED);
  if (discarded) await w.discard();
  await w.supervisor.intake.commission({
    title: "Show the readings as a plain table",
    intent: intentOf("Throw this away and start a fresh task: a plain table, no tiles."),
    repoId: w.repo.id,
    shape: { basis: w.key },
  });
  const brief = await w.brief();
  expect(answerLines(brief)).toEqual([]);
  expect(brief).not.toContain(SUBMITTED);
  expect(brief).not.toContain(BUILD_ON);
  expect(brief).toContain(`captain: ${REJECT}`);
  expect(brief).not.toContain("whose answer is the spec for it");
  if (discarded) {
    expect(brief).toContain(
      `names ${w.key} "Show the readings page" as its basis. It ended discarded.`,
    );
    expect(brief).not.toContain("Building on an answer:");
  } else {
    // Whether words accept or reject is the reader's to judge, so the brief sends it to them.
    expect(brief).toContain("leave what they turn down");
  }
});

it("leaves the reading of a rejection to the fresh task that carries the work on", async () => {
  const w = await shownWork();
  await w.reply(UNTOUCHED);
  const brief = await w.carriedOn();
  expect(brief).toContain("It ended when other work took its place.");
  expect(brief).toContain(`captain: ${REJECT}`);
  expect(brief).toContain("leave what they turn down");
  expect(answerLines(brief)).toEqual([]);
  expect(brief).not.toContain(BUILD_ON);
});

it("reads the app's own Decline as turning the work down", async () => {
  const w = await shownWork(TWO_WAYS);
  await w.press("app-decline", UNTOUCHED);
  const brief = await w.carriedOn();
  expect(brief).toContain('The captain closed it by choosing "Decline".');
  expect(answerLines(brief)).toEqual([]);
  expect(brief).toContain("The captain's last choice on its cards turned one of them down.");
  expect(brief).toContain("leave what they turn down");
  expect(brief).not.toContain(BUILD_ON);
});

it.each([
  {
    how: "in words",
    reject: (w: Awaited<ReturnType<typeof shownWork>>) => w.reply([]),
    says: `captain: ${REJECT}`,
  },
  {
    how: "with the app's Decline",
    reject: (w: Awaited<ReturnType<typeof shownWork>>) => w.press("app-decline", []),
    says: "The captain's last choice on its cards turned one of them down.",
  },
])(
  "hands over a later card rejected $how beside the earlier approval",
  async ({ reject, says }) => {
    const w = await shownWork();
    await w.press("build", APPROVED, "The finished page");
    await reject(w);
    const brief = await w.carriedOn();
    // The approval's picks still arrive whole.
    expect(brief).toContain('- palette: "Cool" (cool), changed');
    expect(brief).toContain('is on another of its cards, "The finished page"');
    expect(brief).toContain(says);
    expect(brief).toContain("leave what they turn down");
    expect(brief).not.toContain(BUILD_ON);
  },
);

it("tells a fresh answer task that words alone rejected its basis", async () => {
  const w = await shownWork();
  await w.reply(UNTOUCHED);
  await w.supervisor.intake.commission({
    title: "Plan the readings as a plain table",
    intent: {
      ...intentOf("plan it again as a plain table"),
      constraints: [{ kind: "read-only" }],
    },
    repoId: w.repo.id,
    shape: { basis: w.key },
  });
  const brief = await w.brief();
  expect(brief).toContain(`This work names ${w.key} "Show the readings page" as its basis.`);
  expect(brief).toContain(`captain: ${REJECT}`);
  expect(brief).toContain("leave what they turn down");
  expect(brief).not.toContain("This work is built on");
});

it("never tells a stronger model's retry to build on the attempt it replaces", async () => {
  const w = await shownWork();
  await w.reply(UNTOUCHED);
  await w.supervisor.intake.commission({
    title: "Show the readings page",
    intent: intentOf(REJECT),
    repoId: w.repo.id,
    shape: { escalate_from: w.key },
  });
  const brief = await w.brief();
  expect(brief).toContain("Do not repeat its approach because it is there.");
  expect(brief).toContain("It is the earlier attempt the captain rejected.");
  expect(brief).toContain("so it is no spec and no approval for this task");
  expect(brief).not.toContain(BUILD_ON);
});
