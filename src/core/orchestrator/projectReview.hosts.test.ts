import { execFileSync } from "node:child_process";
import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  completionBody,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  SETTLE_MERGE,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import {
  type BitbucketRules,
  bitbucketReviewHost,
  type GitHubRules,
  type GitLabRules,
  githubReviewHost,
  gitlabReviewHost,
  type ScriptedHost,
} from "../../../tests/helpers/reviewHosts";
import { type ChangeDelivery, createChangeDelivery } from "./changeDelivery";
import { Ticker } from "./ticker";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal as never),
);
fakeCrewTimersEachTest();

/**
 * Outside issue #2536: with a project's Merges need a review on, one press of
 * Send for review marked a draft ready and merged it at once wherever the
 * host itself required no approval. The rule, from that ask: the merge waits
 * until the app reads an approval on the request, on every host and whatever
 * its rules require, for a click and for the app's own merges, unless the
 * person pressed the button that says it merges without one.
 *
 * The real supervisor, card and merge code run over the real provider of each
 * host; only what the host answers is scripted (tests/helpers/reviewHosts.ts).
 */
type World = {
  make: () => ScriptedHost;
  /** The project's Merges need a review: the person's own, or as an earlier reading left it. */
  gate?: "person" | "rules" | "pull";
  /** The project merges by itself. */
  autonomy?: boolean;
};

let running: { dispose: () => Promise<void> } | undefined;
afterEach(async () => {
  await running?.dispose();
  running = undefined;
});

/** Promise chains that cross real macrotasks (a Response body) and the faked clock both run. */
async function settle(rounds = 15) {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await tick();
  }
}

/** One finished change, opened through the app's own tool and offered on its merge card. */
async function offered(world: World) {
  const { host, forge, origin } = world.make();
  const crewmate = fakeCrewmate();
  let delivery: ChangeDelivery | undefined;
  const service = () => delivery as ChangeDelivery;
  const harness = setup(crewmate, {
    checkCi: (id: string) => service().checks.readForOffer(id),
    mergePullRequest: (id: string, guard: never, beforeDispatch: never) =>
      service().merges.merge(id, guard, beforeDispatch),
    mergeReview: (id: string, reviewId: string, guard: never) =>
      service().reviews.mergeReview(id, reviewId, guard),
    reviewGate: (id: string, reviewId: string) => service().reviews.reviewGate(id, reviewId),
    readPull: (id: string, prNumber: number, mergeTask: never, place: never) =>
      service().merges.pullState(id, prNumber, mergeTask, place),
    mergedStory: (id: string, pull: never) => service().merges.mergedStory(id, pull),
    openChange: (id: string, input: never) => service().publication.open(id, input),
    checkChange: (id: string, input: never) => service().checkTool.checkForCrew(id, input),
    readCheckWatch: (id: string) => service().checks.readWatched(id),
  } as never);
  running = { dispose: () => harness.supervisor.disposeAll() };
  delivery = createChangeDelivery({
    tasks: harness.tasks,
    repos: harness.repos,
    forgeFor: () => forge,
    validateRange: async () => {},
    lineageFacts: async () => ({ known: false }),
    mergeQuestionOn: () => harness.supervisor.mergeDirections?.enabled() === true,
  } as never);
  const { dir } = gitRepo("meter");
  execFileSync("git", ["-C", dir, "remote", "add", "origin", origin]);
  const { repo } = await harness.repos.setup({ kind: "adopt", path: dir, name: "meter" });
  harness.repos.configure(repo.id, {
    delivery: "direct-pr",
    rigor: "quick",
    ...(world.gate === "person" ? { reviewGate: true } : {}),
    ...(world.autonomy ? { autonomy: true } : {}),
  } as never);
  if (world.gate === "rules" || world.gate === "pull")
    harness.repos.recordReviewGate(repo.id, { at: Date.now(), from: world.gate } as never);
  const { taskId } = await harness.supervisor.intake.commission({
    title: "Ship the meter",
    intent: intentOf("Ship the meter fix"),
    repoId: repo.id,
  } as never);
  await settle(5);
  await service().publication.open(taskId, {
    title: "fix: ship the meter",
    body: "The meter reads the same value after a restart.",
  } as never);
  await settle(5);
  const offerMerge = (title: string) =>
    harness.specs[0]?.onCard?.({
      requiredActions: [],
      title,
      body: completionBody("<p>The PR is ready.</p><p>CI is green on the tested head.</p>"),
      actions: [{ id: "merge", label: "Merge PR", default: true, effect: SETTLE_MERGE }],
    } as never);
  await offerMerge("Ready to merge");
  crewmate.finishPrompt();
  await settle(5);
  await service().checks.readForOffer(taskId);
  await settle(5);

  const offers = () => harness.cards().filter((entry) => entry.title.startsWith("Ready to merge"));
  let offer = offers()[0] as Card;
  const card = () => harness.supervisor.cards.get(offer.id) ?? offer;
  let seen = 0;
  const ticker = new Ticker({
    now: () => Date.now(),
    timers: { repeat: () => 0, cancel: () => {} },
  } as never);
  let watching = false;
  return {
    host,
    repos: harness.repos,
    repoId: repo.id,
    buttons: () => card().actions.map((action) => action.label),
    approvalLine: () =>
      /data-fact="approval".*?(?=<span data-fact=|<span class="inf-foot-rest"|$)/s
        .exec(card().body)?.[0]
        .replace(/^[^>]*>/, "")
        .replace(/<svg.*?<\/svg>/gs, "")
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    async press(label: string) {
      const action = card().actions.find((entry) => entry.label === label);
      if (!action) throw new Error(`no ${label} among ${card().actions.map((a) => a.label)}`);
      harness.supervisor.cardActions.act(offer.id, action.id);
      await settle();
    },
    /** The kept merge is taken back and the card put up again, as the wait's note tells the first mate. */
    async offerAgain() {
      harness.supervisor.withdrawMergeApproval(taskId);
      const steered = harness.supervisor.steer.steerCrewmate(
        taskId,
        "Put your merge card up again.",
        "firstmate",
      );
      await settle(5);
      const said = await offerMerge("Ready to merge again");
      crewmate.finishPrompt();
      await steered;
      await settle(5);
      const shown = harness.supervisor.cards.get(String(said));
      if (!shown) throw new Error(`no second card: ${JSON.stringify(said)}`);
      offer = shown;
    },
    async readAgain() {
      await service().checks.readForOffer(taskId);
      await settle(5);
    },
    /** What the app changed on the host since the last look. */
    changed() {
      const since = host.writes.slice(seen);
      seen = host.writes.length;
      return since;
    },
    /** The app's own clock runs on, so a kept merge reads its host again. */
    async later() {
      if (!watching) harness.supervisor.watch.startWatchdog(ticker);
      watching = true;
      for (let round = 0; round < 4 && !host.merged; round += 1) {
        const kept = harness.tasks.get(taskId)?.delivery?.mergeAuthorization;
        vi.setSystemTime(Math.max(kept?.retryAt ?? 0, Date.now()) + 120_000);
        ticker.tick();
        await settle(10);
      }
    },
    kept: () => harness.tasks.get(taskId)?.delivery?.mergeAuthorization,
    activity: () => harness.tasks.timeline(taskId).map((event) => event.text),
  };
}

const SEND = "Send for review";
const WITHOUT = "Merge without an approval";
const MERGE = "Merge the pull request";

const alice = { id: 9, username: "alice" };
const rule = (approvals_required: number) => ({
  id: 1,
  name: "Reviewers",
  rule_type: "regular",
  approvals_required,
  eligible_approvers: [alice],
  protected_branches: [],
});
const anyApprover = {
  id: 3,
  name: "All Members",
  rule_type: "any_approver",
  approvals_required: 0,
  eligible_approvers: [],
  protected_branches: [],
};
const gitlab = (rules: GitLabRules) => () => gitlabReviewHost(rules);
const bitbucket = (rules: BitbucketRules) => () => bitbucketReviewHost(rules);
const github = (rules: GitHubRules) => () => githubReviewHost(rules);
/** The host does not answer who reviewed it until a case says so, the card's own reading included. */
const unreadAtFirst = (make: () => ScriptedHost) => () => {
  const scripted = make();
  scripted.host.reviewsUnread = true;
  return scripted;
};

const RULES_ASK_NONE = {
  project: [anyApprover, rule(0)],
  request: [anyApprover, rule(0)],
  required: 0,
};
/** gitlab.com's Free plan answers its rule lists 403 and 404. */
const FREE_PLAN = { project: 403, request: 404, required: 0 };
const ONE_REQUIRED = { project: [rule(1)], request: [rule(1)], required: 1 };

const NO_ONE = m.settleApprovalDraftNoOneWaits();
const UNREAD = m.settleApprovalDraftUnknown();
const ASKS_ALICE = m.settleApprovalDraftAsks({ who: "@alice" });

/** Each world, and what the card's Approval line says the press on Send for review will do. */
const MERGED_AT_ONCE: Record<string, World & { says: string }> = {
  "GitLab, rules listed and none required": {
    says: NO_ONE,
    make: gitlab(RULES_ASK_NONE),
    gate: "person",
  },
  "GitLab, no rules listed": {
    says: NO_ONE,
    make: gitlab({ project: [], request: [], required: 0 }),
    gate: "person",
  },
  "GitLab, a plan that refuses the rule lists": {
    says: UNREAD,
    make: gitlab(FREE_PLAN),
    gate: "person",
  },
  "GitLab, still checking when first read after it is ready": {
    says: UNREAD,
    make: gitlab({ ...FREE_PLAN, settling: "checking" }),
    gate: "person",
  },
  "GitLab, the switch recorded from rules that ask for none now": {
    says: NO_ONE,
    make: gitlab({ project: [anyApprover], request: [anyApprover], required: 0 }),
    gate: "rules",
  },
  "GitLab, the switch recorded from an earlier request": {
    says: UNREAD,
    make: gitlab(FREE_PLAN),
    gate: "pull",
  },
  "Bitbucket, a reviewer listed and no approval check": {
    says: ASKS_ALICE,
    make: bitbucket({ reviewers: ["alice"] }),
    gate: "person",
  },
  "Bitbucket, a default reviewer": {
    says: m.settleApprovalDraftEligible({ who: "@alice" }),
    make: bitbucket({ defaults: ["alice"] }),
    gate: "person",
  },
  "Bitbucket, no reviewer": { says: NO_ONE, make: bitbucket({}), gate: "person" },
  "Bitbucket, one approval only warned about": {
    says: ASKS_ALICE,
    make: bitbucket({ reviewers: ["alice"], minimum: { approvals: 1, blocking: false } }),
    gate: "person",
  },
  "GitHub, no required review": { says: NO_ONE, make: github({ required: 0 }), gate: "person" },
  "GitHub, a CODEOWNERS file and no required review": {
    says: m.settleApprovalDraftAsksOwners({ who: "@alice" }),
    make: github({ required: 0, codeOwners: "* @alice\n" }),
    gate: "person",
  },
};

describe("a host that requires no approval, in a project whose merges need a review", () => {
  it.each(Object.entries(MERGED_AT_ONCE))("waits for one: %s", async (_name, world) => {
    const change = await offered(world);
    expect(change.buttons()).toEqual(expect.arrayContaining([SEND, WITHOUT]));
    expect(change.approvalLine()).toContain(world.says);
    change.changed();
    await change.press(SEND);
    expect(change.changed()).toEqual(["marked ready"]);
    await change.later();
    expect(change.changed()).toEqual([]);
    expect(change.kept()).toMatchObject({ waiting: { on: "review" } });

    change.host.approvedBy = ["alice"];
    await change.later();
    expect(change.changed()).toEqual(["MERGED"]);
  });
});

it("a merge that waits for an approval can still go without one", async () => {
  const change = await offered({ make: github({ required: 0 }), gate: "person" });
  await change.press(SEND);
  await change.later();
  change.changed();
  await change.offerAgain();
  expect(change.buttons()).toEqual(expect.arrayContaining(["Merge once approved", WITHOUT]));
  await change.press(WITHOUT);
  expect(change.changed()).toEqual(["MERGED"]);
});

it("a draft someone already approved offers the plain merge, and its click merges", async () => {
  const change = await offered({ make: github({ required: 0 }), gate: "person" });
  change.host.approvedBy = ["alice"];
  await change.readAgain();
  expect(change.approvalLine()).toContain(m.settleApprovalDraftApproved());
  expect(change.buttons()).toContain(MERGE);
  expect(change.buttons()).not.toContain(WITHOUT);
  change.changed();
  await change.press(MERGE);
  expect(change.changed()).toEqual(["marked ready", "MERGED"]);
});

// A wait says what the app read: no approval given, or none it could read.
it.each([
  ["no one approved it", false, m.keptReviewProject()],
  ["its host did not say who approved it", true, m.keptReviewProjectUnread({ place: "GitHub" })],
])("Activity says why the merge waits: %s", async (_name, unread, line) => {
  const world = github({ required: 0 });
  const change = await offered({ make: unread ? unreadAtFirst(world) : world, gate: "person" });
  await change.press(SEND);
  await change.later();
  const waits = [m.keptReviewProject(), m.keptReviewProjectUnread({ place: "GitHub" })];
  expect(change.activity().filter((text) => waits.includes(text ?? ""))).toEqual([line]);
});

it("turning Merges need a review off lets a merge that waits for an approval go", async () => {
  const change = await offered({ make: gitlab(FREE_PLAN), gate: "person" });
  await change.press(SEND);
  await change.later();
  expect(change.host.merged).toBe(false);
  change.repos.configure(change.repoId, { reviewGate: false } as never);
  await change.later();
  expect(change.host.merged).toBe(true);
});

describe("what stays as it was", () => {
  it.each<[string, World]>([
    ["GitLab", { make: gitlab(ONE_REQUIRED), gate: "person" }],
    [
      "Bitbucket",
      {
        make: bitbucket({ reviewers: ["alice"], minimum: { approvals: 1, blocking: true } }),
        gate: "person",
      },
    ],
    ["GitHub", { make: github({ required: 1 }), gate: "person" }],
  ])(
    "an approval %s itself requires holds the merge, and no button here passes it",
    async (_name, world) => {
      const change = await offered(world);
      expect(change.buttons()).toContain(SEND);
      expect(change.buttons()).not.toContain(WITHOUT);
      change.changed();
      await change.press(SEND);
      expect(change.host).toMatchObject({ draft: false, merged: false });
      change.changed();
      change.host.approvedBy = ["alice"];
      await change.later();
      expect(change.changed()).toEqual(["MERGED"]);
    },
  );

  it.each<[string, World]>([
    ["GitLab", { make: gitlab(FREE_PLAN) }],
    ["Bitbucket", { make: bitbucket({ reviewers: ["alice"] }) }],
    ["GitHub", { make: github({ required: 0 }) }],
  ])("a project whose switch is off merges on the click: %s", async (_name, world) => {
    const change = await offered(world);
    expect(change.changed()).toEqual(["opened ready for review"]);
    expect(change.buttons()).toContain(MERGE);
    expect(change.buttons()).not.toContain(WITHOUT);
    await change.press(MERGE);
    expect(change.changed()).toEqual(["MERGED"]);
  });

  // The sign-in's own right to merge past a review keeps its plain button (INF-8780's answer).
  it("a GitHub administrator's click on the plain merge merges at once", async () => {
    const change = await offered({ make: github({ required: 0, admin: true }), gate: "person" });
    expect(change.buttons()).toContain(MERGE);
    expect(change.buttons()).not.toContain(WITHOUT);
    change.changed();
    await change.press(MERGE);
    expect(change.changed()).toEqual(["marked ready", "MERGED"]);
  });
});

/**
 * The rule as a bounded check: every host, one whose administrator may merge
 * past a review among them, every reading of who approved,
 * whether the request is still a draft, and every way a merge can be asked
 * for. The expected answer is worked out from the case alone.
 */
describe("no merge without an approval the app read, unless its button said so (bounded)", () => {
  const HOSTS = {
    GitLab: gitlab(FREE_PLAN),
    Bitbucket: bitbucket({ reviewers: ["alice"] }),
    GitHub: github({ required: 0 }),
    // An administrator's card promises the wait only while the app has not read that right.
    "GitHub, an administrator": unreadAtFirst(github({ required: 0, admin: true })),
    "GitHub, a review required and an administrator": unreadAtFirst(
      github({ required: 1, admin: true }),
    ),
  };
  const REVIEWS = {
    "no one": { approvedBy: [], changesBy: [] },
    "an approval": { approvedBy: ["alice"], changesBy: [] },
    "changes asked for": { approvedBy: [], changesBy: ["bo"] },
    "an approval and changes asked for": { approvedBy: ["alice"], changesBy: ["bo"] },
    "an approval the host does not list": {
      approvedBy: ["alice"],
      changesBy: [],
      reviewsUnread: true,
    },
  };
  /** Whether the app's own click has the draft to mark ready, or a person did it where it lives. */
  const STATES = ["a draft", "ready by hand"] as const;
  const ASKS = ["the click", "the button without", "the app by itself"] as const;
  const cases = Object.keys(HOSTS).flatMap((name) =>
    Object.keys(REVIEWS).flatMap((review) =>
      ASKS.flatMap((ask) => STATES.map((state) => [name, review, ask, state] as const)),
    ),
  );

  it.each(cases)("%s, %s, %s, %s", async (name, review, ask, state) => {
    const change = await offered({
      make: HOSTS[name as keyof typeof HOSTS],
      gate: "person",
      autonomy: ask === "the app by itself",
    });
    expect(change.host.merged).toBe(false);
    // Reviews come in between the card's reading and what asks for the merge.
    const given = { reviewsUnread: false, ...REVIEWS[review as keyof typeof REVIEWS] };
    Object.assign(change.host, given);
    if (state === "ready by hand") change.host.markReady();
    if (ask === "the click") await change.press(SEND);
    if (ask === "the button without") await change.press(WITHOUT);
    await change.later();
    expect(change.host.merged).toBe(
      ask === "the button without" ||
        (!given.reviewsUnread && given.approvedBy.length > 0 && given.changesBy.length === 0),
    );
  });
});
