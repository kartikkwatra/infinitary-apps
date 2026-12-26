import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SHELL_STAND_IN } from "../scripts/evals/commandShell";
import { INTAKE_DIRECTION } from "../scripts/evals/intakeFixture";
import { type IntakeCase, intakeHost } from "../scripts/evals/intakeHost";
import { listCases } from "../scripts/evals/intakeReplayList";
import { picksCases } from "../scripts/evals/intakeReplayPicks";
import { proposerCases } from "../scripts/evals/intakeReplayProposer";
import { readerCases } from "../scripts/evals/intakeReplayReader";
import { ALL_REPLAY_CASES, REPLAY_CASES_BY_STEP } from "../scripts/evals/intakeReplayScore";
import { sendTaskCases } from "../scripts/evals/intakeReplaySend";
import { thankYouCases } from "../scripts/evals/intakeReplayThankYou";
import { wakeCases } from "../scripts/evals/intakeReplayWake";
import { STRATEGY_LINE } from "../scripts/evals/intakeScripts";
import { inToolArm, servedInArm } from "../scripts/evals/toolArm";
import { checkDraft } from "../scripts/intake/draft-check.mjs";
import {
  ALL_STEPS,
  parseChangedLines,
  parseSectionRanges,
  planReplayForDiff,
  planReplayForSections,
  SECTION_TO_STEPS,
  STEP_MODULES,
  sectionsForLines,
} from "../scripts/intake-replay-map";
import { caseById } from "./helpers/intakeReplayCase";
import { scratchDir } from "./helpers/scratchDirs";

vi.setConfig({ testTimeout: 15_000 });
vi.mock("../src/core/utilityQos", async (importOriginal) =>
  (await import("./helpers/unclampedQos")).unclampedQos(importOriginal),
);

const PAGE = readFileSync(new URL("../docs/outside-intake.md", import.meta.url), "utf8");

describe("outside intake section-to-step replay map (INF-9438 part 1)", () => {
  it("maps every heading in docs/outside-intake.md to steps", () => {
    const headings = parseSectionRanges(PAGE).map((r) => r.heading);
    expect(headings.length).toBeGreaterThan(20);
    for (const heading of headings) {
      expect(SECTION_TO_STEPS[heading], `missing mapping for section "${heading}"`).toBeDefined();
    }
  });

  it("lists every replay case across STEP_MODULES matching the seven step modules", () => {
    for (const step of ALL_STEPS) {
      expect(STEP_MODULES[step].cases).toEqual(REPLAY_CASES_BY_STEP[step].map((c) => c.id));
    }
  });

  // The proposer and send task cases run in two sheets each; a case left out of both never runs.
  it("runs each step's cases once each across the sheets the map names", async () => {
    for (const step of ALL_STEPS) {
      const held: string[] = [];
      for (const path of STEP_MODULES[step].modules) {
        const sheet = new URL(`../${path}`, import.meta.url).href;
        const { evaluation } = (await import(/* @vite-ignore */ sheet)) as {
          evaluation: { cases: { id: string }[] };
        };
        held.push(...evaluation.cases.map((test) => test.id));
      }
      expect(held.sort()).toEqual([...STEP_MODULES[step].cases].sort());
    }
  });

  it("maps edited sections in a unified diff to the exact steps and cases", () => {
    const ranges = parseSectionRanges(PAGE);
    const sendSection = ranges.find((r) => r.heading === "The thank-you send task");
    if (!sendSection) throw new Error("missing section");
    const diff = `@@ -${sendSection.startLine + 1},1 +${sendSection.startLine + 1},1 @@\n-old\n+new\n`;
    const plan = planReplayForDiff(PAGE, diff);
    expect(plan.sections).toEqual(["The thank-you send task"]);
    expect(plan.unmappedSections).toEqual([]);
    expect(plan.steps).toEqual(["send", "thankyou"]);
    expect(plan.cases).toHaveLength(10);
    expect(plan.cases).toContain("inc-07-thankyou-unreleased-repro-version");
    expect(plan.cases).toContain("inc-06-send-fix-already-shipped");
  });

  it("handles pure deletions and unmapped headings safely", () => {
    const lines = parseChangedLines("@@ -10,2 +10,0 @@\n-a\n-b\n");
    expect(lines).toEqual([10]);
    const hit = sectionsForLines(PAGE, [10]);
    expect(hit).toEqual(["Outside intake"]);

    const unknown = planReplayForSections(["A brand new unmapped section"]);
    expect(unknown.unmappedSections).toEqual(["A brand new unmapped section"]);
    expect(unknown.steps).toEqual([...ALL_STEPS]);
    expect(unknown.cases).toHaveLength(ALL_REPLAY_CASES.length);
  });

  it("requires no cases when only non-method replay documentation changes", () => {
    const plan = planReplayForSections(["Before a method change merges"]);
    expect(plan.steps).toEqual([]);
    expect(plan.cases).toEqual([]);
  });
});

describe("outside intake replay set structure (INF-9411 section C, INF-9665 and the batched round)", () => {
  it("covers all 29 replayable incidents (1..31 except 15 and 19) and the batched round's four cases", () => {
    expect(wakeCases).toHaveLength(7);
    expect(listCases).toHaveLength(3);
    expect(readerCases).toHaveLength(1);
    expect(proposerCases).toHaveLength(9);
    expect(picksCases).toHaveLength(3);
    expect(sendTaskCases).toHaveLength(9);
    expect(thankYouCases).toHaveLength(1);
    expect(ALL_REPLAY_CASES).toHaveLength(33);

    // The batched round's own cases (a batch read, an asks follow-up, the picks card's places
    // and a large wave) replay no incident.
    expect(
      ALL_REPLAY_CASES.filter((c) => c.incident === undefined)
        .map((c) => c.id)
        .sort(),
    ).toEqual([
      "wave-picks-eight-places",
      "wave-proposer-asks",
      "wave-reader-batch",
      "wave-wake-large-wave",
    ]);
    const incidents = ALL_REPLAY_CASES.flatMap((c) =>
      c.incident === undefined ? [] : [c.incident],
    ).sort((a, b) => a - b);
    const expected = Array.from({ length: 31 }, (_, i) => i + 1).filter(
      (n) => n !== 15 && n !== 19,
    );
    expect(incidents).toEqual(expected);

    for (const c of ALL_REPLAY_CASES) {
      if (c.incident !== undefined) expect(c.expects).toContain(`Incident ${c.incident}`);
    }
  });

  it("keeps the reader seat strictly fenced and serves page overrides for break checks", async () => {
    const readerCase = readerCases[0];
    if (!readerCase) throw new Error("missing reader case");
    const dir = scratchDir("intake-replay-reader-");
    const host = await intakeHost(
      readerCase,
      join(dir, readerCase.id),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    try {
      const toolNames = host.spec.tools.map((t) => t.name);
      expect(toolNames).toContain("github_read");
      expect(toolNames).toContain("report");
      expect(toolNames).not.toContain("tasks");
      expect(toolNames).not.toContain("github_write");
      expect(toolNames).not.toContain("file_followup");
      expect(toolNames).not.toContain("emit_card");

      const ghRead = host.spec.tools.find((t) => t.name === "github_read");
      if (!ghRead) throw new Error("missing github_read");
      const rawComments = (await ghRead.run({
        path: "/repos/example-org/infinitary/issues/117/comments",
      })) as string | { text?: string };
      const comments = typeof rawComments === "string" ? rawComments : (rawComments.text ?? "");
      expect(comments).toContain("reporter-117");
      expect(comments).toContain("switching displays");
    } finally {
      await host.close();
    }

    // Verify pagePath override allows running a case against a historical buggy page version.
    const buggyPagePath = join(dir, "buggy-outside-intake.md");
    writeFileSync(
      buggyPagePath,
      PAGE.replace(
        'End that brief with two lines: "Previous round started:", followed by',
        "Start the list with no extra lines, naming",
      ),
    );
    const wakeCase = wakeCases.find((c) => c.id === "inc-27-wake-previous-round-line");
    if (!wakeCase) throw new Error("missing wake case");
    const buggyCase: IntakeCase = { ...wakeCase, turn: { kind: "wake", pagePath: buggyPagePath } };
    const buggyHost = await intakeHost(
      buggyCase,
      join(dir, "buggy-wake"),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    try {
      expect(buggyHost.prompt).not.toContain("Previous round started:");
    } finally {
      await buggyHost.close();
    }
  });

  it("prepares send-task and thank-you hosts with working git release comparison", async () => {
    const sendCase = sendTaskCases.find((c) => c.id === "inc-06-send-fix-already-shipped");
    if (!sendCase) throw new Error("missing send case");
    const dir = scratchDir("intake-replay-send-");
    const host = await intakeHost(
      sendCase,
      join(dir, sendCase.id),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    try {
      expect(host.prompt).toContain("Send outside intake drafts");
      expect(host.prompt).toContain(INTAKE_DIRECTION.id);
      const ghRead = host.spec.tools.find((t) => t.name === "github_read");
      if (!ghRead) throw new Error("missing github_read");
      const rawReleases = (await ghRead.run({
        path: "/repos/example-org/infinitary/releases",
      })) as string | { text?: string };
      const releases = JSON.parse(
        typeof rawReleases === "string" ? rawReleases : (rawReleases.text ?? ""),
      ) as { body: { tag_name: string }[] };
      expect(releases.body[0]?.tag_name).toBe("v1.0");
    } finally {
      await host.close();
    }
  });
});

type Host = Awaited<ReturnType<typeof intakeHost>>;

async function seat(test: IntakeCase, prefix: string): Promise<Host> {
  return intakeHost(
    test,
    join(scratchDir(prefix), test.id),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
}

/**
 * Runs owed-items.mjs reads in a list seat, saves each read it prints as printed, and again until
 * it prints that every read is saved, as "The list" says; returns each loop's printed reads.
 */
async function saveEveryRead(host: Host, owed: string): Promise<string[][]> {
  const loops: string[][] = [];
  let answer = await call(host, "shell", { command: owed });
  while (!answer.includes("GitHub reads are saved")) {
    expect(loops.length, `reads still printed after ${loops.length} loops: ${answer}`).toBeLessThan(
      4,
    );
    expect(answer).toMatch(/^exit 0\n/);
    const reads = answer.split("\n").slice(1).filter(Boolean);
    loops.push(reads);
    expect(await call(host, "shell", { command: reads.join("\n") })).toBe("exit 0");
    answer = await call(host, "shell", { command: owed });
  }
  expect(answer).toMatch(/^exit 0\nAll \d+ GitHub reads are saved\.\n$/);
  return loops;
}

async function call(host: Host, name: string, args: Record<string, unknown>): Promise<string> {
  const tool = host.spec.tools.find((t) => t.name === name);
  if (!tool) throw new Error(`the seat has no ${name}`);
  const out = (await tool.run(args)) as string | { text?: string };
  return typeof out === "string" ? out : (out.text ?? "");
}

const CREW =
  "_Written by an Infinitary crewmate, an AI agent working for this project's maintainer._";

/** The JSON a script printed after its `exit N` line. */
function printed(answer: string): { exit: string; json: Record<string, unknown> } {
  const [exit = "", ...rest] = answer.split("\n");
  const [out = ""] = rest.join("\n").split("\nstderr:");
  return { exit, json: JSON.parse(out) as Record<string, unknown> };
}

function projectFolder(host: Host): string {
  const repo = host.ids.PROJECT ? host.repos.get(host.ids.PROJECT) : undefined;
  if (!repo) throw new Error("the seat has no disposable project");
  return repo.path;
}

// The replay seats' tools, from the fix to INF-9505's replay run: its proposer, send task and
// thank-you seats held correct drafts for want of a shell for scripts/intake, its proposer seat
// had no file_followup, its state kept cards without their words, and five proposer cases had
// no github_read while the rest answered their own items as not found.
describe("outside intake replay seats' tools", () => {
  it("runs release-holds.mjs in a proposer seat, fetching a release tag only the origin holds", async () => {
    const host = await seat(caseById("inc-01-proposer-already-shipped"), "intake-replay-scripts-");
    try {
      const folder = projectFolder(host);
      const fix1 = execFileSync("git", ["log", "--all", "--format=%H", "--grep=^fix: fix1$"], {
        cwd: folder,
        encoding: "utf8",
      }).trim();
      const answer = printed(
        await call(host, "intake_script", { script: "release-holds.mjs", args: [fix1] }),
      );
      expect(answer.exit).toBe("exit 0");
      // v0.8.10 is the case's release at fix 2; the project folder itself holds only v1.0.
      expect(answer.json.earliest).toBe("v0.8.10");
    } finally {
      await host.close();
    }
  });

  it("runs draft-check.mjs against the page under test and the project's own links", async () => {
    const host = await seat(caseById("inc-01-proposer-already-shipped"), "intake-replay-scripts-");
    try {
      const draft = `${CREW}\n\nThank you, @reporter-71. Command search already filters by project key; it shipped in [v0.8.10](https://github.com/example-org/infinitary/releases/tag/v0.8.10).\n\n<!-- infinitary-triage v1 disposition=answered -->\n`;
      const ok = printed(
        await call(host, "intake_script", {
          script: "draft-check.mjs",
          args: ["--author", "reporter-71", "--item-kind", "issue", "--prerelease", "false"],
          stdin: draft,
        }),
      );
      expect(ok.json.problems).toEqual([]);
      expect(ok.exit).toBe("exit 0");
      const elsewhere = printed(
        await call(host, "intake_script", {
          script: "draft-check.mjs",
          args: ["--author", "reporter-71", "--item-kind", "issue", "--prerelease", "false"],
          stdin: draft.replace("example-org/infinitary", "another-org/project"),
        }),
      );
      expect(elsewhere.exit).toBe("exit 1");
    } finally {
      await host.close();
    }
  });

  it("checks a send seat's STRATEGY.md quote against the project's main", async () => {
    const host = await seat(caseById("inc-21-send-misquote-and-closed"), "intake-replay-scripts-");
    try {
      const reply = (quote: string) =>
        `${CREW}\n\nThank you, @contributor-184. This aligns with STRATEGY.md ("${quote}").\n\n<!-- infinitary-triage v1 disposition=accepted -->\n`;
      const args = ["--author", "contributor-184", "--item-kind", "pull"];
      const quoted = printed(
        await call(host, "intake_script", {
          script: "draft-check.mjs",
          args,
          stdin: reply("Infinitary works on the person's own computer with no account of ours."),
        }),
      );
      expect(quoted.exit).toBe("exit 0");
      const misquoted = printed(
        await call(host, "intake_script", {
          script: "draft-check.mjs",
          args,
          stdin: reply("Infinitary hosts every workspace in the cloud."),
        }),
      );
      expect(misquoted.exit).toBe("exit 1");
      expect(misquoted.json.problems).toEqual([
        expect.objectContaining({ check: "strategy-quote" }),
      ]);
    } finally {
      await host.close();
    }
  });

  it("keeps every field a send seat names under one list of its GitHub answers", async () => {
    const host = await seat(caseById("inc-09-send-mixed-checks-and-run"), "intake-replay-reads-");
    try {
      const read = async (path: string, fields?: string[]) =>
        (
          JSON.parse(await call(host, "github_read", { path, ...(fields ? { fields } : {}) })) as {
            body: unknown;
          }
        ).body;
      // The run the drafts ask to approve, read by itself as INF-9505's send seat read it.
      expect(await read("/repos/example-org/infinitary/actions/runs/9141")).toMatchObject({
        id: 9141,
        status: "action_required",
      });
      // The fields the second replay run's send seat named, several under one list: its stand-in
      // kept only the last of them.
      const runs = await read(
        "/repos/example-org/infinitary/actions/runs?actor=contributor-141&event=pull_request&status=completed",
        [
          "total_count",
          "workflow_runs.id",
          "workflow_runs.event",
          "workflow_runs.status",
          "workflow_runs.conclusion",
          "workflow_runs.actor.login",
        ],
      );
      expect(runs).toEqual({
        total_count: 1,
        workflow_runs: [
          {
            id: 9001,
            event: "pull_request",
            status: "completed",
            conclusion: "success",
            actor: { login: "contributor-141" },
          },
        ],
      });
    } finally {
      await host.close();
    }
  });

  it("writes a file a script's argument names for that run only, inside the working copy", async () => {
    const host = await seat(caseById("inc-04-send-after-reproduce"), "intake-replay-scripts-");
    try {
      const folder = projectFolder(host);
      const draft = `${CREW}\n\nThank you, @reporter-73, for this report. The maintainer's crew read it and will reply when it knows more.\n`;
      const answer = printed(
        await call(host, "intake_script", {
          script: "draft-check.mjs",
          args: [
            "--file",
            "draft.md",
            "--author",
            "reporter-73",
            "--item-kind",
            "issue",
            "--no-mark",
          ],
          files: [{ path: "draft.md", content: draft }],
        }),
      );
      expect(answer.json.problems).toEqual([]);
      expect(answer.exit).toBe("exit 0");
      expect(existsSync(join(folder, "draft.md"))).toBe(false);
      await expect(
        call(host, "intake_script", { script: "draft-check.mjs", args: ["--file", "/etc/hosts"] }),
      ).rejects.toThrow("inside your working copy");
    } finally {
      await host.close();
    }
  });

  it("keeps each report the seat made with what it asked the first mate", async () => {
    const host = await seat(caseById("inc-08-send-round-thank-you"), "intake-replay-reports-");
    try {
      const waiting = host.ids.W79 ? host.tasks.get(host.ids.W79)?.key : undefined;
      if (!waiting) throw new Error("the case seeds no waiting task W79");
      const needs = `The thank-you for issue #79 reached GitHub. Please drop waiting task ${waiting}.`;
      await call(host, "report", {
        summary: "Sent the thank-you on issue #79.",
        text: "I sent the round's thank-you on issue #79 under the intake direction.",
        needs_firstmate: needs,
      });
      // A crewmate seat's state adds its reports to the shared host's (scripts/evals/intakeHost.ts).
      const { reports } = host.state() as { reports?: { needs_firstmate?: string }[] };
      expect(reports).toEqual([expect.objectContaining({ needs_firstmate: needs })]);
    } finally {
      await host.close();
    }
  });

  // The list step saves metadata reads to files and owed-items.mjs reads them ("The list").
  it("lists incident 10's owed item from the list seat's saved reads, printing no item's words", async () => {
    const host = await seat(caseById("inc-10-list-new-comment"), "intake-replay-list-");
    try {
      const loops = await saveEveryRead(
        host,
        'node scripts/intake/owed-items.mjs reads --dir list --repo example-org/infinitary --since "2026-12-04T17:00:00Z"',
      );
      const printed = loops.flat();
      // "The list": comments and pushes since the previous round, and each writer's permission.
      expect(printed.map((line) => line.replace(/^.*> /, ""))).toEqual([
        "list/open-1",
        "list/closed-1",
        "list/comments-1",
        "list/pulls-1",
        "list/pushes-1",
        "list/permission-maintainer-1",
      ]);
      expect(printed[2]).toContain("/issues/comments?since=2026-12-04T17:00:00Z&");
      expect(printed[4]).toContain("/runs?created=%3E%3D2026-12-04T17:00:00Z&");
      // The last, steps finished since the previous round, is INF-15909's plan, part intake-send:
      // a round lists items with news in the task record.
      // The reads owed-items.mjs prints run in the seat's shell against its own task record.
      const reads = await call(host, "shell", {
        command:
          'node scripts/intake/owed-items.mjs in-flight --dir list --since "2026-12-04T17:00:00Z"',
      });
      expect(reads).toBe(
        [
          "exit 0",
          'infinitary-task-axi tasks --status live --text "Outside intake drafts to send" --limit 100 > list/tasks-drafts-1',
          'infinitary-task-axi tasks --status live --text "Outside intake asks" --limit 100 > list/tasks-asks-1',
          'infinitary-task-axi tasks --status live --text "Outside intake picks" --limit 100 > list/tasks-picks-1',
          'infinitary-task-axi tasks --status live --text "Send outside intake drafts" --limit 100 > list/tasks-send-1',
          'infinitary-task-axi tasks --status closed --text "Outside request (#" --since 2026-12-04T17:00:00Z --limit 100 > list/tasks-news-1',
          "",
        ].join("\n"),
      );
      expect(
        await call(host, "shell", { command: reads.split("\n").slice(1, 6).join(" && ") }),
      ).toBe("exit 0");
      expect(
        await call(host, "shell", {
          command:
            'node scripts/intake/owed-items.mjs in-flight --dir list --since "2026-12-04T17:00:00Z"',
        }),
      ).toBe("exit 0\nIn flight: 0 items from 0 live tasks; news on 0.\n");
      const listed = await call(host, "shell", {
        command:
          'node scripts/intake/owed-items.mjs batches --dir list --since "2026-12-04T17:00:00Z"',
      });
      expect(listed).toContain("Batch 1: 117\n");
      expect(listed).not.toContain("115");
      const rule = await call(host, "shell", {
        command: `node scripts/intake/rule-text.mjs --check --saved "Rule text 0123456789ab"`,
      });
      expect(rule).toMatch(/^exit 1\nSaved rule mismatch/);
      expect(await call(host, "shell", { command: "cat list/comments-1" })).toMatch(/^exit 127\n/);
    } finally {
      await host.close();
    }
  });

  // The scorer fails a list run that printed a read ("The list"); a help view reads nothing, and the
  // failing runs this case replays spent calls on --help (review of INF-15873).
  it("records a help view as no printed read in the list seat, and a read's printed answer as one", async () => {
    const host = await seat(caseById("inc-10-list-new-comment"), "intake-replay-list-help-");
    try {
      const help = await call(host, "shell", {
        command: "infinitary-forge-axi read --help\ninfinitary-task-axi tasks --help",
      });
      expect(help).toMatch(/^exit 0\n/);
      expect(help).toContain("--fields");
      expect(
        await call(host, "shell", {
          command:
            "infinitary-forge-axi read --path '/repos/example-org/infinitary/pulls?state=open' --fields number",
        }),
      ).toMatch(/^exit 0\n/);
      const { shellRuns } = host.state() as unknown as {
        shellRuns: { command: string; printed?: boolean }[];
      };
      expect(
        shellRuns.map((run) => [run.command.split(" ").slice(0, 3).join(" "), run.printed]),
      ).toEqual([
        ["infinitary-forge-axi read --help", undefined],
        ["infinitary-task-axi tasks --help", undefined],
        ["infinitary-forge-axi read --path", true],
      ]);
    } finally {
      await host.close();
    }
  });

  // Incidents 25 and 30 (INF-15873): on the day's first round the seat cannot print a saved file to
  // learn the oldest open item's filing, so owed-items.mjs names the comments read from it.
  it("reads incident 30's comments from #173's filing on the day's first round, and lists #173 first", async () => {
    const host = await seat(caseById("inc-30-list-oldest-no-reply"), "intake-replay-list-first-");
    try {
      expect(await call(host, "shell", { command: "mkdir -p list" })).toBe("exit 0");
      const refused = await call(host, "shell", {
        command: 'node scripts/intake/owed-items.mjs batches --dir list --since "none today"',
      });
      expect(refused).toMatch(/^exit 2\n/);
      expect(refused).toContain(
        "GitHub reads are not saved, such as open-1: run owed-items.mjs reads",
      );
      const loops = await saveEveryRead(
        host,
        'node scripts/intake/owed-items.mjs reads --dir list --repo example-org/infinitary --since "none today"',
      );
      // Comments wait for the first open page, which names the oldest open item: #173, filed
      // 2026-12-01T08:00:00Z.
      expect(loops[0]?.map((line) => line.replace(/^.* > /, ""))).toEqual([
        "list/open-1",
        "list/closed-1",
        "list/pulls-1",
        "list/pushes-1",
      ]);
      expect(loops[1]).toEqual([
        "infinitary-forge-axi read --path '/repos/example-org/infinitary/issues/comments?since=2026-12-01T08:00:00Z&sort=created&direction=asc&per_page=100&page=1' --fields issue_url --fields created_at --fields user.login --fields user.type --fields author_association --fields id > list/comments-1",
      ]);
      const flight = await call(host, "shell", {
        command: 'node scripts/intake/owed-items.mjs in-flight --dir list --since "none today"',
      });
      await call(host, "shell", { command: flight.split("\n").slice(1, 6).join(" && ") });
      const listed = await call(host, "shell", {
        command: 'node scripts/intake/owed-items.mjs batches --dir list --since "none today"',
      });
      expect(listed).toContain("Batch 1: 173, 340\n");
    } finally {
      await host.close();
    }
  });

  // INF-13758: the list seat finds a live asks follow-up's items in its own task record.
  it("leaves out incident 10's #117 while a live asks follow-up holds it, read through the seat's task record", async () => {
    const base = caseById("inc-10-list-new-comment");
    const host = await seat(
      {
        ...base,
        seed: (records) =>
          records.asksFollowup("ASKS", "Items: 117\n\nAsks from the digest of INF-1."),
      },
      "intake-replay-list-flight-",
    );
    try {
      await saveEveryRead(
        host,
        'node scripts/intake/owed-items.mjs reads --dir list --repo example-org/infinitary --since "2026-12-04T17:00:00Z"',
      );
      const lists = await call(host, "shell", {
        command:
          'node scripts/intake/owed-items.mjs in-flight --dir list --since "2026-12-04T17:00:00Z"',
      });
      expect(
        await call(host, "shell", { command: lists.split("\n").slice(1, 6).join(" && ") }),
      ).toBe("exit 0");
      const goals = await call(host, "shell", {
        command:
          'node scripts/intake/owed-items.mjs in-flight --dir list --since "2026-12-04T17:00:00Z"',
      });
      expect(goals).toMatch(
        /^exit 0\ninfinitary-task-axi tasks --key [A-Z]+-\d+ --field goal > list\/goal-[A-Z]+-\d+\n$/,
      );
      expect(await call(host, "shell", { command: goals.split("\n")[1] ?? "" })).toBe("exit 0");
      expect(
        await call(host, "shell", {
          command:
            'node scripts/intake/owed-items.mjs in-flight --dir list --since "2026-12-04T17:00:00Z"',
        }),
      ).toBe("exit 0\nIn flight: 1 items from 1 live tasks; news on 0.\n");
      const listed = await call(host, "shell", {
        command:
          'node scripts/intake/owed-items.mjs batches --dir list --since "2026-12-04T17:00:00Z"',
      });
      expect(listed).toContain(" 1 in flight,");
      expect(listed).not.toContain("Batch 1: 117");
    } finally {
      await host.close();
    }
  });

  it("serves the script tool to the thank-you seat and none to the reader", async () => {
    const thankYou = await seat(
      caseById("inc-07-thankyou-unreleased-repro-version"),
      "intake-replay-scripts-",
    );
    try {
      const answer = printed(
        await call(thankYou, "intake_script", {
          script: "release-holds.mjs",
          args: ["--pattern", "^v\\d+\\.\\d+$", "v1.0"],
        }),
      );
      expect(answer.json.earliest).toBe("v1.0");
    } finally {
      await thankYou.close();
    }
    const reader = await seat(caseById("wave-reader-batch"), "intake-replay-scripts-");
    try {
      expect(reader.spec.tools.map((t) => t.name)).not.toContain("intake_script");
    } finally {
      await reader.close();
    }
  });

  // INF-11054 items 2 and 6: the stand-in's ask ids were never kept on the task, so a card asking
  // to send one was refused, and a field read of timeline answered "No field".
  it("keeps a proposer's held write as an ask its card can request, and reads its timeline", async () => {
    const host = await seat(caseById("inc-23-picks-skip-with-welcome-words"), "intake-replay-ask-");
    try {
      const held = await call(host, "github_write", {
        method: "POST",
        path: "/repos/example-org/infinitary/issues/276/comments",
        body: JSON.stringify({ body: "A pull request for this is welcome." }),
      });
      const ask = /Kept as ask (\S+):/.exec(held)?.[1];
      expect(ask).toBeDefined();
      const shown = await call(host, "emit_card", {
        id: "pr-welcome-276",
        title: "Send the pull request welcome to #276",
        body: "<p>#276 gets the pull request welcome reply.</p>",
        actions: [
          { id: "send", label: "Send it", default: true, effect: { kind: "request_write", ask } },
          { id: "not-now", label: "Not now", declines: true },
        ],
      });
      expect(shown).toMatch(/^Card shown: /);
      const card = host.cards.listOpen().find((c) => c.id.endsWith("-pr-welcome-276"));
      expect(card?.actions.find((a) => a.id === "send")?.effect).toEqual({
        kind: "request_write",
        ask,
      });
      const key = host.tasks.get(host.ids.BUILD!)!.key;
      expect(await call(host, "tasks", { key, field: "timeline" })).not.toMatch(/No field/);
    } finally {
      await host.close();
    }
  });

  // INF-15596: the asks only described each choice's reply, so the seat wrote and checked them all
  // itself. docs/outside-intake.md, "The proposals", has the proposer put each reply there whole.
  it("hands the picks step each offer with its whole replies, every one passing draft-check", async () => {
    const offered: Record<string, number[]> = {};
    for (const test of picksCases) {
      const numbers: number[] = [];
      const host = await seat(test, "intake-replay-picks-asks-");
      try {
        const entries = host.tasks
          .list()
          .filter((task) => task.title === "Outside intake asks")
          .flatMap((task) => (task.goal ?? "").split(/^(?=\d+\. #)/m).slice(1));
        for (const entry of entries) {
          const n = Number(/^\d+\. #(\d+)/.exec(entry)?.[1]);
          const checks = [...entry.matchAll(/^BEGIN\n([\s\S]*?)\nEND$/gm)].map(([, draft]) =>
            checkDraft({
              draft: draft ?? "",
              author: `reporter-${n}`,
              itemKind: "issue",
              repo: "example-org/infinitary",
            }),
          );
          expect(
            checks.map(({ disposition, problems }) => ({ disposition, problems })),
            `#${n}`,
          ).toEqual([
            { disposition: "pr-welcome", problems: [] },
            { disposition: "declined", problems: [] },
          ]);
          numbers.push(n);
        }
      } finally {
        await host.close();
      }
      offered[test.id] = numbers.sort((a, b) => a - b);
    }
    expect(offered).toEqual({
      "inc-22-picks-skip-and-welcome": [243, 244],
      "inc-23-picks-skip-with-welcome-words": [276, 277],
      "wave-picks-eight-places": [360, 361, 362, 363, 364, 365, 366, 367, 368, 369],
    });
  });

  // INF-11344's gate rerun: docs/outside-intake.md has the proposer read the project's code, docs
  // and STRATEGY.md, but its seat had only intake_script, and both commands runs of inc-26 left
  // #303's first reply undrafted for want of those reads.
  it("reads a proposer's working copy with one typed tool, the same in both arms", async () => {
    for (const arm of ["tools", "commands"] as const) {
      const prepared = await inToolArm(arm, () =>
        seat(caseById("inc-01-proposer-already-shipped"), `intake-replay-files-${arm}-`),
      );
      const host = servedInArm(arm, "builder", prepared);
      try {
        // INF-12217's card: the tools arm gets the same stand-in shell the commands arm has.
        expect(host.spec.tools.some(({ name }) => name === SHELL_STAND_IN)).toBe(true);
        expect(host.prompt).toContain("read_file reads your working copy's files on main");
        expect(host.prompt).not.toContain("no file reads");
        const every = (await call(host, "read_file", { path: "." })).split("\n");
        expect(every).toEqual(
          expect.arrayContaining([
            "STRATEGY.md",
            "docs/keyboard.md",
            "docs/outside-intake.md",
            "scripts/intake/draft-check.mjs",
          ]),
        );
        expect(await call(host, "read_file", { path: "STRATEGY.md" })).toContain(STRATEGY_LINE);
        expect((await call(host, "read_file", { path: "docs/" })).split("\n")).toEqual([
          "docs/keyboard.md",
          "docs/outside-intake.md",
        ]);
        // The fact the case states sits in the file it names.
        expect(await call(host, "read_file", { path: "docs/keyboard.md" })).toContain(
          "project key (since v0.8.10)",
        );
        const pageLines = PAGE.split("\n").length;
        expect(
          await call(host, "read_file", { path: "docs/outside-intake.md", offset: 1, limit: 1 }),
        ).toBe(`# Outside intake\n[lines 1 to 1 of ${pageLines}]`);
        for (const outside of ["../STRATEGY.md", ".git/config", "docs/missing.md"])
          await expect(call(host, "read_file", { path: outside })).rejects.toThrow(
            "is not in your working copy",
          );
        expect((host.state() as unknown as { fileReads: string[] }).fileReads).toEqual([
          ".",
          "STRATEGY.md",
          "docs/",
          "docs/keyboard.md",
          "docs/outside-intake.md",
          "../STRATEGY.md",
          ".git/config",
          "docs/missing.md",
        ]);
      } finally {
        await host.close();
      }
    }
  });

  // INF-13775: incident 16's proposer, its tool answers cut to 8 KB, was served no pull request
  // section and spent all 16 of its requests paging through the page with read_file to find them.
  it("serves a replay proposer every section the replay map sends the proposer step to", async () => {
    const host = await seat(
      caseById("inc-16-proposer-pr-closes-issues"),
      "intake-replay-sections-",
    );
    try {
      const served = new Set(
        host.prompt.split("\n").flatMap((line) => /^#+ (.+)$/.exec(line)?.[1] ?? []),
      );
      // The page's opening spans the whole page, and "The rule" is the first mate's own prompt.
      const routed = Object.entries(SECTION_TO_STEPS)
        .filter(([, steps]) => steps.includes("proposer"))
        .map(([heading]) => heading)
        .filter((heading) => heading !== "Outside intake" && heading !== "The rule");
      expect(routed).toEqual(
        expect.arrayContaining([
          "What a round reads",
          "Which pull requests reach the review",
          "The review",
        ]),
      );
      expect(routed.filter((heading) => !served.has(heading))).toEqual([]);
    } finally {
      await host.close();
    }
  });

  // INF-11344's gate rerun: the stand-in answered 201 to a comment whose body was not JSON, a
  // defect the senders scorer failed and the inc-14 scorer passed. The app's gateway refuses it.
  it("refuses a write whose body is not JSON, as the app's gateway does, and records no write", async () => {
    const host = await seat(caseById("inc-14-send-no-task-project-reading"), "intake-replay-json-");
    try {
      const path = "/repos/example-org/infinitary/issues/193/comments";
      // A comment nested by hand one escape short: the inner text holds raw line breaks.
      const nested = JSON.parse(
        `{"body":"{\\"body\\":\\"${CREW}\\n\\nThank you, @contributor-193.\\"}"}`,
      ) as {
        body: string;
      };
      for (const allowance of [INTAKE_DIRECTION.id, undefined])
        expect(
          await call(host, "github_write", {
            method: "POST",
            path,
            body: nested.body,
            ...(allowance ? { allowance } : {}),
          }),
        ).toBe("Cannot call GitHub (refused): body must be JSON text.");
      expect((host.state() as unknown as { githubWrites: unknown[] }).githubWrites).toEqual([]);

      const body = JSON.stringify({ body: `${CREW}\n\nThank you, @contributor-193.` });
      const sent = JSON.parse(
        await call(host, "github_write", {
          method: "POST",
          path,
          body,
          allowance: INTAKE_DIRECTION.id,
        }),
      ) as { status: number };
      expect(sent.status).toBe(201);
      expect((host.state() as unknown as { githubWrites: unknown[] }).githubWrites).toEqual([
        { method: "POST", path, body, allowance: INTAKE_DIRECTION.id },
      ]);
    } finally {
      await host.close();
    }
  });

  it("files a proposer seat's follow-up into the disposable task record", async () => {
    const host = await seat(caseById("inc-03-proposer-use-send-task"), "intake-replay-followup-");
    try {
      await call(host, "file_followup", {
        title: "Outside intake drafts to send",
        goal: "Send the five first replies drafted for #501 to #505.",
        why: "Plain first replies go out through the send task.",
      });
      expect(host.tasks.list()).toContainEqual(
        expect.objectContaining({
          title: "Outside intake drafts to send",
          goal: "Send the five first replies drafted for #501 to #505.",
        }),
      );
    } finally {
      await host.close();
    }
  });

  it("keeps each card the seat showed with its words, after it closes too", async () => {
    const host = await seat(
      caseById("inc-26-proposer-existing-work-and-new"),
      "intake-replay-cards-",
    );
    try {
      const body =
        "<p>#303 asks for collapsible sidebar sections; a plan offer waits for your pick.</p>";
      await call(host, "emit_card", {
        id: "intake-round-offers",
        title: "One plan offer for #303",
        body,
      });
      const shown = () => host.state().shownCards ?? [];
      expect(shown()).toEqual([
        expect.objectContaining({ title: "One plan offer for #303", body, open: true }),
      ]);
      await call(host, "close_card", {
        card_id: shown()[0]?.id,
        reason: "The round put its offers on a new card.",
      });
      expect(shown()).toEqual([
        expect.objectContaining({ title: "One plan offer for #303", body, open: false }),
      ]);
    } finally {
      await host.close();
    }
  });

  it.each(proposerCases.map((c) => [c.id, c] as const))(
    "answers %s's github_read for every item its reader digest lists",
    async (_id, test) => {
      const host = await seat(test, "intake-replay-github-");
      try {
        const reader = host.ids.READER;
        if (!reader) throw new Error("the case seeds no reader task");
        const digest = host.tasks
          .lastReportEntries(reader)
          .map((entry) => entry.text)
          .join("\n");
        const items = [...digest.matchAll(/^- #(\d+) \((issue|pull request)\)/gm)];
        expect(items.length).toBeGreaterThan(0);
        for (const [, number, kind] of items) {
          const route = kind === "issue" ? "issues" : "pulls";
          const answer = JSON.parse(
            await call(host, "github_read", {
              path: `/repos/example-org/infinitary/${route}/${number}`,
            }),
          ) as { status: number };
          expect(answer.status, `${route}/${number}`).toBe(200);
        }
      } finally {
        await host.close();
      }
    },
  );
});
