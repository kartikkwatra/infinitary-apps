import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fixBranch, makeSource, readSource, runLane } from "../scripts/android-fix-source.ts";
import { haveCommit } from "../scripts/phone-order.ts";
import { jobStarts, loadYamlFile, workflowString } from "./helpers/releaseWorkflows";

// The approved plan for how an Android build reaches everyone (docs/android/release-steps.md, "Build the fix on the
// build people have"): a crashed build's replacement is that build plus named fixes already on main, and holds no
// change that is neither in the starting build nor on main; a fix that does not apply cleanly stops there.
// Five times the slowest measured run of real git, 1.02 s (docs/test-cohorts.md, "Budgets").
vi.setConfig({ testTimeout: 10_000 });

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const HOME = "android/app/src/main/kotlin/Home.kt";
const JOIN = "android/app/src/main/kotlin/Join.kt";
const CARD = "android/app/src/main/kotlin/Card.kt";

function project() {
  const cwd = mkdtempSync(join(tmpdir(), "android-fix-"));
  folders.push(cwd);
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "A",
    GIT_AUTHOR_EMAIL: "a@example.com",
    GIT_AUTHOR_DATE: "2026-12-30T00:00:00Z",
    GIT_COMMITTER_NAME: "A",
    GIT_COMMITTER_EMAIL: "a@example.com",
    GIT_COMMITTER_DATE: "2026-12-30T00:00:00Z",
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const commit = (message: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
      git("add", path);
    }
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const fileAt = (source: string, path: string) => git("show", `${source}:${path}`);
  git("init", "-q", "-b", "main");
  const build = commit("feat(android): the app people have", {
    [HOME]: "home\nlist\nend",
    [JOIN]: "join crashes",
    [CARD]: "card crashes",
  });
  git("tag", "android-v0.3.0");
  const untagged = commit("feat(phone): add a Community tab", {
    [HOME]: "home\nCommunity\nlist\nend",
  });
  const joinFix = commit("fix(android): join on Android 10", { [JOIN]: "join works" });
  const cardFix = commit("fix(android): draw a tall card", { [CARD]: "card works" });
  const homeFix = commit("fix(android): name the Community tab", {
    [HOME]: "home\nCommunity tab\nlist\nend",
  });
  const main = homeFix;
  return { cwd, git, commit, fileAt, build, untagged, joinFix, cardFix, homeFix, main };
}

describe("making a fix's source", () => {
  it("holds the starting build plus the named fix, and nothing else main gained", () => {
    const { cwd, git, fileAt, build, joinFix, main } = project();
    const source = makeSource(cwd, "android-v0.3.0", [joinFix], main);
    expect(git("rev-parse", `${source}^`)).toBe(build);
    expect(fileAt(source, JOIN)).toBe("join works");
    expect(fileAt(source, HOME)).toBe("home\nlist\nend");
    expect(fileAt(source, CARD)).toBe("card crashes");
    expect(readSource(cwd, source, main)).toEqual({
      source,
      start: { tag: "android-v0.3.0", commit: build },
      added: [{ fix: joinFix, subject: "fix(android): join on Android 10" }],
    });
    // Whoever makes it again gets the same commit, whatever their own git settings are.
    git("config", "user.name", "Somebody else");
    git("config", "merge.renames", "false");
    expect(makeSource(cwd, "android-v0.3.0", [joinFix], main)).toBe(source);
  });

  it("stops at a fix that does not apply cleanly, naming its files and the captain's choice", () => {
    const { cwd, homeFix, main } = project();
    expect(() => makeSource(cwd, "android-v0.3.0", [homeFix], main)).toThrow(
      `does not apply cleanly to this build, in ${HOME}. Stop here and report it: the captain chooses between a new build from main with its one day, or publishing with the fault named.`,
    );
  });

  it("refuses a fix that is not on main, a merge, a fix the build holds and a start with no tag", () => {
    const { cwd, git, commit, build, joinFix, main } = project();
    expect(() => makeSource(cwd, "android-v0.3.0", [build], main)).toThrow("is a merge");
    git("checkout", "-q", "-b", "inf/unmerged");
    const unmerged = commit("fix(android): not merged yet", { [CARD]: "card patched" });
    expect(() => makeSource(cwd, "android-v0.3.0", [unmerged], main)).toThrow("is not on main");
    git("checkout", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "merge an outside fix", "inf/unmerged");
    const merge = git("rev-parse", "HEAD");
    expect(() => makeSource(cwd, "android-v0.3.0", [merge], merge)).toThrow("is a merge");
    git("tag", "android-v0.4.0", main);
    expect(() => makeSource(cwd, "android-v0.4.0", [joinFix], main)).toThrow("already holds it");
    expect(() => makeSource(cwd, "main", [joinFix], main)).toThrow("Start at the android-v tag");
    expect(() => makeSource(cwd, "android-v0.3.0", [], main)).toThrow("Name each fix");
  });
});

describe("the release's check of a fix's source", () => {
  const check = (cwd: string, env: Record<string, string>) =>
    execFileSync(process.execPath, [resolve("scripts/android-fix-source.ts"), "check"], {
      cwd,
      env: { ...process.env, ...env },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  it("lists the starting build and each added commit on the run's page, and refuses a version another build has", () => {
    const { cwd, git, build, joinFix, cardFix, main } = project();
    const source = makeSource(cwd, "android-v0.3.0", [joinFix, cardFix], main);
    const summary = join(cwd, "summary.md");
    const env = { SOURCE: source, GITHUB_SHA: main, GITHUB_STEP_SUMMARY: summary };
    check(cwd, { ...env, ANDROID_VERSION: "0.3.1" });
    expect(readFileSync(summary, "utf8")).toBe(
      [
        `This build starts at android-v0.3.0 (${build}) and adds 2 commits from main:`,
        "",
        `- ${joinFix} fix(android): join on Android 10`,
        `- ${cardFix} fix(android): draw a tall card`,
        "",
        `Its source is ${source}. It holds no other change.`,
        "",
      ].join("\n"),
    );
    expect(() => check(cwd, { ...env, ANDROID_VERSION: "0.3.0" })).toThrow(
      "android-v0.3.0 already names commit",
    );
    // The tag is made by hand when GitHub refuses the run's token one, and the check still passes then.
    git("tag", "android-v0.3.1", source);
    expect(check(cwd, { ...env, ANDROID_VERSION: "0.3.1" })).toContain("adds 2 commits");
  });

  it("starts at the last replacement when that one crashed too", () => {
    const { cwd, git, joinFix, cardFix, main } = project();
    const first = makeSource(cwd, "android-v0.3.0", [joinFix], main);
    git("tag", "android-v0.3.1", first);
    const second = makeSource(cwd, "android-v0.3.1", [cardFix], main);
    expect(readSource(cwd, second, main)).toMatchObject({
      start: { tag: "android-v0.3.1", commit: first },
      added: [{ fix: cardFix }],
    });
  });

  it("leaves main's own commits to an upload with no source", () => {
    const { cwd, main } = project();
    expect(() => readSource(cwd, main, main)).toThrow("is on main itself");
    expect(() => readSource(cwd, "c".repeat(40), main)).toThrow("Push the branch");
  });

  // Formal verification, a bounded check: every source of one or two commits, each of seven kinds, on each of four
  // starts, read by readSource itself over real git commits. The rule, from the approved plan: a replacement holds no
  // change that is neither in the starting build nor on main. What is allowed is known from how each commit was made.
  it("accepts exactly the sources whose every change is in the starting build or on main", () => {
    const { cwd, git, commit, build, untagged, joinFix, cardFix, main } = project();
    git("checkout", "-q", "-b", "inf/unmerged", build);
    const unmerged = commit("fix(android): not merged yet", { [CARD]: "card patched" });

    // Every source is written by one git fast-import, as anyone with push rights could make it: a process for each
    // commit would take most of a minute.
    const stream: string[] = [];
    let marks = 0;
    const write = (onto: string, message: string, files: Record<string, string>, merged = "") => {
      const text = (value: string) => `data ${Buffer.byteLength(value)}\n${value}\n`;
      stream.push(
        `commit refs/scratch/${++marks}\nmark :${marks}\ncommitter A <a@example.com> 1798588800 +0000\n`,
        text(message),
        `from ${onto}\n${merged && `merge ${merged}\n`}`,
        ...Object.entries(files).map(([path, own]) => `M 100644 inline ${path}\n${text(own)}`),
      );
      return `:${marks}`;
    };
    const picked = (fix: string) => `fix(android)\n\n(cherry picked from commit ${fix})\n`;
    const works = { [JOIN]: "join works" };
    const draws = { [CARD]: "card works" };
    const kinds: Record<string, { allowed: boolean; add: (onto: string) => string }> = {
      "the join fix": { allowed: true, add: (onto) => write(onto, picked(joinFix), works) },
      "the card fix": { allowed: true, add: (onto) => write(onto, picked(cardFix), draws) },
      "a fix altered by hand": {
        allowed: false,
        add: (onto) => write(onto, picked(joinFix), { [JOIN]: "join works, and more" }),
      },
      "a fix with a file of its own": {
        allowed: false,
        add: (onto) => write(onto, picked(cardFix), { ...draws, "android/extra.kt": "own" }),
      },
      "a commit that names no main commit": {
        allowed: false,
        add: (onto) => write(onto, "fix(android)", works),
      },
      "a fix not on main": {
        allowed: false,
        add: (onto) => write(onto, picked(unmerged), { [CARD]: "card patched" }),
      },
      "a fix that also merges a branch": {
        allowed: false,
        add: (onto) => write(onto, picked(joinFix), works, unmerged),
      },
    };
    const byHand = write(build, "fix(android): by hand", { [HOME]: "by hand" });
    const replacement = write(build, `fix(android): replace the build${picked(joinFix)}`, works);
    const starts = [
      { name: "a tagged build from main", commit: build, allowed: true, holds: "" },
      { name: "a tagged replacement", commit: replacement, allowed: true, holds: "the join fix" },
      { name: "a main commit no build has", commit: untagged, allowed: false, holds: "" },
      {
        name: "a commit of its own under a hand-made tag",
        commit: byHand,
        allowed: false,
        holds: "",
      },
    ];

    const names = Object.keys(kinds);
    const lists = [
      ...names.map((one) => [one]),
      ...names.flatMap((one) => names.map((two) => [one, two])),
    ];
    const sources = starts.flatMap((start) =>
      lists.map((list) => ({
        start,
        list,
        mark: list.reduce((onto, kind) => kinds[kind]!.add(onto), start.commit),
      })),
    );
    execFileSync("git", ["fast-import", "--quiet", "--export-marks=marks"], {
      cwd,
      input: stream.join(""),
    });
    const commits = new Map(
      readFileSync(join(cwd, "marks"), "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split(" ") as [string, string]),
    );
    git("tag", "android-v0.2.9", commits.get(byHand)!);
    git("tag", "android-v0.3.1", commits.get(replacement)!);

    let cases = 0;
    let accepted = 0;
    const refused =
      /holds a change of its own|is not on main\. A fix merges|already holds it|does not apply cleanly|^No android-v tag/;
    for (const { start, list, mark } of sources) {
      const source = commits.get(mark)!;
      // A fix the source already holds is a commit that changes nothing.
      const repeated = new Set([start.holds, ...list]).size !== list.length + 1;
      const allowed = start.allowed && !repeated && list.every((kind) => kinds[kind]!.allowed);
      const what = `${start.name}, then ${list.join(", then ")}`;
      if (allowed) {
        expect(readSource(cwd, source, main).added, what).toHaveLength(list.length);
        accepted++;
      } else expect(() => readSource(cwd, source, main), what).toThrow(refused);
      cases++;
    }
    expect(cases).toBe(4 * (7 + 7 * 7));
    // From main's build: either fix, or both in either order. From the replacement: the card fix alone.
    expect(accepted).toBe(4 + 1);
    // Five times 14.6 s.
  }, 75_000);
});

describe("the Android checks of a fix's source", () => {
  const source = "337aa8c4197769eafec54dc2a119a949bd1fb5bc";
  const env = {
    SOURCE: source,
    GITHUB_REPOSITORY: "infinitary-labs/infinitary-apps",
    GITHUB_TOKEN: "t",
  };
  type Earlier = { id: number; conclusion: string | null; title?: string; older?: string | null };
  /** GitHub holding `earlier` runs of this source, and starting run 7; the run waited for ends after two readings. */
  const github = (
    conclusion: string,
    { head_sha = source, started = 200, earlier = [] as Earlier[] } = {},
  ) => {
    const sent: unknown[] = [];
    const waited = new Set<string>();
    let read = 0;
    const request = (async (url: string, init?: RequestInit) => {
      const path = url.split("/actions/")[1]!;
      if (init?.method === "POST") {
        sent.push([path, JSON.parse(String(init.body))]);
        return Response.json(
          started === 200 ? { workflow_run_id: 7 } : { message: "Unexpected inputs provided" },
          {
            status: started,
          },
        );
      }
      const [, run, jobs] = /^runs\/(\d+)(\/jobs)?/.exec(path) ?? [];
      const held = earlier.find(({ id }) => String(id) === run);
      if (jobs) {
        const name = "Manual request · Join a computer on an older Android (emulator; API 29)";
        return Response.json({ jobs: [{ name, conclusion: held?.older ?? null }] });
      }
      if (!run)
        return Response.json({
          workflow_runs: earlier.map((one) => ({
            display_title: "android · whole request",
            ...one,
            ...(one.title && { display_title: one.title }),
          })),
        });
      waited.add(run);
      const done = ++read > 2;
      return Response.json({
        status: done ? "completed" : "in_progress",
        conclusion: done ? (held?.conclusion ?? conclusion) : null,
        head_sha,
        html_url: `https://github.com/run/${run}`,
      });
    }) as typeof fetch;
    return { sent, waited, lane: () => runLane(env, { request, pause: async () => undefined }) };
  };

  it("runs every journey and older Android version from the source's own branch, and passes once they did", async () => {
    const { sent, lane } = github("success");
    await expect(lane()).resolves.toContain(`Every Android check passed on ${source}`);
    expect(sent).toEqual([
      [
        "workflows/android.yml/dispatches",
        {
          ref: "tmp/android-fix-337aa8c41977",
          inputs: { journeys: "true", older_android: "true" },
          return_run_details: true,
        },
      ],
    ]);
    // android.yml takes both inputs by these names.
    const { on } = loadYamlFile(".github/workflows/android.yml") as {
      on: { workflow_dispatch: { inputs: object } };
    };
    expect(Object.keys(on.workflow_dispatch.inputs)).toEqual(
      expect.arrayContaining(["journeys", "older_android"]),
    );
    expect(fixBranch(source)).toBe("tmp/android-fix-337aa8c41977");
  });

  it("refuses a run that did not pass, one at another commit and one GitHub did not start", async () => {
    for (const conclusion of ["failure", "cancelled", "timed_out", "skipped"])
      await expect(github(conclusion).lane()).rejects.toThrow(`ended as ${conclusion}`);
    await expect(github("success", { head_sha: "c".repeat(40) }).lane()).rejects.toThrow(
      "not this build's source",
    );
    await expect(github("success", { started: 422 }).lane()).rejects.toThrow(
      "Unexpected inputs provided",
    );
  });

  it("takes the newest whole run of this source instead of a second one, and only one that joined on older Android", async () => {
    const passed = { id: 5, conclusion: "success", older: "success" };
    const again = github("failure", {
      earlier: [passed, { id: 6, conclusion: "cancelled", older: "success" }],
    });
    await expect(again.lane()).resolves.toContain("https://github.com/run/5");
    expect(again.sent).toEqual([]);
    const failed = github("success", {
      earlier: [passed, { id: 6, conclusion: "failure", older: "failure" }],
    });
    await expect(failed.lane()).rejects.toThrow(
      "rerun that run's failed jobs, then start a new request",
    );
    expect(failed.sent).toEqual([]);
    for (const other of [
      { ...passed, older: "skipped" },
      { ...passed, title: "android" },
    ]) {
      const fresh = github("success", { earlier: [other] });
      await expect(fresh.lane()).resolves.toContain("https://github.com/run/7");
      expect(fresh.sent).toHaveLength(1);
    }
    // The title comes from android.yml, and so does the older versions' job name.
    const { "run-name": title, jobs } = loadYamlFile(".github/workflows/android.yml") as {
      "run-name": string;
      jobs: Record<string, { name: string }>;
    };
    const inputs = { parts: "", journeys: true, affected: false, older_android: true };
    expect(workflowString(title, { github: { event_name: "workflow_dispatch" }, inputs })).toBe(
      "android · whole request",
    );
    expect(jobs["older-android"]!.name).toMatch(/older Android/);
  });
});

describe("the release run of a fix's source", () => {
  const { jobs } = loadYamlFile(".github/workflows/android-release.yml") as {
    jobs: Record<string, { if?: string; needs?: string | string[]; environment?: string }>;
  };
  const uploads = ["bundle", "launch", "upload", "internal", "tag"];

  // Every result of each job, with and without a source, as GitHub starts jobs: one skipped job above skips the rest
  // unless a condition names a status function.
  it("signs and sends nothing before the lane that belongs to its source passed, with either lane skipped", () => {
    const results = ["success", "failure", "cancelled", "skipped"];
    const starts = (id: string, inputs: object, ended: Record<string, string>, mode: string) => {
      const needs = Object.fromEntries(
        [jobs[id]!.needs ?? []].flat().map((need) => [
          need,
          {
            result: ended[need],
            outputs: need === "resolve" && ended.resolve === "success" ? { mode } : {},
          },
        ]),
      );
      return jobStarts(
        jobs[id]!.if ?? "true",
        { inputs, needs },
        {
          success: Object.values(ended).every((result) => result === "success"),
          failure: false,
          always: true,
          cancelled: false,
        },
      );
    };
    for (const source of ["", "337aa8c4197769eafec54dc2a119a949bd1fb5bc"]) {
      const inputs = { source };
      const [own, other] = source ? ["fix-lane", "lane"] : ["lane", "fix-lane"];
      expect(starts(own, inputs, { resolve: "success" }, "upload")).toBe(true);
      expect(starts(other, inputs, { resolve: "success" }, "upload")).toBe(false);
      for (const lane of results)
        for (const wrong of results)
          expect(
            starts("bundle", inputs, { resolve: "success", [own]: lane, [other]: wrong }, "upload"),
            `${own} ${lane}, ${other} ${wrong}`,
          ).toBe(lane === "success");
      expect(
        starts(
          "bundle",
          inputs,
          { resolve: "failure", [own]: "skipped", [other]: "skipped" },
          "upload",
        ),
      ).toBe(false);
      for (const [at, id] of uploads.slice(1).entries())
        for (const result of results)
          expect(
            starts(
              id,
              inputs,
              { resolve: "success", [own]: "success", [other]: "skipped", [uploads[at]!]: result },
              "upload",
            ),
            `${id} after ${result}`,
          ).toBe(result === "success");
    }
  });
});

describe("the desktop release's read of a fix's source", () => {
  it("fetches the source its clone lacks, and says how to repair one GitHub no longer holds", async () => {
    const { cwd, git, joinFix, main } = project();
    const source = makeSource(cwd, "android-v0.3.0", [joinFix], main);
    git("branch", fixBranch(source), source);
    const clone = mkdtempSync(join(tmpdir(), "android-fix-clone-"));
    folders.push(clone);
    git("clone", "-q", "--single-branch", "--no-tags", `file://${cwd}`, clone);
    const held = () => git("-C", clone, "cat-file", "-t", source);
    expect(held).toThrow();
    await haveCommit(source, clone);
    expect(held()).toBe("commit");
    const pauses: number[] = [];
    await expect(
      haveCommit("c".repeat(40), clone, "", async (ms) => pauses.push(ms)),
    ).rejects.toThrow("make that tag if it is missing");
    expect(pauses).toEqual([10_000, 20_000]);
  });
});
