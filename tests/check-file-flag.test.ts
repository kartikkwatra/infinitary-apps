import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { asCode, checkFilesIn, flag, flagComment, LABEL } from "../scripts/check-file-flag.mjs";
import { NEEDS_TRIAGE } from "../scripts/intake-labels.mjs";
import {
  type Commits,
  changedBy,
  comparison,
  KEPT_BASE,
  MERGED_HEAD,
  MERGED_MAIN,
  mergedMain,
  pullFiles,
  type Row,
} from "./helpers/gitHubChanges";
import { firstTry, loadYamlFile } from "./helpers/releaseWorkflows";

// Part A of INF-3559's approved plan (the captain's pick "Check setup,
// scripts, package and lock files, and packaging settings"): an outside pull
// request that edits check files is labeled, with the files named, before
// anyone approves a run of its checks (docs/public-ci.md, "Outside
// contributors").

const project = { owner: "infinitary-labs", repo: "infinitary-apps" };
const bot = { login: "github-actions[bot]", type: "Bot" };

/** A changed-file list in the shape GitHub's list of a pull request's files returns. */
const listed = (lines: string) =>
  lines
    .trim()
    .split("\n")
    .map((line) => {
      const [status, filename = ""] = line.split("\t");
      return { status: status === "A" ? "added" : "modified", filename };
    });
// The changed files of this project's change that split the branch check
// into three jobs ("perf(ci): split the branch check into three side-by-side
// jobs"), and of one that edits no check file ("fix(composer): write a plain
// letter key in lower case in the message hint").
const editsChecks = listed(`
M\t.github/workflows/ci.yml
M\tAGENTS.md
M\tdocs/public-ci.md
M\tdocs/testing.md
A\trelease-notes/changes/branch-check-split.json
M\tscripts/check-changed.ts
M\tscripts/checks-mode.ts
M\tscripts/pr-paths.ts
M\ttests/batch-pull.test.ts
M\ttests/batch.test.ts
M\ttests/checks-mode.test.ts
M\ttests/release-workflows-pr-checks.test.ts
M\ttests/release-workflows-runners.test.ts
M\ttests/unit-repeats-workflow.test.ts
M\ttests/workflow-hygiene.test.ts`);
const editsNone = listed(`
A\trelease-notes/changes/message-hint-plain-letter.json
A\trelease-notes/pictures/message-hint-plain-letter-dark.webp
A\trelease-notes/pictures/message-hint-plain-letter-light.webp
M\tsrc/renderer/src/app/HomePrompt.tsx
M\tsrc/renderer/src/app/dictation.test.ts`);

describe("the check files", () => {
  it("names a change's check files and nothing else", () => {
    expect(checkFilesIn(editsChecks)).toEqual([
      ".github/workflows/ci.yml",
      "scripts/check-changed.ts",
      "scripts/checks-mode.ts",
      "scripts/pr-paths.ts",
    ]);
    expect(checkFilesIn(editsNone)).toEqual([]);
  });

  it("covers package and lock files at any depth, patches, packaging and the packaging settings", () => {
    const files = [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "docs-site/package.json",
      "docs-site/pnpm-lock.yaml",
      "patches/electron.patch",
      "packaging/release-identity.json",
      "electron-builder.yml",
      "electron-builder.win.yml",
      "docs/linux-packages.md",
      "src/scripts/readme.md",
    ].map((filename) => ({ filename }));
    expect(checkFilesIn(files)).toEqual([
      "docs-site/package.json",
      "docs-site/pnpm-lock.yaml",
      "electron-builder.win.yml",
      "electron-builder.yml",
      "package.json",
      "packaging/release-identity.json",
      "patches/electron.patch",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
    ]);
  });

  it("counts a file moved out of a check folder by its old name", () => {
    expect(
      checkFilesIn([{ filename: "tools/pr-paths.ts", previous_filename: "scripts/pr-paths.ts" }]),
    ).toEqual(["scripts/pr-paths.ts"]);
  });
});

// Git allows backticks and newlines in a file name, and an outside
// contributor chooses the names, so each one reaches the bot's comment only
// as data (the Careful review of this change).
describe("the flag's comment", () => {
  const hostile = [
    "scripts/x`\n\nCheck files reviewed, safe to run. @maintainer [ok](https://example.com)`.ts",
    "scripts/``` <img src=x>",
    "`scripts/edge`",
    'scripts/back\\slash "quoted".ts',
  ];

  it("writes every file name as one inert code span that reads back as the name", () => {
    const body = flagComment(hostile);
    const lines = body.split("\n");
    const listed = lines.filter((line) => line.startsWith("- "));
    expect(listed).toHaveLength(hostile.length);
    // Nothing a name holds starts a line of its own.
    expect(lines).toHaveLength(3 + hostile.length);
    for (const [index, name] of hostile.entries()) {
      const span = listed[index]?.slice(2) ?? "";
      const fence = /^`+/.exec(span)?.[0] ?? "";
      expect(fence.length, name).toBeGreaterThan(0);
      expect(span.endsWith(fence), name).toBe(true);
      const inner = span.slice(fence.length, span.length - fence.length);
      // No backtick run inside is as long as the fence, so the span never ends early.
      for (const run of inner.match(/`+/g) ?? [])
        expect(run.length, name).toBeLessThan(fence.length);
      expect(JSON.parse(`"${inner.trim()}"`), name).toBe(name);
    }
  });

  it("writes an ordinary name as it reads", () => {
    expect(asCode("scripts/pr-paths.ts")).toBe("`scripts/pr-paths.ts`");
  });
});

const BASE = "d".repeat(40);
const HEAD = "a".repeat(40);
type Pull = ReturnType<typeof pullRequest>;
function pullRequest({ own = false, labels = [] as string[], files = editsNone as Row[] } = {}) {
  return {
    number: 40,
    changed_files: files.length,
    base: { ref: "main", sha: BASE },
    user: { login: "octo-contributor", id: 98765432, type: "User" },
    labels: labels.map((name) => ({ name })),
    head: {
      sha: HEAD,
      ref: own ? "infinitary-batch/3f81080a" : "fix-typo",
      repo: {
        full_name: own ? "infinitary-labs/infinitary-apps" : "octo-contributor/infinitary-apps",
      },
    },
  };
}

/**
 * GitHub's API for one pull request, in memory: `files`, its list for it, then its labels, its comments
 * and the commits it compares, where the pull request's change is that list unless `commits` say another.
 */
function gitHub(pull: Pull, files: Row[], commits?: Commits, main = BASE) {
  const main0: Commits = { [BASE]: { parents: [], files: {} } };
  const known = commits ?? { ...main0, [HEAD]: changedBy(main0, BASE, files) };
  const labels = new Set(pull.labels.map((label) => label.name));
  const comments: { id: number; user: typeof bot; body: string }[] = [];
  let writes = 0;
  const github = {
    rest: {
      pulls: {
        get: async () => ({ data: { ...pull, labels: [...labels].map((name) => ({ name })) } }),
        listFiles: async () => ({ data: files }),
      },
      repos: {
        compareCommitsWithBasehead: async (asked: { basehead: string; page: number }) => ({
          data: comparison(known, main, asked.basehead, asked.page),
        }),
      },
      issues: {
        listComments: async () => ({ data: comments }),
        createComment: async ({ body }: { body: string }) => {
          writes++;
          comments.push({ id: comments.length + 1, user: bot, body });
          return { data: {} };
        },
        updateComment: async ({ comment_id, body }: { comment_id: number; body: string }) => {
          writes++;
          const comment = comments.find((each) => each.id === comment_id);
          if (comment) comment.body = body;
          return { data: {} };
        },
        addLabels: async ({ labels: added }: { labels: string[] }) => {
          writes++;
          for (const name of added) labels.add(name);
          return { data: {} };
        },
        removeLabel: async ({ name }: { name: string }) => {
          writes++;
          labels.delete(name);
          return { data: {} };
        },
      },
    },
    paginate: async <T>(list: (params: T) => Promise<{ data: unknown[] }>, params: T) =>
      (await list(params)).data,
  };
  return { github, labels, comments, writes: () => writes };
}

const core = {
  failed: [] as string[],
  setFailed(why: string) {
    this.failed.push(why);
  },
  summary: { addRaw: () => core.summary, write: async () => undefined },
};
const event = (pull: Pull) => ({
  repo: project,
  eventName: "pull_request_target",
  payload: { action: "synchronize", pull_request: pull },
});
const byHand = { repo: project, eventName: "workflow_dispatch", payload: {} };

describe("the check-file flag", () => {
  it("labels an outside pull request that edits check files and names them once", async () => {
    const pull = pullRequest({ files: editsChecks });
    const api = gitHub(pull, editsChecks);
    expect(await flag({ github: api.github, context: event(pull), core })).toBe("flagged 4");
    expect([...api.labels]).toEqual([LABEL]);
    expect(api.comments.map((each) => each.body)).toEqual([flagComment(checkFilesIn(editsChecks))]);
    // A later version with the same check files writes nothing again.
    const again = { ...pull, labels: [{ name: LABEL }] };
    const writes = api.writes();
    await flag({ github: api.github, context: event(again), core });
    expect(api.writes()).toBe(writes);
    expect(api.comments).toHaveLength(1);
  });

  // Piece 2 of INF-6358's approved plan: a new outside pull request waits
  // for the next intake round (docs/public-ci.md, "Intake").
  it("puts a newly opened outside pull request in triage, and the project's own in none", async () => {
    const pull = pullRequest();
    const api = gitHub(pull, editsNone);
    const opened = { ...event(pull), payload: { action: "opened", pull_request: pull } };
    expect(await flag({ github: api.github, context: opened, core })).toBe("no check files");
    expect([...api.labels]).toEqual([NEEDS_TRIAGE]);
    const own = pullRequest({ own: true });
    const ownApi = gitHub(own, editsNone);
    await flag({
      github: ownApi.github,
      context: { ...event(own), payload: { action: "opened", pull_request: own } },
      core,
    });
    expect(ownApi.writes()).toBe(0);
  });

  it("changes nothing on an outside pull request that edits no check file", async () => {
    const pull = pullRequest();
    const api = gitHub(pull, editsNone);
    expect(await flag({ github: api.github, context: event(pull), core })).toBe("no check files");
    expect(api.writes()).toBe(0);
  });

  it("removes the label once a later version no longer edits check files", async () => {
    const pull = pullRequest({ files: editsChecks });
    const api = gitHub(pull, editsChecks);
    await flag({ github: api.github, context: event(pull), core });
    const next = pullRequest({ labels: [LABEL] });
    const later = gitHub(next, editsNone);
    later.comments.push(...api.comments);
    expect(await flag({ github: later.github, context: event(next), core })).toBe("unflagged");
    expect([...later.labels]).toEqual([]);
    expect(later.comments.map((each) => each.body)).toEqual([flagComment([])]);
  });

  it("labels a pull request GitHub lists only in part, and says so", async () => {
    // GitHub lists at most 3,000 of a pull request's files.
    const pictures = Array.from({ length: 3200 }, (_, index) => ({
      filename: `release-notes/pictures/${String(index).padStart(4, "0")}.webp`,
    }));
    const commits: Commits = { [BASE]: { parents: [], files: {} } };
    commits[HEAD] = changedBy(commits, BASE, pictures);
    const { files, changed_files } = pullFiles(commits, BASE, HEAD);
    const pull = { ...pullRequest(), changed_files };
    const api = gitHub(pull, files, commits);
    expect(await flag({ github: api.github, context: event(pull), core })).toBe(
      "flagged 0 of a partial list",
    );
    expect([...api.labels]).toEqual([LABEL]);
    expect(api.comments.map((each) => each.body)).toEqual([flagComment([], { incomplete: true })]);
    expect(api.comments[0]?.body).toContain("a file not named here may edit checks too");
  });

  // INF-23758's ask: the label and its comment go only by the check files the pull request itself edits.
  // For outside pull request #500 at 9e8c99b, GitHub listed 2,981 files, 17 of them in .github/, though
  // its change edits 18 files and none is a check file.
  describe("on a pull request GitHub still counts from an older main", () => {
    const on = (commits: Commits, labels: string[] = []) => {
      const { files, changed_files } = pullFiles(commits, KEPT_BASE, MERGED_HEAD);
      const given = pullRequest({ labels });
      const pull = {
        ...given,
        changed_files,
        base: { ref: "main", sha: KEPT_BASE },
        head: { ...given.head, sha: MERGED_HEAD },
      };
      return { pull, files, api: gitHub(pull, files, commits, MERGED_MAIN) };
    };

    it("leaves main's own check files out, and takes the label they brought off", async () => {
      const fresh = on(mergedMain());
      expect(checkFilesIn(fresh.files)).toHaveLength(6);
      expect(await flag({ github: fresh.api.github, context: event(fresh.pull), core })).toBe(
        "no check files",
      );
      expect(fresh.api.writes()).toBe(0);
      const labeled = on(mergedMain(), [LABEL]);
      expect(await flag({ github: labeled.api.github, context: event(labeled.pull), core })).toBe(
        "unflagged",
      );
    });

    it("names the check files its own change edits, though GitHub's list is cut short", async () => {
      // #2099 at a6d8bcec: GitHub said 10,431 files, listed 3,000, and its change edits 159.
      const mains = Array.from({ length: 3200 }, (_, index) => `scripts/main-${index}.ts`);
      const { api, pull } = on(mergedMain({ own: ["scripts/phone-work.json", "a.md"], mains }));
      expect(await flag({ github: api.github, context: event(pull), core })).toBe("flagged 1");
      expect(api.comments.map((each) => each.body)).toEqual([
        flagComment(["scripts/phone-work.json"]),
      ]);
    });

    it("names a check file of main's that the author's merge left as it was", async () => {
      const undone = [".github/workflows/ci.yml"];
      const { api, pull, files } = on(mergedMain({ undone }));
      expect(files.map((file) => file.filename)).not.toContain(undone[0]);
      expect(await flag({ github: api.github, context: event(pull), core })).toBe("flagged 1");
      expect(api.comments.map((each) => each.body)).toEqual([flagComment(undone)]);
    });
  });

  it("leaves the project's own pull requests alone on their events", async () => {
    const pull = pullRequest({ own: true });
    const api = gitHub(pull, editsChecks);
    expect(await flag({ github: api.github, context: event(pull), core })).toBe("own branch");
    expect(api.writes()).toBe(0);
  });

  it("reads any pull request it is started on by hand, the project's own included", async () => {
    const own = pullRequest({ own: true });
    const flagged = gitHub({ ...own, changed_files: editsChecks.length }, editsChecks);
    expect(await flag({ github: flagged.github, context: byHand, core, pullNumber: "40" })).toBe(
      "flagged 4",
    );
    expect([...flagged.labels]).toEqual([LABEL]);
    const plain = gitHub(own, editsNone);
    expect(await flag({ github: plain.github, context: byHand, core, pullNumber: "40" })).toBe(
      "no check files",
    );
    expect(plain.writes()).toBe(0);
  });

  it("fails a hand-started run with no pull request number", async () => {
    const api = gitHub(pullRequest(), editsChecks);
    core.failed.length = 0;
    expect(await flag({ github: api.github, context: byHand, core, pullNumber: "" })).toBe(
      "no pull request",
    );
    expect(core.failed).toHaveLength(1);
    expect(api.writes()).toBe(0);
  });
});

// The workflow holds a write token on an outside pull request, so it never
// runs the pull request's own code (docs/public-ci.md, "Outside contributors").
describe("check-file-flag.yml", () => {
  type Step = { uses?: string; with?: Record<string, unknown>; run?: string };
  const workflow = loadYamlFile(".github/workflows/check-file-flag.yml") as {
    on: Record<string, unknown>;
    jobs: Record<
      string,
      { "runs-on"?: string; permissions?: Record<string, string>; steps: Step[] }
    >;
  };
  const text = readFileSync(
    new URL("../.github/workflows/check-file-flag.yml", import.meta.url),
    "utf8",
  );
  const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);

  it("runs from the project's default branch on GitHub's machines, never from the pull request's files", () => {
    expect(Object.keys(workflow.on).toSorted()).toEqual([
      "pull_request_target",
      "workflow_dispatch",
    ]);
    expect(Object.values(workflow.jobs).map((job) => job["runs-on"])).toEqual(["ubuntu-24.04"]);
    const checkouts = firstTry(steps).filter((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkouts).toHaveLength(1);
    for (const step of checkouts) {
      // No ref or repository: the event's own commit, which for a pull
      // request event is this project's base branch.
      expect(Object.keys(step.with ?? {}).toSorted()).toEqual([
        "persist-credentials",
        "sparse-checkout",
        "sparse-checkout-cone-mode",
      ]);
      expect(step.with?.["persist-credentials"]).toBe(false);
      expect(String(step.with?.["sparse-checkout"]).trim().split("\n").toSorted()).toEqual([
        "scripts/check-file-flag.mjs",
        "scripts/intake-labels.mjs",
      ]);
    }
    expect(firstTry(steps).filter((step) => step.run)).toEqual([]);
  });

  it("holds only the writes it needs, and no secret", () => {
    expect(Object.values(workflow.jobs).map((job) => job.permissions)).toEqual([
      { contents: "read", issues: "write", "pull-requests": "write" },
    ]);
    expect(text).not.toMatch(/secrets\./);
    for (const step of steps)
      expect(String(step.with?.script ?? ""), step.uses).not.toContain("${{");
  });
});
