import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangePresentationDraft } from "@shared/changePresentation";
import { RISK_DIMENSIONS, type RiskDeclaration } from "@shared/risk";
import { describe, expect, it, vi } from "vitest";
import {
  adoptHere,
  api,
  commit,
  gitProject,
  model,
  placedWorldHooks,
  type Step,
  said,
  world,
} from "../../../tests/helpers/placedWorld";
import { git } from "../workspace/git";

// Intent (issue #2711): a merge card asked for on a computer that runs work read that
// computer's working copy ten times, each reading dozens of program starts, and was refused
// after five minutes on a busy one. A call reads it once and shares the answer, and once more
// for the last check, so the card still speaks for the version the working copy holds.

// Integration budget (docs/test-cohorts.md, "Budgets"): real git on the computer and here, as
// placedWorkingCopies.test.ts, whose budget and reason these are.
vi.setConfig({ testTimeout: 25_000 });
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
placedWorldHooks({ now: () => Date.now(), reset: () => {} });

const TASK = "t-footer";
const STATUS = "inf:working-copy:status";
const BUNDLE = "inf:working-copy:bundle";

function footerStory(base: string, head: string): ChangePresentationDraft {
  return {
    title: "feat: a blue footer",
    publishable: true,
    base,
    head,
    why: ["The website needs the requested footer."],
    whatChanged: ["Added the blue footer file."],
    before: ["The project contained its README alone."],
    after: ["The committed project includes the footer file."],
    views: [],
    noPicture: "This fixture checks unserved branch content, not a running website.",
    checked: [{ check: "Commit", result: "Git recorded the footer in the task's branch." }],
    verification: ["Committed footer.html in the work computer's working copy."],
    risk: Object.fromEntries(
      RISK_DIMENSIONS.map((dimension) => [
        dimension,
        { level: "low", why: "Disposable footer content only." },
      ]),
    ) as RiskDeclaration,
    requiredActions: [],
    unfinished: [],
  };
}

/** A task on another computer with one commit to offer, and the orders each of its calls sends there. */
async function footerCommittedThere() {
  const project = await gitProject();
  const at = await world(() => project.forge(Buffer.alloc(0)));
  const home = at.home();
  const { repo } = await adoptHere(home.repos, project.home);
  home.repos.configure(repo.id, { delivery: "direct-pr" });
  const orders: string[] = [];
  let bundled = 0;
  let answered: ((channel: string) => Promise<unknown> | undefined) | undefined;
  const ask = home.devices.ask.bind(home.devices);
  home.devices.ask = async (...order: Parameters<typeof ask>) => {
    if (order[1] === STATUS || order[1] === BUNDLE) orders.push(order[1]);
    try {
      const answer = await ask(...order);
      await answered?.(order[1]);
      return answer;
    } finally {
      if (order[1] === BUNDLE) bundled += 1;
    }
  };
  // Each turn's end brings the branch home once on its own, after the task reads idle. Left
  // running, it would count in the next call or bring home a commit made meanwhile.
  const turnOver = async (bundles: number) => {
    const waits = { timeout: 10_000 };
    await expect.poll(() => home.tasks.get(TASK)?.activity, waits).toBe("idle");
    await expect.poll(() => bundled, waits).toBe(bundles + 1);
  };
  model([{ text: "Started on the footer." }]);
  await at.start(TASK, "Make the footer blue.", repo.id);
  await turnOver(0);
  const work = at.folders(TASK).work;
  const commitFooter = async (color: string) => {
    writeFileSync(join(work, "footer.html"), `<footer>${color}</footer>\n`);
    return commit(work, `feat: a ${color} footer`);
  };
  const tip = await commitFooter("blue");

  return {
    home,
    project,
    work,
    tip,
    commitFooter,
    onAnswer: (then: typeof answered) => {
      answered = then;
    },
    /** One call of the crewmate's: what it heard, and the readings the home asked that computer for. */
    call: async (name: string, args: Record<string, unknown>) => {
      const steps: Step[] = [{ tools: [{ name, args }] }, { text: "Called." }];
      model(steps);
      const before = api.requests.length;
      let during: string[] = [];
      // The answer reaches the model as the call ends, before the turn's own end.
      const stop = vi.waitUntil(
        () => {
          if (api.requests.length - before < 2) return false;
          during = [...orders];
          return true;
        },
        { interval: 1, timeout: 20_000 },
      );
      orders.length = 0;
      bundled = 0;
      await home.supervisor.steer.steerCrewmate(TASK, `Call ${name}.`);
      await stop;
      const count = (channel: string) => during.filter((order) => order === channel).length;
      await turnOver(count(BUNDLE));
      return {
        said: said(api.requests[before + 1]),
        readings: count(STATUS),
        bundles: count(BUNDLE),
      };
    },
  };
}

describe("a crewmate's call about its change on a computer that runs work", () => {
  it("reads the working copy once for show_merge_card and once more as the card goes up, and brings the branch home only when it has something new", async () => {
    const at = await footerCommittedThere();
    const story = footerStory(at.project.main, at.tip);

    const first = await at.call("show_merge_card", { id: "merge-footer", story });
    expect(first.said).toContain("Showed the merge card from story revision 1");
    expect(at.home.cards().map((card) => card.taskId)).toEqual([TASK]);
    expect(first).toMatchObject({ readings: 2, bundles: 1 });

    const again = await at.call("show_merge_card", { id: "merge-footer", story });
    expect(again.said).toContain("Showed the merge card from story revision 1");
    expect(again).toMatchObject({ readings: 2, bundles: 0 });
  });

  it("reads the working copy once for prepare_change and once for open_change", async () => {
    const at = await footerCommittedThere();
    const story = footerStory(at.project.main, at.tip);

    const prepared = await at.call("prepare_change", { story });
    expect(prepared.said).toContain("Prepared presentation 1 for");
    expect(prepared).toMatchObject({ readings: 1, bundles: 1 });

    const opened = await at.call("open_change", { title: story.title, presentation: 1 });
    expect(opened.said).toContain("Opened the pushed branch");
    expect(opened).toMatchObject({ readings: 1, bundles: 0 });
  });

  it("shows no merge card for a version the crewmate committed past during the call", async () => {
    const at = await footerCommittedThere();
    const story = footerStory(at.project.main, at.tip);
    let newer: string | undefined;
    at.onAnswer(async (channel) => {
      if (channel === BUNDLE && !newer) newer = await at.commitFooter("green");
    });

    const { said: heard } = await at.call("show_merge_card", { id: "merge-footer", story });

    expect(newer).toBe(await git(at.work, ["rev-parse", "HEAD"]));
    expect(heard).not.toContain("Showed the merge card");
    expect(heard).toContain(newer);
    expect(at.home.cards()).toEqual([]);
  });
});
