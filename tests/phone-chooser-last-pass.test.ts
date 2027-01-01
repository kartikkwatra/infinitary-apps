import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  batchBase,
  ownEdits,
  partFamily,
  partReach,
  phoneDecision,
  recordedBatchVersions,
  requestedParts,
} from "../scripts/affected-phone";
import { phoneFileOwners } from "../scripts/phone-part-owners";
import { PHONE_PARTS } from "../scripts/phone-test-plan";

const EVERY_PART = PHONE_PARTS.map(({ name }) => name);

// INF-4071 (the captain's "Only the change's own edits"): a phone re-run after a pass reads only the change's own edits
// since its last passing version. The versions are real ones, read by git: PR #1598's eight affected requests after its
// first pass on Nov 12 and 13, each passing, and fm/task-282b2e67's request after only being brought up to date. Each
// keeps its merge point with main and its zero-context `ios/` diff from there (`git diff -U0 --full-index --no-renames
// <merge point>...<version> -- ios/`); the expected files are the replay's own reading of the same requests.
describe("a phone re-run after a pass", () => {
  type Version = { commit: string; mergePoint: string; ios: string; run?: number };
  const { texts, pullRequest1598, rebaseOnly } = JSON.parse(
    readFileSync("tests/fixtures/phone-changes/inf-4071-reruns.json", "utf8"),
  ) as { texts: Record<string, string>; pullRequest1598: Version[]; rebaseOnly: Version[] };
  const since = (last: Version, now: Version) => ownEdits(texts[last.ios]!, texts[now.ios]!);
  // The parts the own edits reach; none of these edits a UI test, so no test file is read.
  const reached = (files: string[]) => {
    const { reasons } = phoneDecision(files);
    return requestedParts(
      reasons,
      partReach(reasons, "", [], () => undefined),
    ).map(({ part }) => part);
  };
  const app = "ios/Infinitary/InfinitaryApp";
  const kit = "ios/Infinitary/InfinitaryKit";

  it("reads an edit on the same base as the files it changed", () => {
    const [first, second, third] = pullRequest1598;
    expect(since(first!, second!)).toEqual([
      `${app}/CardLogView.swift`,
      "ios/Infinitary/InfinitaryUITests/PhoneJourney+CardsMedia.swift",
    ]);
    expect(since(second!, third!)).toEqual([`${app}/CardLogView.swift`]);
    expect(reached(since(second!, third!))).toEqual(phoneFileOwners(`${app}/CardLogView.swift`));
  });

  it("counts only the change's own edits after the branch was brought up to date", () => {
    const at = (index: number) => since(pullRequest1598[index - 1]!, pullRequest1598[index]!);
    // Each of these versions also brought the branch up to date, so main's own phone edits moved under it.
    for (const index of [3, 4, 5, 7])
      expect(pullRequest1598[index]!.mergePoint).not.toBe(pullRequest1598[index - 1]!.mergePoint);
    expect(at(3)).toEqual([`${app}/CardAssets/CardHost.generated.js`]);
    expect(at(4)).toEqual([`${app}/CardAssets/CardHost.generated.js`]);
    expect(at(5)).toEqual([
      "ios/Infinitary/CardRuntime/cardHost.ts",
      `${app}/CardAssets/CardHost.generated.js`,
    ]);
    expect(at(7)).toEqual([`${app}/CardAssets/CardHost.generated.js`]);
    for (const index of [3, 4, 5, 7]) {
      const parts = reached(at(index));
      expect(parts.length).toBeGreaterThan(0);
      expect(
        parts.every((part) => partFamily(part) === "cards"),
        parts.join(" "),
      ).toBe(true);
      expect(parts.length).toBeLessThan(EVERY_PART.length);
    }
  });

  it("still checks every part when the own edits change the phone's message files", () => {
    // The Nov 12 evening edit regenerated the phone's message files, which every part reads.
    const files = since(pullRequest1598[5]!, pullRequest1598[6]!);
    expect(files).toEqual([
      `${app}/CardLogView.swift`,
      `${kit}/Sources/InfinitaryKit/PhoneMessages.generated.swift`,
      `${kit}/Sources/InfinitaryKit/Resources/en.lproj/Localizable.strings`,
      `${kit}/Tests/InfinitaryKitTests/Fixtures/PhoneWords.generated.json`,
    ]);
    expect(reached(files)).toEqual(EVERY_PART);
  });

  it("runs no part after only bringing the branch up to date", () => {
    const [last, now] = rebaseOnly;
    expect(now!.mergePoint).not.toBe(last!.mergePoint);
    // The whole change still edits the phone's message files, which would check every part.
    expect(texts[now!.ios]).toContain("PhoneMessages.generated.swift");
    expect(since(last!, now!)).toEqual([]);
    expect(phoneDecision(since(last!, now!)).run).toBe(false);
  });

  it("counts a file the change no longer edits, since its version now is not the one that passed", () => {
    const [last, now] = rebaseOnly;
    const dropped = texts[now!.ios]!.split(/^(?=diff --git )/m).find((each) =>
      each.includes("Localizable.strings"),
    )!;
    expect(ownEdits(texts[last!.ios]!, texts[now!.ios]!.replace(dropped, ""))).toEqual([
      `${kit}/Sources/InfinitaryKit/Resources/en.lproj/Localizable.strings`,
    ]);
  });
});

// INF-7643: phone request 46328437383 named the last pass 04fee47, built on batch version 09a805e, after the branch
// was rebuilt with identical commits on batch version 1a23fe0. No batch branch pointed at 09a805e any more, so the
// chooser read the last pass's edit from main, counted 823 of the old batch's files as the change's own edits and dealt
// 16 phone jobs, where docs/testing.md promises none after only bringing the branch up to date. GitHub's record of the
// batch workflow's runs, which the branch check reads, names both versions.
describe("a last pass built on an earlier batch version", () => {
  type Recorded = { run: { id: number; head_sha: string }; jobs: { name: string }[] };
  const fixture = JSON.parse(
    readFileSync("tests/fixtures/phone-changes/inf-7643-earlier-batch.json", "utf8"),
  ) as {
    lastPass: string;
    lastPassBatch: string;
    head: string;
    headBatch: string;
    git: Record<"atRequest" | "now", Record<string, string>>;
    runs: Recorded[];
  };
  const root = fileURLToPath(new URL("..", import.meta.url));
  // git's own answers for these commits; an --is-ancestor git answered no with is absent, and fails.
  const git = (answers: Record<string, string>) => (args: string[]) => {
    const answer = answers[args.join(" ")];
    if (answer === undefined) throw new Error(`git ${args.join(" ")} failed`);
    return `${answer}\n`;
  };

  /**
   * GitHub's list of the batch workflow's runs and each run's jobs, answered from the record. It answers from a worker
   * thread, since the chooser's reader holds this thread until it ends.
   */
  async function record(runs: Recorded[]) {
    const worker = new Worker(
      String.raw`
        const { createServer } = require("node:http");
        const { parentPort, workerData } = require("node:worker_threads");
        const server = createServer((request, response) => {
          const jobsOf = /\/actions\/runs\/(\d+)\/jobs\?/.exec(request.url ?? "");
          const body = jobsOf
            ? { jobs: workerData.find(({ run }) => String(run.id) === jobsOf[1])?.jobs ?? [] }
            : { total_count: workerData.length, workflow_runs: workerData.map(({ run }) => run) };
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(body));
        });
        server.listen(0, "127.0.0.1", () => parentPort.postMessage(server.address().port));
      `,
      { eval: true, workerData: runs },
    );
    onTestFinished(async () => {
      await worker.terminate();
    });
    const port = await new Promise<number>((done) => worker.once("message", done));
    return `http://127.0.0.1:${port}`;
  }
  const reader = (api: string) =>
    recordedBatchVersions(root, {
      PATH: process.env.PATH,
      GITHUB_REPOSITORY: "infinitary-labs/infinitary-apps",
      GITHUB_API_URL: api,
      BATCH_RUNS_TOKEN: "token-of-this-run",
    });

  it("reads the last pass's edit from the batch version GitHub's record names", async () => {
    const earlier = reader(await record(fixture.runs));
    // As the request read it: the batch branch pointed at the head's version, which the last pass does not hold.
    const atRequest = git(fixture.git.atRequest);
    expect(batchBase("origin/main", fixture.lastPass, atRequest, earlier)).toEqual({
      base: fixture.lastPassBatch,
      batch: fixture.lastPassBatch,
    });
  });

  // The captain's fix 3 from a daily velocity review: "When a crewmate rebuilds a branch on top of an open batch, its
  // phone check compares with the batch's version, as its branch check already does." The branch check also finds an
  // earlier version, so a head whose batch was combined again before the request reads from it too.
  it("reads the head from its earlier batch version once its batch branch moved on", async () => {
    const earlier = reader(await record(fixture.runs));
    // Today's batch branches, none of which holds either version.
    const now = git(fixture.git.now);
    expect(batchBase("origin/main", fixture.head, now, earlier)).toEqual({
      base: fixture.headBatch,
      batch: fixture.headBatch,
    });
  });
});
