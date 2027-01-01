import { describe, expect, it, vi } from "vitest";
import { STATUS } from "../scripts/journey-status.ts";
import { LATER } from "./helpers/prCheckJobs";
import {
  chooserInputs,
  chooserSteps,
  loadCi,
  loadYamlFile,
  type WorkflowStep as Step,
  workflowValue,
} from "./helpers/releaseWorkflows";

// INF-2267: portable workflow contracts keep the integration cohort, its isolation and its budget.
vi.setConfig({ testTimeout: 10_000 });

// INF-10224's weekly audit, the captain's pick "Hold a change until the
// journeys its chooser names pass": the branch check's last job posts the
// status failed once its other jobs pass, and journeys.yml posts it success
// (docs/testing.md, "What a task branch requests"; INF-10364's review, the
// captain's pick "Turn it red from a last job once checks pass").
describe("the journeys the change requests (ci.yml, journeys.yml)", () => {
  const STEP = "Journeys the change requests";
  type Job = {
    if?: string;
    needs?: string[];
    permissions?: Record<string, string>;
    steps?: Step[];
  };
  const journeys = loadYamlFile(".github/workflows/journeys.yml") as {
    jobs: Record<string, Job>;
  };

  it("posts the status from journeys-list on a pushed branch or a branch check request only", () => {
    const listJob = loadCi().jobs["journeys-list"];
    const step = listJob?.steps.find((candidate) => candidate.name === STEP);
    expect(step?.run).toBe('node scripts/journey-status.ts branch --base "$CHANGE_BASE"');
    const runs = (event_name: string, branch_check: boolean, batch: string) =>
      workflowValue(listJob?.if ?? "", {
        github: { event_name },
        inputs: { branch_check },
      }) === true &&
      workflowValue(step?.if ?? "", {
        github: { event_name },
        inputs: { branch_check },
        steps: { base: { outputs: { batch } } },
      }) === true;
    expect(runs("push", false, "")).toBe(true);
    expect(runs("workflow_dispatch", true, "")).toBe(true);
    // A held batch's fix requests no journey, so a branch on a batch's version posts nothing.
    expect(runs("push", false, "c".repeat(40))).toBe(false);
    // A pull request and a plain request are no task branch's push.
    expect(runs("pull_request", false, "")).toBe(false);
    expect(runs("workflow_dispatch", false, "")).toBe(false);
  });

  it("requests the listed journeys once journeys-list reads the list, and cancels them when code-checks fails", () => {
    type CallJob = Job & {
      uses?: string;
      with?: Record<string, string>;
      concurrency?: string | { group: string; "cancel-in-progress"?: boolean };
    };
    const ci = loadYamlFile(".github/workflows/ci.yml") as {
      jobs: Record<string, CallJob>;
    };
    const call = ci.jobs.journeys;
    expect(call?.uses).toBe("./.github/workflows/journeys.yml");
    // Only journeys-list, which reads the list, comes first: code-checks and the other jobs run beside it.
    expect(call?.needs).toBe("journeys-list");
    const runs = (journeys: string, result = "success") =>
      workflowValue(
        call?.if ?? "",
        { needs: { "journeys-list": { result, outputs: { journeys } } } },
        { success: false, failure: false, always: true, cancelled: false },
      );
    expect(runs("3")).toBe(true);
    // An empty list, or a proof that already holds, requests nothing.
    expect(runs("")).toBe(false);
    expect(runs("3", "failure")).toBe(false);
    expect(call?.with?.files).toBe("${{ needs.journeys-list.outputs.journeys-files }}");
    expect(call?.with?.platforms).toBe("${{ needs.journeys-list.outputs.journeys-platforms }}");
    expect(call?.with?.mac_once).toBe(
      "${{ needs.journeys-list.outputs.journeys-mac-once == 'true' }}",
    );
    // INF-12050: cancel-journeys enters journeys' concurrency group with cancel-in-progress when code-checks fails.
    const cancel = ci.jobs["cancel-journeys"];
    expect(cancel?.needs).toEqual(["code-checks", "journeys-list"]);
    expect(call?.concurrency).toBe("ci-${{ github.run_id }}-${{ github.run_attempt }}-journeys");
    expect(cancel?.concurrency).toEqual({
      group: call?.concurrency,
      "cancel-in-progress": true,
    });
    const cancels = (codeChecks: string, journeys: string, cancelled = false) =>
      workflowValue(
        cancel?.if ?? "",
        {
          needs: {
            "code-checks": { result: codeChecks },
            "journeys-list": { outputs: { journeys } },
          },
        },
        { success: false, failure: false, always: true, cancelled },
      );
    expect(cancels("failure", "3")).toBe(true);
    expect(cancels("success", "3")).toBe(false);
    expect(cancels("failure", "")).toBe(false);
    expect(cancels("failure", "3", true)).toBe(false);
    // The covering run's status is read on the push the call runs under.
    const covers = chooserSteps().find((step) => step.id === "covers");
    // INF-11579: the chooser reads the list from the base journeys-list
    // listed it from, a practice version here, as on a branch built on one.
    const practice = "548b360b43fb7e9e633f70622fd63251e6e9aa3c";
    const listBase = workflowValue(
      (
        loadYamlFile(".github/workflows/ci.yml") as {
          jobs: Record<string, { outputs?: Record<string, string> }>;
        }
      ).jobs["journeys-list"]?.outputs?.["journeys-base"] ?? "",
      { steps: { journeys: { outputs: { base: practice } } } },
    );
    const passed = workflowValue(String(call?.with?.change_base ?? ""), {
      needs: { "journeys-list": { outputs: { "journeys-base": listBase } } },
    });
    const chosenFrom = (job: { steps?: Step[] } | undefined, contexts: Record<string, unknown>) =>
      workflowValue(covers?.env?.BASE ?? "", { inputs: chooserInputs(job, contexts) });
    expect(chosenFrom(journeys.jobs["choose-journeys"], { inputs: { change_base: passed } })).toBe(
      practice,
    );
    // journeys-list, which chooses in the call's place, reads it from the same base.
    expect(
      chosenFrom(loadCi().jobs["journeys-list"], {
        steps: { journeys: { outputs: { base: practice } } },
      }),
    ).toBe(practice);
    // A request by hand names no base, so its chooser reads the list from main.
    expect(chosenFrom(journeys.jobs["choose-journeys"], { inputs: {} })).toBe("origin/main");
    const reads = (event_name: string, ref: string) =>
      workflowValue(covers?.if ?? "", { github: { event_name, ref } });
    expect(reads("push", "refs/heads/inf/x")).toBe(true);
    expect(reads("workflow_dispatch", "refs/heads/inf/x")).toBe(true);
    expect(reads("push", "refs/heads/main")).toBe(false);
    expect(reads("pull_request", "refs/pull/1/merge")).toBe(false);
  });

  it("lets only the jobs that post the status write statuses", () => {
    const ci = loadYamlFile(".github/workflows/ci.yml") as {
      permissions: Record<string, string>;
      jobs: Record<string, Job>;
    };
    expect(ci.permissions.statuses).toBeUndefined();
    const writers = (jobs: Record<string, Job>) =>
      Object.entries(jobs).flatMap(([id, job]) =>
        job.permissions?.statuses === "write" ? [id] : [],
      );
    expect(writers(ci.jobs).toSorted()).toEqual([
      "edited-rounds-list",
      "edited-rounds-mark",
      "hold-for-journeys",
      "hold-for-packages",
      "journeys",
      "journeys-list",
    ]);
    expect(ci.jobs["code-checks"]?.permissions).toBeUndefined();
    expect(ci.jobs["hold-for-journeys"]?.permissions).toEqual({ statuses: "write" });
    expect(ci.jobs["journeys-list"]?.permissions).toEqual({
      contents: "read",
      actions: "read",
      statuses: "write",
    });
    expect(writers(journeys.jobs)).toEqual(["mark-the-change-proved"]);
    expect(journeys.jobs["mark-the-change-proved"]?.permissions).toEqual({ statuses: "write" });
  });

  it("holds the change only after every other branch check job passed", () => {
    const ci = loadYamlFile(".github/workflows/ci.yml") as { jobs: Record<string, Job> };
    const hold = ci.jobs["hold-for-journeys"];
    const branchCheck = [
      "code-checks",
      "journeys-list",
      "reached-tests",
      "reached-tests-parts",
      LATER,
      "reached-tests-wide-parts",
      "browser-tests",
      "build",
      "journeys",
      "windows-tests",
    ];
    expect([...(hold?.needs ?? [])].sort()).toEqual([...branchCheck].sort());
    expect(hold?.steps?.[0]?.with?.script).toContain(`context: status`);
    expect(hold?.steps?.[0]?.with?.script).toContain(`const status = '${STATUS}'`);
    expect(hold?.steps?.[0]?.with?.script).toContain("state: 'failure'");
    const holds = (journeys: string, results: Record<string, string> = {}) =>
      workflowValue(
        hold?.if ?? "",
        {
          needs: Object.fromEntries(
            branchCheck.map((id) => [
              id,
              {
                result:
                  results[id] ??
                  (id === "reached-tests-wide-parts" || id === "windows-tests"
                    ? "skipped"
                    : "success"),
                outputs: id === "journeys-list" ? { journeys } : {},
              },
            ]),
          ),
        },
        { success: false, failure: false, always: true, cancelled: false },
      );
    expect(holds("3")).toBe(true);
    expect(holds("3", { "reached-tests-wide-parts": "success" })).toBe(true);
    expect(holds("3", { [LATER]: "failure" })).toBe(false);
    // No journey without a proof: the step posted success or nothing.
    expect(holds("")).toBe(false);
    // A failed or cancelled job already holds the change; its repair is a new version.
    expect(holds("3", { build: "failure" })).toBe(false);
    expect(holds("3", { "reached-tests": "cancelled" })).toBe(false);
    expect(holds("3", { "code-checks": "failure" })).toBe(false);
    expect(holds("3", { "journeys-list": "failure" })).toBe(false);
    expect(holds("3", { "windows-tests": "success" })).toBe(true);
    expect(holds("3", { "windows-tests": "failure" })).toBe(false);
  });

  it("marks the change proved only after a covering request's journey jobs all passed", () => {
    const mark = journeys.jobs["mark-the-change-proved"];
    expect(mark?.needs).toEqual(["choose-journeys", "linux-overflow", "affected-journeys"]);
    expect(mark?.steps?.[0]?.with?.script).toContain(`context: '${STATUS}'`);
    const marks = (proves: string, linux: string, mac: string, hosted = false) =>
      workflowValue(
        mark?.if ?? "",
        {
          inputs: { hosted },
          needs: {
            "choose-journeys": { result: "success", outputs: { proves } },
            "linux-overflow": { result: linux },
            "affected-journeys": { result: mac },
          },
        },
        { success: false, failure: false, always: true, cancelled: false },
      );
    expect(marks("true", "success", "success")).toBe(true);
    expect(marks("true", "success", "skipped")).toBe(true);
    // A narrower request, a failed journey, a Linux run that never ran, a contributor's call.
    expect(marks("false", "success", "success")).toBe(false);
    expect(marks("true", "failure", "success")).toBe(false);
    expect(marks("true", "success", "failure")).toBe(false);
    expect(marks("true", "skipped", "skipped")).toBe(false);
    expect(marks("true", "success", "success", true)).toBe(false);
    const covers = chooserSteps().find((step) => step.id === "covers");
    expect(covers?.run).toBe(
      'node scripts/journey-status.ts covers --files "$NAMED" --platforms "$PLATFORMS" --base "$BASE"',
    );
  });
});
