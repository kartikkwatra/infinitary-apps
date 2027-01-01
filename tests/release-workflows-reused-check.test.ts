import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { pathWithOwnPython } from "./helpers/ownPython";
import { type Manual, repository, scratch, standIn } from "./helpers/pushedBranch";
import { ciJobs, root } from "./helpers/releaseWorkflows";

// The branch check's base step finding a full manual check of the very commit a push holds, which the push then reuses
// (.github/actions/change-base/passed-request.py).
vi.setConfig({ testTimeout: 10_000 });

describe("the change's base (ci.yml)", () => {
  // The weekly CI audit's approved reuse rule: an exact-commit push can
  // reuse only a full successful manual attempt from this repository.
  describe("reusing a manual branch check", () => {
    const script = join(root, ".github/actions/change-base/passed-request.py");
    // The ci.yml run/attempt response shape, e.g. run 52393502309, with the
    // jobs at the branch's actual version and scope.
    function request(head: string): Manual {
      return {
        id: 52393502309,
        head_sha: head,
        head_branch: "tmp/full-branch-check",
        head_repository: { full_name: repository },
        event: "workflow_dispatch",
        status: "completed",
        conclusion: "success",
        run_attempt: 2,
      };
    }

    const manualJobs = ciJobs("workflow_dispatch", false, undefined, "", 9, true);

    function fullJobs(base: string, main = base) {
      return manualJobs.map(({ name, id }) => ({
        name,
        conclusion: "success",
        steps: [
          {
            name: `Full branch scope (${id === "code-checks" ? `${base} ${main} ${base}` : base})`,
            conclusion: "success",
          },
        ],
      }));
    }

    it("checks every combination of version, origin, event, end and scope", () => {
      const head = "318fbe0c633c3b4a8d2bab88cc4bf1fc3b741971";
      const base = "d21eeb9df1a75fe91cb7d5321bacfc5a81e78353";
      const scope = `${base} ${base} ${base}`;
      const cases = [true, false].flatMap((same) =>
        [true, false].flatMap((own) =>
          ["workflow_dispatch", "pull_request", "push"].flatMap((event) =>
            ["success", "failure", "cancelled", null].flatMap((end) =>
              [
                "full",
                "short group",
                "missing job",
                "changed main",
                "unreadable jobs",
                "hold",
                "partial rerun",
              ].map((kind) => {
                const jobs = fullJobs(base, kind === "changed main" ? head : base);
                if (kind === "missing job")
                  jobs.splice(
                    jobs.findIndex(({ name }) => name.endsWith("Journeys list (Linux)")),
                    1,
                  );
                if (kind === "short group") {
                  const group = jobs.find(({ name }) => name.includes("group 2/"));
                  const marker = group?.steps[0];
                  if (!marker) throw new Error("No second browser group");
                  marker.conclusion = "skipped";
                }
                if (kind === "hold")
                  jobs.push({
                    name: "Manual request · Hold for the journeys the change requests",
                    conclusion: "success",
                    steps: [],
                  });
                const history = [...jobs];
                if (kind === "partial rerun") {
                  const wide = jobs.findIndex(({ name }) => name.endsWith("part 9/9)"));
                  if (wide < 0) throw new Error("No wide test part");
                  jobs.splice(wide, 1);
                }
                return {
                  history: { jobs: history, total_count: history.length },
                  run: {
                    ...request(same ? head : base),
                    head_repository: {
                      full_name: own ? repository : "contributor/infinitary-apps",
                    },
                    event,
                    conclusion: end,
                    status: end === null ? "in_progress" : "completed",
                  },
                  jobs: { jobs, total_count: jobs.length + Number(kind === "unreadable jobs") },
                  expected:
                    same &&
                    own &&
                    event === "workflow_dispatch" &&
                    end === "success" &&
                    kind === "full"
                      ? "52393502309/attempts/2"
                      : "",
                };
              }),
            ),
          ),
        ),
      );
      const answers = execFileSync(
        "python3",
        [
          "-I",
          "-c",
          `
import json, runpy, sys
source = runpy.run_path(sys.argv[1])["source"]
cases = json.load(sys.stdin)
def answer(case):
    def read(path, _query):
        if path == "actions/workflows/ci.yml/runs":
            return {"workflow_runs": [case["run"]]}
        if path == "actions/runs/52393502309/attempts/2/jobs":
            return case["jobs"]
        if path == "actions/runs/52393502309/jobs" and _query.get("filter") == "all":
            return case["history"]
        raise AssertionError(path)
    return source(read, *sys.argv[2:])
print(json.dumps([answer(case) for case in cases]))
`,
          script,
          head,
          repository,
          base,
          scope,
        ],
        {
          input: JSON.stringify(cases),
          encoding: "utf8",
          env: { ...process.env, PATH: pathWithOwnPython(process.env.PATH) },
        },
      );
      expect(JSON.parse(answers)).toEqual(cases.map(({ expected }) => expected));
    });

    it("reads the last page of a full manual check with release stand-ins", () => {
      // Run 52408032242 listed 115 jobs across two pages of its first attempt.
      const pages = execFileSync(
        "python3",
        [
          "-I",
          "-c",
          `
import json, runpy, sys
jobs_of = runpy.run_path(sys.argv[1])["jobs_of"]
def fetch(last):
    def read(_path, query):
        page = query["page"]
        assert query["per_page"] == 100 and page in (1, 2)
        return {"total_count": 115, "jobs": list(range(1, 101)) if page == 1 else last}
    return jobs_of(read, "actions/runs/52408032242/attempts/1/jobs")
last_page = list(range(101,116))
print(json.dumps([fetch(last_page)[-1], fetch(last_page[:-1])]))
`,
          script,
        ],
        { encoding: "utf8", env: { ...process.env, PATH: pathWithOwnPython(process.env.PATH) } },
      );
      expect(JSON.parse(pages)).toEqual([115, null]);
    });

    it("names the proof in a short push, but keeps the normal path on a refused read", async () => {
      const { git, commit, changeBase } = scratch();
      const base = commit("docs/testing.md");
      git("checkout", "-q", "-b", "inf/branch-proof");
      const head = commit(".github/workflows/ci.yml");
      const api = await standIn({ runs: [], manual: request(head), manualJobs: fullJobs(base) });
      const args = {
        reuse: "true",
        serverUrl: "https://github.com",
        mainFiles: "true",
        sizeHeadroom: "true",
      };
      const push = await changeBase(api, "push", "20", args);
      expect(push.output).toBe("reused=52393502309/attempts/2");
      expect(push.summary).toBe(
        `Passed by [the manual branch check](https://github.com/${repository}/actions/runs/52393502309/attempts/2) of \`${head}\`.`,
      );
      const different = await standIn({
        runs: [],
        manual: request(base),
        manualJobs: fullJobs(base),
      });
      expect((await changeBase(different, "push", "20", args)).output).toBe("");
      const refused = await standIn({ status: 403 });
      const fallback = await changeBase(refused, "push", "20", args);
      expect(fallback.output).toBe("");
      expect(fallback.log).toContain("This push runs its own checks.");
    });
  });
});
