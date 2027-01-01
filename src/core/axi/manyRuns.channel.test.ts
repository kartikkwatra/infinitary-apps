import { decode } from "@toon-format/toon";
import { describe, expect, it } from "vitest";
import { channelFixture, shell } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { CREATED, watchedGitHub, watchedRun } from "../../../tests/helpers/watchedGitHub";
import { workflowReader } from "../../../tests/helpers/workflowReader";
import { READ_WORKFLOW_TOOL } from "../pi/forgeTools";
import type { BoundTool } from "../session/tools";

const { openChannel } = channelFixture(bundleAxiProcess);
const command = "infinitary-forge-axi";
const FIRST = 51_849_533;
const SECOND = 51_849_999;

/** The real launcher, channel and workflow reader; only GitHub is a stand-in. */
async function forgeShell() {
  const github = watchedGitHub(() =>
    [FIRST, SECOND].map((id) =>
      watchedRun(id, {
        head: "1fe170f8670d1c5b8f4c2f0f1d4c9a6be2d50a11",
        branch: "inf/keep-the-round-together",
        status: "completed",
        conclusion: "success",
        jobs: [
          {
            id: id * 10,
            name: "linux-checks",
            status: "completed",
            conclusion: "success",
            started: CREATED,
            completed: "2026-12-25T21:19:22Z",
          },
        ],
      }),
    ),
  );
  const read = workflowReader(() => github.forge);
  const tool: BoundTool = {
    name: READ_WORKFLOW_TOOL.name,
    label: READ_WORKFLOW_TOOL.name,
    description: READ_WORKFLOW_TOOL.description,
    parameters: READ_WORKFLOW_TOOL.parameters,
    run: async (params) => ({ text: await read(params as Parameters<typeof read>[0]) }),
  };
  const granted = (await openChannel()).grantAppTools("t", [tool]);
  return { github, run: (...args: string[]) => shell(granted, ["workflow", ...args], {}, command) };
}

// Intent: INF-18531's approved plan, part read-together: the existing command
// takes several run ids in one call, and its help says to pass them together.
describe("infinitary-forge-axi workflow with several runs", () => {
  it("reads each run named by a repeated --run-id in one request", async () => {
    const { github, run } = await forgeShell();
    const { stdout, exitCode } = await run("--run-id", `${FIRST}`, "--run-id", `${SECOND}`);
    expect(exitCode, stdout).toBe(0);
    expect(decode(stdout)).toMatchObject({
      count: 2,
      runs: [FIRST, SECOND].map((id) => ({
        run_id: id,
        jobs: [{ id: id * 10, name: "linux-checks" }],
      })),
    });
    // Each run's name is read once by REST; its jobs come in the one request.
    const paths = github.requests.map(({ path }) => path);
    expect(paths.filter((path) => path === "/graphql" || path.includes("/jobs"))).toEqual([
      "/graphql",
    ]);
  });

  it("refuses a job's log for several runs and names the call that passes", async () => {
    const { github, run } = await forgeShell();
    const runs = ["--run-id", `${FIRST}`, "--run-id", `${SECOND}`];
    const { stdout } = await run(...runs, "--job-id", `${FIRST * 10}`);
    expect(stdout).toContain("For a job's log give its one runId with jobId.");
    expect(github.requests).toEqual([]);
  });

  it("tells its caller to pass many run ids together", async () => {
    const { run } = await forgeShell();
    const { stdout, exitCode } = await run("--help");
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/up to 50/);
  });
});
