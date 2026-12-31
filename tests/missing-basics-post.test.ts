/**
 * The comment that asks for missing basics, the silence timer beside it, and an author's way back
 * (docs/outside-intake.md, "Missing basics"). The intent is INF-20364's approved plan, part 1: "a
 * second run on the same version posts nothing", "only its post job holds a write", "a draft its
 * author left for 14 days gets the same reminder and close; the reminder links the request; an
 * author's reply reopens a pull request the timer closed, or says to open a new one if GitHub
 * refuses". That these hold in every order of events is tests/missing-basics.bounded.test.ts's.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  basicsPulls,
  type Finding,
  type Missing,
  MOST_COMMENTS,
  postBasics,
  readFindings,
} from "../scripts/intake/basics-post.mjs";
import { writeDiscordMark } from "../scripts/intake/discord-mark.mjs";
import { handBackMark } from "../scripts/intake/outside.mjs";
import { SETTING_FILE } from "../scripts/intake/sending.mjs";
import { FROM_DISCORD } from "../scripts/intake-labels.mjs";
import { applyMark } from "../scripts/triage-mark.mjs";
import { tick } from "../scripts/waiting-on-author.mjs";
import { firstTry, loadYamlFile, workflowValue } from "./helpers/releaseWorkflows";
import { scriptsReached } from "./helpers/scriptsReached";
import {
  AUTHOR,
  BOT,
  CREWMATE_LINE,
  commentUrl,
  FILER,
  MAINTAINER,
  NUMBER,
  TurnWorld,
} from "./helpers/turnWorld";

const DAY = 24 * 60;
const repo = { owner: "infinitary-labs", repo: "infinitary-apps" };
const mark = (disposition: string) =>
  `${CREWMATE_LINE}\n\nRead.\n\n<!-- infinitary-triage v1 disposition=${disposition} -->`;
const conflict: Missing = { conflict: { files: ["src/core/a.ts"] } };

function log() {
  const kept = { said: [] as string[], failed: [] as string[] };
  const core = {
    info: (text: string) => void kept.said.push(text),
    setFailed: (why: string) => void kept.failed.push(why),
    summary: { addRaw: (text: string) => void kept.said.push(text), write: async () => undefined },
  };
  return { ...kept, core };
}
/** The author or a maintainer comments, and the triage-mark workflow runs on it. */
const says = async (world: TurnWorld, who: typeof AUTHOR, body: string) => {
  world.tick();
  const context = world.commentEvent(world.comment(who, body));
  return applyMark({ github: world.client(), context, core: log().core });
};
async function accepted() {
  const world = new TurnWorld("pull");
  await says(world, MAINTAINER, mark("accepted"));
  world.tick();
  return world;
}
function post(
  world: TurnWorld,
  missing: Missing,
  more: Partial<Parameters<typeof postBasics>[0]> = {},
) {
  const finding: Finding = { number: NUMBER, head: world.head.sha, askable: true, missing };
  return postBasics({
    github: world.client(),
    context: { repo },
    core: log().core,
    findings: [finding],
    crewmateLine: CREWMATE_LINE,
    now: () => Date.parse(world.now),
    pause: async () => undefined,
    ...more,
  });
}
/** The pull request as the reading job hands it to the check of git. */
const listed = async (world: TurnWorld) => {
  const { pulls } = await basicsPulls({
    github: world.client(),
    context: { repo },
    core: log().core,
    crewmateLine: CREWMATE_LINE,
    now: () => Date.parse(world.now),
  });
  expect(pulls).toHaveLength(1);
  return pulls[0]!;
};
const STRANGER = { login: "passer-by", id: 5, type: "User" };
const silence = (world: TurnWorld, days: number) => {
  world.tick(days * DAY);
  return tick({
    github: world.client(),
    context: { repo },
    core: log().core,
    now: () => new Date(world.now),
  });
};
const byGitHub = (world: TurnWorld) =>
  world.comments.filter(({ user }) => user === BOT).map(({ body }) => body);

describe("asking for missing basics", () => {
  it("posts one comment on a version and hands the turn to its author, and a second run posts nothing", async () => {
    const world = await accepted();
    expect(await post(world, conflict)).toEqual({
      asked: [NUMBER],
      passedOver: [],
      failed: [],
      left: 0,
    });
    expect([...world.labels].toSorted()).toEqual(["accepted", "waiting on author"]);
    world.tick();
    expect(await post(world, conflict)).toMatchObject({
      asked: [],
      passedOver: [{ number: NUMBER, why: "this version was already asked about or given back" }],
    });
    expect(byGitHub(world)).toHaveLength(1);
  });

  it("asks only to bring main in when a conflict is all that is left", async () => {
    const world = await accepted();
    await post(world, conflict);
    const [body] = byGitHub(world);
    expect(body).toContain(
      "**Bring `main` in.** This version conflicts with it in `src/core/a.ts`.",
    );
    expect(body!.match(/^\d+\. /gm)).toEqual(["1. "]);
  });

  it("says that it leaves the author's newest words to a maintainer", async () => {
    const world = await accepted();
    await says(world, AUTHOR, "Should this also cover the menu?");
    world.tick();
    await post(world, conflict);
    expect(byGitHub(world)[0]).toContain("This does not answer your newest comment");
  });

  it("asks once about a commit's account, and no more once the author answered", async () => {
    const world = await accepted();
    const unlinked: Missing = { commits: { shas: ["c".repeat(40)] } };
    await post(world, unlinked);
    await says(world, AUTHOR, "Please keep them unlinked.");
    world.tick();
    world.push("success");
    world.tick();
    expect(await post(world, unlinked)).toMatchObject({
      asked: [],
      passedOver: [{ why: "nothing is missing" }],
    });
  });

  // The first run asked seven accepted pull requests to split, six of them past the limit by lines a
  // review of this project had asked for.
  it("asks for no split once a review asked an accepted pull request for changes", async () => {
    const large: Missing = { size: { lines: 2_266 } };
    const grown = async (...before: string[]) => {
      const world = new TurnWorld("pull");
      for (const disposition of before) await says(world, MAINTAINER, mark(disposition));
      world.tick();
      world.push("success");
      world.tick();
      return world;
    };
    const reviewed = await grown("accepted", "changes-requested");
    expect(await listed(reviewed)).toMatchObject({ sizeSettled: true });
    expect(await post(reviewed, large)).toMatchObject({
      asked: [],
      passedOver: [{ why: "nothing is missing" }],
    });
    await post(reviewed, { ...large, ...conflict });
    expect(byGitHub(reviewed)[0]).toContain("Only one thing keeps version");
    expect(byGitHub(reviewed)[0]).not.toContain("Split it");

    // A request from before it was accepted let nothing in, and neither does the script's own.
    const early = await grown("changes-requested", "accepted");
    expect(await listed(early)).toMatchObject({ sizeSettled: false });
    expect(await post(early, large)).toMatchObject({ asked: [NUMBER] });
    const scripted = await accepted();
    await post(scripted, conflict);
    scripted.tick();
    scripted.push("success");
    expect(await listed(scripted)).toMatchObject({ sizeSettled: false });
  });

  describe("on a version whose run card waits", () => {
    const handBack = (sha: string) =>
      [
        CREWMATE_LINE,
        "",
        `A review of version \`${sha.slice(0, 7)}\` is done, and nothing waits on you.`,
        "",
        handBackMark(sha),
        "<!-- infinitary-triage v1 disposition=accepted -->",
      ].join("\n");

    it("asks for nothing, and asks again on the author's next version", async () => {
      const world = await accepted();
      await says(world, MAINTAINER, handBack(world.head.sha));
      world.tick();
      expect(await listed(world)).toMatchObject({ reviewable: false, askable: false });
      expect(await post(world, conflict)).toMatchObject({
        asked: [],
        passedOver: [{ why: "this version was already asked about or given back" }],
      });
      expect(world.labels.has("waiting on author")).toBe(false);
      world.push("success");
      world.tick();
      expect(await listed(world)).toMatchObject({ reviewable: true, askable: true });
      expect(await post(world, conflict)).toMatchObject({ asked: [NUMBER] });
    });

    it("no longer waits on the author where the script had asked first", async () => {
      const world = await accepted();
      await post(world, conflict);
      expect(world.labels.has("waiting on author")).toBe(true);
      await says(world, MAINTAINER, handBack(world.head.sha));
      expect([...world.labels]).toEqual(["accepted"]);
    });

    it("takes the line from nobody who cannot write, and from no quote of it", async () => {
      const world = await accepted();
      await says(world, STRANGER, handBack(world.head.sha));
      await says(world, AUTHOR, handBack(world.head.sha));
      const quoted = handBack(world.head.sha).replace(/^<!-- infinitary-hand/m, "> $&");
      await says(world, MAINTAINER, quoted);
      world.tick();
      expect(await listed(world)).toMatchObject({ reviewable: true, askable: true });
      expect(await post(world, conflict)).toMatchObject({ asked: [NUMBER] });
    });

    it("is a review's to read again once the maintainer asked for changes and its author answered", async () => {
      const world = await accepted();
      await says(world, MAINTAINER, handBack(world.head.sha));
      await says(world, MAINTAINER, mark("changes-requested"));
      expect(world.labels.has("waiting on author")).toBe(true);
      await says(world, AUTHOR, "The old wait is needed on Windows.");
      expect(await listed(world)).toMatchObject({ reviewable: true });
    });
  });

  it("writes nothing in a run that only shows, or while main's setting is off", async () => {
    const world = await accepted();
    const shown = log();
    expect(await post(world, conflict, { dryRun: true, core: shown.core })).toMatchObject({
      asked: [NUMBER],
    });
    expect(shown.said.join("\n")).toContain("**Bring `main` in.**");

    const github = world.client();
    const setting = readFileSync(new URL(`../${SETTING_FILE}`, import.meta.url), "utf8");
    const off = setting.replace("GITHUB_ASKS_BASICS = true", "GITHUB_ASKS_BASICS = false");
    expect(off).not.toBe(setting);
    github.rest.repos.getContent = async () => ({
      data: { content: Buffer.from(off).toString("base64") },
    });
    expect(await post(world, conflict, { github })).toMatchObject({
      asked: [],
      passedOver: [{ why: "the setting is off" }],
    });
    expect(byGitHub(world)).toEqual([]);
    expect(world.labels.has("waiting on author")).toBe(false);
  });

  it("stops at the most comments a run writes, and at GitHub's refusal, leaving the rest to the next run", async () => {
    const world = await accepted();
    const rows = Array.from({ length: MOST_COMMENTS + 2 }, () => ({
      number: NUMBER,
      head: world.head.sha,
      askable: true,
      missing: conflict,
    }));
    // Written comments never reach the item, so each row reads as a version not yet asked.
    const github = world.client();
    github.rest.issues.createComment = async ({ body }) => ({
      data: { id: 1, user: BOT, body: body!, created_at: world.now, edits: [] },
    });
    github.rest.issues.addLabels = async () => ({ data: {} });
    expect(await post(world, conflict, { github, findings: rows })).toMatchObject({
      left: 2,
      failed: [],
    });

    let tries = 0;
    github.rest.issues.createComment = async () => {
      tries++;
      throw Object.assign(new Error("You have exceeded a secondary rate limit"), { status: 403 });
    };
    const refused = log();
    expect(
      await post(world, conflict, { github, findings: rows, core: refused.core }),
    ).toMatchObject({
      asked: [],
      failed: [NUMBER],
      left: MOST_COMMENTS + 1,
    });
    expect(tries).toBe(1);
    expect(refused.failed).toHaveLength(1);
  });
});

describe("the versions a review can read next", () => {
  it("are listed with what only GitHub knows of them", async () => {
    const world = await accepted();
    world.unlinked = [world.head.sha];
    expect(await listed(world)).toEqual({
      number: NUMBER,
      head: world.head.sha,
      lines: 10,
      unlinked: [world.head.sha],
      maintainerEdits: true,
      forkOwner: "User",
      commitsSettled: false,
      sizeSettled: false,
      reviewable: true,
      askable: true,
    });
  });

  // The review of this change: the list left out a version whose author had settled its commits, so
  // it was neither asked about nor listed.
  it("hold one whose author answered about its commits' account, as the comment does", async () => {
    const world = await accepted();
    await post(world, { commits: { shas: [world.head.sha] } });
    expect(await listed(world)).toMatchObject({ commitsSettled: false, reviewable: false });
    await says(world, AUTHOR, "Please keep them unlinked.");
    world.tick();
    world.push("success");
    expect(await listed(world)).toMatchObject({ commitsSettled: true, reviewable: true });
  });

  // The review of this change: a version a maintainer approved was listed, and no test held an approval.
  it("leave out a version a maintainer approved, which is not asked about either", async () => {
    const world = await accepted();
    world.approvedBy(STRANGER);
    expect(await listed(world)).toMatchObject({ reviewable: true, askable: true });
    world.approvedBy(MAINTAINER);
    expect(await listed(world)).toMatchObject({ reviewable: false, askable: false });
    expect(await post(world, conflict)).toMatchObject({
      asked: [],
      passedOver: [{ why: "a maintainer approved this version, so they bring main in" }],
    });
    // An approval says nothing of a version its author pushed after it.
    world.tick();
    world.push("success");
    expect(await listed(world)).toMatchObject({ reviewable: true, askable: true });
    expect(await post(world, conflict)).toMatchObject({ asked: [NUMBER] });
  });
});

describe("the findings the job that writes takes", () => {
  const row = { number: 7, head: "a".repeat(40), askable: true, missing: conflict };
  const read = (more: Record<string, unknown>) =>
    readFindings(JSON.stringify({ pulls: [{ ...row, ...more }] }));

  it("are the shapes the reading job writes", () => {
    const missing: Missing = {
      conflict: { files: ["a.ts"] },
      size: { lines: 2_101 },
      releaseNote: { problems: [] },
      languages: { problems: ["cs lacks attach.paste"] },
      commits: { shas: ["b".repeat(40)] },
      maintainerEdits: { organization: false },
    };
    expect(read({ missing })).toEqual([{ ...row, missing }]);
  });

  it.each([
    ["a number that is text", { number: "7" }],
    ["a head that is no commit", { head: "main" }],
    ["a kind it does not know", { missing: { close: { files: ["a"] } } }],
    ["a kind every object has", { missing: { constructor: { files: ["a"] } } }],
    ["files that are no list", { missing: { conflict: { files: "a.ts" } } }],
    ["a commit that is no commit", { missing: { commits: { shas: ["$(id)"] } } }],
  ])("refuses %s", (_, more) => {
    expect(() => read(more)).toThrow("a row of another shape");
  });
});

describe("the silence timer", () => {
  it("links the request in its reminder, closes 14 days later, and labels what it closed", async () => {
    const world = await accepted();
    await post(world, conflict);
    const request = world.comments.at(-1)!;
    expect(await silence(world, 13)).toMatchObject({ reminded: [], closed: [] });
    expect(await silence(world, 1)).toMatchObject({ reminded: [NUMBER] });
    expect(byGitHub(world).at(-1)).toContain(`[this request](${commentUrl(request.id)})`);
    expect(await silence(world, 14)).toMatchObject({ closed: [NUMBER] });
    expect(world.state).toBe("closed");
    expect([...world.labels].toSorted()).toEqual([
      "accepted",
      "closed by timer",
      "waiting on author",
    ]);
    expect(byGitHub(world).at(-1)).toContain(
      "a maintainer may finish it in the meantime, with the credit yours",
    );
  });

  it("reminds and closes a draft its author left, though it never got a request", async () => {
    const world = new TurnWorld("pull");
    world.tick();
    world.draftedBy(AUTHOR, true);
    expect(await silence(world, 13)).toMatchObject({ reminded: [] });
    expect(await silence(world, 1)).toMatchObject({ reminded: [NUMBER] });
    expect(byGitHub(world).at(-1)).toContain("has been a draft with no news from you for 14 days");
    expect(await silence(world, 14)).toMatchObject({ closed: [NUMBER] });
  });

  // INF-20737's approved plan, part 3: a Discord person's issue waits on them like any other, and no
  // comment mentions the maintainer's account that filed it.
  it("links the request on an issue filed from Discord, and counts only the words carried over as its author's", async () => {
    const markOf = (thread: string, message: string) =>
      writeDiscordMark({ thread, message, matter: 1 });
    const thread = "1452000000000000001";
    const world = new TurnWorld("issue");
    world.author = FILER;
    world.body = `The board stays empty.\n\n${markOf(thread, thread)}`;
    world.labels.add(FROM_DISCORD);
    await says(world, FILER, mark("needs-info"));
    const request = world.comments.at(-1)!;
    // Neither the crew's own next words nor another thread's are an answer.
    await says(world, FILER, "The crew is still looking.");
    await says(
      world,
      FILER,
      `Mine too.\n\n${markOf("1452000000000000002", "1452000000000000003")}`,
    );
    expect(await silence(world, 14)).toMatchObject({ reminded: [NUMBER], passed: [] });
    expect(byGitHub(world).at(-1)).toContain(`[this request](${commentUrl(request.id)})`);

    world.tick(13 * DAY);
    const answer = `It happens after every update.\n\n${markOf(thread, "1452000000000000004")}`;
    expect(await says(world, FILER, answer)).toBe("author replied");
    expect(await silence(world, 28)).toMatchObject({ reminded: [], closed: [] });

    await says(world, FILER, mark("needs-info"));
    expect(await silence(world, 14)).toMatchObject({ reminded: [NUMBER] });
    expect(await silence(world, 14)).toMatchObject({ closed: [NUMBER] });
    expect(byGitHub(world).at(-1)).toContain("write in the Discord thread");
    expect(byGitHub(world)).toHaveLength(3);
    expect(byGitHub(world).join("\n")).not.toContain("@");
  });

  it("gives a version that passed its review back to the maintainers instead of closing it over a conflict", async () => {
    const world = await accepted();
    await says(
      world,
      MAINTAINER,
      `${CREWMATE_LINE}\n\n<!-- infinitary-review-pass v1 sha=${world.head.sha} -->`,
    );
    world.tick();
    await post(world, conflict);
    expect(await silence(world, 14)).toMatchObject({ reminded: [], handedBack: [NUMBER] });
    expect(world.labels.has("waiting on author")).toBe(false);
    expect(await silence(world, 60)).toMatchObject({ reminded: [], closed: [], handedBack: [] });
  });

  it("gives back a version a maintainer approved, and reminds the author of one a stranger did", async () => {
    const approvedBy = async (by: typeof AUTHOR) => {
      const world = await accepted();
      await post(world, conflict);
      world.approvedBy(by);
      return silence(world, 14);
    };
    expect(await approvedBy(MAINTAINER)).toMatchObject({ reminded: [], handedBack: [NUMBER] });
    expect(await approvedBy(STRANGER)).toMatchObject({ reminded: [NUMBER], handedBack: [] });
  });
});

describe("an author's reply on a pull request the timer closed", () => {
  async function closed() {
    const world = await accepted();
    await post(world, conflict);
    await silence(world, 14);
    await silence(world, 14);
    expect(world.state).toBe("closed");
    return world;
  }

  it("opens it again and puts it back in line", async () => {
    const world = await closed();
    expect(await says(world, AUTHOR, "I am back.")).toBe("opened again");
    expect(world.state).toBe("open");
    expect([...world.labels].toSorted()).toEqual(["accepted", "needs triage"]);
  });

  it("asks for a new pull request once where GitHub cannot open it again", async () => {
    const world = await closed();
    world.reopens = false;
    const before = byGitHub(world).length;
    await says(world, AUTHOR, "I am back.");
    await says(world, AUTHOR, "Hello?");
    expect(world.state).toBe("closed");
    expect(byGitHub(world).slice(before)).toEqual([
      expect.stringContaining(`open a new pull request that links #${NUMBER}`),
    ]);
  });

  it("stays closed for anyone else's reply, and once a maintainer closed or answered it", async () => {
    const world = await closed();
    await says(world, STRANGER, "Any news?");
    expect(world.state).toBe("closed");

    world.closedBy = MAINTAINER;
    await says(world, AUTHOR, "I am back.");
    expect(world.state).toBe("closed");

    const answered = await closed();
    await says(answered, MAINTAINER, mark("declined"));
    await says(answered, AUTHOR, "I am back.");
    expect(answered.state).toBe("closed");
  });
});

describe("missing-basics.yml", () => {
  type Step = {
    id?: string;
    uses?: string;
    if?: string;
    run?: string;
    with?: Record<string, unknown>;
  };
  const workflow = loadYamlFile(".github/workflows/missing-basics.yml") as {
    permissions: Record<string, string>;
    jobs: Record<
      string,
      { "runs-on": string; if?: string; permissions: Record<string, string>; steps: Step[] }
    >;
  };
  const { read, post: writer } = workflow.jobs;

  it("writes in its post job alone, on main alone, from this project's own scripts", () => {
    expect(Object.keys(workflow.jobs)).toEqual(["read", "post"]);
    const writes = (permissions: Record<string, string>) =>
      Object.entries(permissions).flatMap(([name, may]) => (may === "write" ? [name] : []));
    expect(writes(workflow.permissions)).toEqual([]);
    expect(writes(read!.permissions)).toEqual([]);
    expect(writes(writer!.permissions)).toEqual(["issues", "pull-requests"]);
    const runs = (ref: string, dry_run?: boolean) =>
      Boolean(workflowValue(writer!.if!, { github: { ref }, inputs: { dry_run } }));
    expect(runs("refs/heads/main")).toBe(true);
    expect(runs("refs/heads/main", false)).toBe(true);
    expect(runs("refs/heads/main", true)).toBe(false);
    expect(runs("refs/heads/inf/a-branch", false)).toBe(false);
    for (const job of [read!, writer!]) {
      expect(job["runs-on"]).toBe("ubuntu-24.04");
      const checkouts = firstTry(job.steps).filter((step) =>
        step.uses?.startsWith("actions/checkout@"),
      );
      expect(checkouts).toHaveLength(1);
      expect(checkouts[0]!.with).toMatchObject({ "persist-credentials": false });
      expect(checkouts[0]!.with).not.toHaveProperty("ref");
      expect(checkouts[0]!.with).not.toHaveProperty("repository");
      for (const step of job.steps) expect(String(step.with?.script ?? "")).not.toContain("${{");
    }
    // Nothing is installed: the one command is the project's own reader.
    expect(
      [read!, writer!].flatMap((job) => firstTry(job.steps).flatMap((step) => step.run ?? [])),
    ).toEqual([
      'node scripts/intake/basics.ts --pulls "$RUNNER_TEMP/pulls.json" --out "$RUNNER_TEMP/basics.json"',
    ]);
  });

  it("checks out every file its post job reads", () => {
    const listed = String(writer!.steps[0]?.with?.["sparse-checkout"]).trim().split("\n");
    // scripts/intake/draft-check.mjs reads the crew's line from the page.
    expect(listed.toSorted()).toEqual(
      ["docs/outside-intake.md", ...scriptsReached("scripts/intake/basics-post.mjs")].toSorted(),
    );
  });
});
