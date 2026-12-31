import { fencedSpans } from "@shared/outsideData";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fixture, RUNS } from "../../../../../tests/helpers/githubGatewayHarness";
import { readerFenceLabel } from "../../../orchestrator/githubGateway";
import { GITHUB_READ_TOOL } from "../../../pi/forgeTools";
import { ANSWER_WHOLE_MAX_CHARACTERS } from "../../../session/answerFiles";
import { bindTool } from "../../../session/tools";

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

describe("the GitHub gateway for an unsafe data reader", () => {
  // INF-6427's piece 1: the mark on a reader's project reads names its host.
  it("names an unsafe data reader's fence after its project's host", () => {
    expect(readerFenceLabel("github")).toBe("github-data");
    expect(readerFenceLabel("gitlab")).toBe("gitlab-data");
    expect(readerFenceLabel("bitbucket")).toBe("bitbucket-data");
  });

  // INF-6358's piece 4: a task that reads words strangers can write reads only
  // its own project, gets every answer fenced, and keeps every write for the
  // captain's card, run starts included.
  it("keeps an unsafe data reader to its own project, fences each answer afresh, and keeps every write for its card", async () => {
    const { service, writeAs, seen, presentReaderAsk, tasks } = await fixture();
    const read = bindTool(GITHUB_READ_TOOL, {
      onGithubRead: (i) => service.readForCrew("task-reader", i),
    });
    const first = (await read.run({ path: "/repos/octo/meter/pulls" })).text;
    const second = (await read.run({ path: "/repos/octo/meter/pulls" })).text;
    const fenceOf = (text: string) => fencedSpans(text)[0];
    expect(fenceOf(first)).toMatchObject({ label: "github-data", closed: true });
    expect(fenceOf(first)?.words).toContain('"status": 200');
    expect(fenceOf(second)?.value).not.toBe(fenceOf(first)?.value);
    for (const path of ["/repos/acme/site/issues", "/search/issues?q=meter", "/user"]) {
      expect((await read.run({ path })).text).toContain(
        "Refused: an unsafe data reader reads only its own project",
      );
    }
    expect(seen.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /repos/octo/meter/pulls",
      "GET /repos/octo/meter/pulls",
    ]);

    const reader = writeAs("task-reader");
    const start = {
      method: "POST" as const,
      path: "/repos/octo/meter/actions/workflows/verify.yml/dispatches",
      body: '{"ref":"main"}',
    };
    const comment = {
      method: "POST" as const,
      path: "/repos/octo/meter/issues/1/comments",
      body: '{"body":"Thanks, we can reproduce this."}',
    };
    for (const write of [start, comment]) {
      const kept = (await reader.run(write)).text;
      expect(kept).toContain(
        "Not sent: this task reads words strangers can write, so every write it makes, run starts included, waits for the captain",
      );
      expect(kept).toContain("Do not emit a card for it.");
    }
    expect(presentReaderAsk.mock.calls.map(([taskId, ask]) => [taskId, ask.path])).toEqual([
      ["task-reader", start.path],
      ["task-reader", comment.path],
    ]);
    for (const write of [
      { method: "POST" as const, path: "/repos/acme/site/issues", body: "{}" },
      { ...comment, validationEffect: "vr-1" },
      { method: "POST" as const, path: "/repos/octo/meter/releases/1/assets", file: "notes.txt" },
    ]) {
      expect((await reader.run(write)).text).toMatch(/Refused: an unsafe data reader/);
    }
    expect(seen).toHaveLength(2);
    expect(tasks.get("task-reader")?.delivery?.writeAsks).toHaveLength(2);

    // Not now sends nothing; Only this time sends the kept call once.
    const [startAsk, commentAsk] = presentReaderAsk.mock.calls.map(([, ask]) => ask.id as string);
    const take = (id: string) => tasks.delivery.takeWriteAsk("task-reader", id);
    const denied = await service.sendTaken("task-reader", take(startAsk ?? ""), "deny");
    expect(denied.outcome).toEqual({
      kind: "refused",
      why: "The captain chose Not now. Nothing was sent.",
    });
    const sent = await service.sendTaken("task-reader", take(commentAsk ?? ""), "once");
    expect(sent.ok).toBe(true);
    expect(fencedSpans(sent.answer ?? "")[0]).toMatchObject({ label: "github-data", closed: true });
    expect(seen.map(({ method, path }) => `${method} ${path}`).slice(2)).toEqual([
      `POST ${comment.path}`,
    ]);
  });

  // INF-8685: GitHub names a listing's next page by the repository id,
  // a path a reader is refused, so an outside intake round's listing of its
  // own issues stopped after the first page.
  it("lets an unsafe data reader follow its own listing's nextPath to the last page", async () => {
    const { service, seen } = await fixture();
    const read = bindTool(GITHUB_READ_TOOL, {
      onGithubRead: (i) => service.readForCrew("task-reader", i),
    });
    const numbers: number[] = [];
    let path: string | null = "/repos/octo/meter/issues?state=open&per_page=2";
    for (let pages = 0; path !== null && pages < 5; pages++) {
      const text = (await read.run({ path, fields: ["number"] })).text;
      expect(text).not.toContain("Refused");
      const page = JSON.parse(fencedSpans(text)[0]?.words ?? "");
      expect(page.status).toBe(200);
      numbers.push(...page.body.map(({ number }: { number: number }) => number));
      path = page.nextPath;
    }
    expect(path).toBeNull();
    expect(numbers).toEqual([11, 12, 13, 14, 15]);
    expect(seen.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /repos/octo/meter/issues?state=open&per_page=2",
      "GET /repos/octo/meter/issues?state=open&per_page=2&page=2",
      "GET /repos/octo/meter/issues?state=open&per_page=2&page=3",
    ]);
  });

  // INF-7712's approved plan, part 5: a reword takes the place of the
  // waiting row it names, and is refused for anything but that row's call.
  it("keeps a reword in the place of the waiting write it names, and refuses any other", async () => {
    const { writeAs, seen, presentReaderAsk, tasks } = await fixture();
    presentReaderAsk.mockImplementation((taskId, ask) =>
      tasks.delivery.listWriteAsk(taskId, ask.id, "write-ask-card"),
    );
    const reader = writeAs("task-reader");
    const reply = (words: string, issue = 147) => ({
      method: "POST" as const,
      path: `/repos/octo/meter/issues/${issue}/comments`,
      body: JSON.stringify({ body: words }),
    });
    await reader.run(reply("We will add this."));
    const old = presentReaderAsk.mock.calls[0]?.[1].id ?? "";
    const bodies = () =>
      (tasks.get("task-reader")?.delivery?.writeAsks ?? []).map((ask) =>
        ask.kind === "github" ? ask.body : "",
      );
    const keptOnly =
      "Refused: replaces rewords an unsafe data reader's write waiting on its approval card";
    const notThat = `Refused: replaces names ask ${old}, which is no write of this task still waiting`;
    for (const [call, refusal] of [
      [{ ...reply("Closing."), method: "PATCH" as const, replaces: old }, notThat],
      [{ ...reply("Wrong issue.", 148), replaces: old }, notThat],
      [
        {
          ...reply(""),
          body: JSON.stringify({ body: "Closing.", state: "closed" }),
          replaces: old,
        },
        notThat,
      ],
      [{ ...reply("With a yes."), replaces: old, allowance: "standing" }, keptOnly],
      [
        {
          method: "POST" as const,
          path: "/repos/octo/meter/releases/1/assets",
          file: "notes.txt",
          replaces: old,
        },
        "Refused: an unsafe data reader",
      ],
    ] as const) {
      expect((await reader.run(call)).text).toContain(refusal);
      expect(bodies()).toEqual([JSON.stringify({ body: "We will add this." })]);
    }

    const kept = (await reader.run({ ...reply("We will not add this."), replaces: old })).text;

    expect(kept).toContain(`Kept as ask ${old}:`);
    expect(kept).toContain(
      "These words replace its earlier ones in its row, which are never sent.",
    );
    const asks = tasks.get("task-reader")?.delivery?.writeAsks ?? [];
    expect(bodies()).toEqual([JSON.stringify({ body: "We will not add this." })]);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ id: old, card: "write-ask-card", revision: 1 });
    expect(presentReaderAsk.mock.calls.at(-1)?.[1].id).toBe(old);
    expect(seen).toEqual([]);
  });

  // A withdrawn card's asks never run, so a reword of one is refused and
  // the withdrawn write stays as it was.
  it("refuses a reword of a write whose card its crewmate withdrew", async () => {
    const { service, writeAs, seen, presentReaderAsk, tasks } = await fixture();
    const waits = vi.fn((_taskId: string, _askId: string) => false);
    service.presentReaderAsksWith(presentReaderAsk, waits);
    presentReaderAsk.mockImplementation((taskId, ask) =>
      tasks.delivery.listWriteAsk(taskId, ask.id, "write-ask-card"),
    );
    const reader = writeAs("task-reader");
    const call = (words: string) => ({
      method: "POST" as const,
      path: "/repos/octo/meter/issues/147/comments",
      body: JSON.stringify({ body: words }),
    });
    await reader.run(call("We will add this."));
    const old = presentReaderAsk.mock.calls[0]?.[1].id ?? "";

    const refused = (await reader.run({ ...call("We will not."), replaces: old })).text;

    expect(refused).toContain(`Refused: replaces names ask ${old}`);
    expect(waits).toHaveBeenCalledWith("task-reader", old);
    expect(tasks.get("task-reader")?.delivery?.writeAsks).toMatchObject([
      { id: old, body: JSON.stringify({ body: "We will add this." }) },
    ]);
    expect(presentReaderAsk).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([]);
  });

  // INF-7712's approved plan, part 5: only a reader's card has rows to
  // reword, so an ordinary task's write that would go at once is refused.
  it("refuses a reword from a task that is no unsafe data reader, sending nothing", async () => {
    const { writeAs, seen } = await fixture();
    const refused = (
      await writeAs("task-1").run({
        method: "POST" as const,
        path: "/repos/octo/meter/actions/workflows/verify.yml/dispatches",
        body: '{"ref":"main"}',
        replaces: "wa-any",
      })
    ).text;
    expect(refused).toContain(
      "Refused: replaces rewords an unsafe data reader's write waiting on its approval card",
    );
    expect(seen).toEqual([]);
  });

  // INF-6427's piece 4: a reader with no project never falls back to the
  // captain's own github.com sign-in, which an ordinary task with none uses.
  it("refuses every read and write of an unsafe data reader with no project, sending nothing", async () => {
    const { service, writeAs, seen, presentReaderAsk, tasks } = await fixture();
    const read = bindTool(GITHUB_READ_TOOL, {
      onGithubRead: (i) => service.readForCrew("task-reader-alone", i),
    });
    const refused =
      "Refused: this unsafe data reader has no project, so it reads and writes nothing where projects live.";
    for (const path of ["/repos/octo/meter/pulls", "/user", "/search/issues?q=meter"])
      expect((await read.run({ path })).text).toContain(refused);
    const write = writeAs("task-reader-alone");
    expect(
      (
        await write.run({
          method: "POST",
          path: "/repos/octo/meter/issues/1/comments",
          body: '{"body":"Thanks."}',
        })
      ).text,
    ).toContain(refused);
    expect(seen).toEqual([]);
    expect(presentReaderAsk).not.toHaveBeenCalled();
    expect(tasks.get("task-reader-alone")?.delivery?.writeAsks ?? []).toEqual([]);
  });

  // The captain's answer on INF-6432's review: on a public project, a read
  // beyond what anyone may see (here Actions secrets) makes the reader hold,
  // so its later web pages wait for the captain's click.
  it("marks an unsafe data reader as holding once it reads its project beyond the public areas", async () => {
    const { service, tasks } = await fixture();
    const read = bindTool(GITHUB_READ_TOOL, {
      onGithubRead: (i) => service.readForCrew("task-reader", i),
    });
    for (const path of [
      "/repos/octo/meter/pulls",
      "/repos/octo/meter/issues/2/comments",
      "/repos/octo/meter/actions/runs?per_page=1",
      "/repos/octo/meter/contents/README.md",
    ]) {
      await read.run({ path });
      expect(tasks.get("task-reader")?.delivery?.readerHolds).toBeUndefined();
    }
    await read.run({ path: "/repos/octo/meter/actions/secrets" });
    expect(tasks.get("task-reader")?.delivery?.readerHolds?.what).toBe(
      "its project's actions/secrets, which the public may not see",
    );
  });

  // INF-6426's piece A: a reader's Build row names an open issue of its own
  // project, which the app reads once before keeping the row.
  it("keeps a Build row only on an open issue of the reader's own project", async () => {
    const { service, seen } = await fixture();
    expect(await service.readerOpenIssue("task-reader", 7)).toEqual({
      url: "https://github.com/octo/meter/issues/7",
      place: "GitHub",
    });
    expect(await service.readerOpenIssue("task-reader", 8)).toEqual({
      refused: "Issue #8 is not open.",
    });
    expect(await service.readerOpenIssue("task-reader", 9)).toEqual({
      refused: "#9 is a pull request, not an issue.",
    });
    expect(await service.readerOpenIssue("task-reader", 404)).toEqual({
      refused: "#404 is not an issue of this project.",
    });
    expect(await service.readerOpenIssue("task-1", 7)).toEqual({
      refused:
        "A Build row names an issue of an unsafe data reader's own project on GitHub, read through its own sign-in.",
    });
    expect(seen.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /repos/octo/meter/issues/7",
      "GET /repos/octo/meter/issues/8",
      "GET /repos/octo/meter/issues/9",
      "GET /repos/octo/meter/issues/404",
    ]);
  });

  // INF-6388's review: a reader has no shell and its fence refuses the
  // temporary folder, so an answer saved there as a file would never be read.
  it("serves an unsafe data reader's long listing as the largest page its model reads whole, and refuses one no page fits", async () => {
    const { service, seen } = await fixture();
    const read = bindTool(GITHUB_READ_TOOL, {
      onGithubRead: (i) => service.readForCrew("task-reader", i),
    });
    const paged = (await read.run({ path: "/repos/octo/meter/actions/runs?per_page=50" })).text;
    expect(paged.length).toBeLessThanOrEqual(ANSWER_WHOLE_MAX_CHARACTERS);
    const span = fencedSpans(paged)[0];
    expect(span).toMatchObject({ label: "github-data", closed: true });
    const answer = JSON.parse(span?.words ?? "");
    const served = answer.body.workflow_runs.length;
    expect(served).toBeGreaterThan(0);
    expect(answer.body.workflow_runs[0].id).toBe(RUNS[0]?.id);
    expect(answer.note).toMatch(
      /at per_page=50 exceeds the \d+ characters an unsafe data reader's answer carries whole/,
    );
    expect(seen.at(-1)?.path).toBe(`/repos/octo/meter/actions/runs?per_page=${served}`);

    const refused = (await read.run({ path: "/repos/octo/meter/actions/workflows/phone.yml/runs" }))
      .text;
    expect(refused).toContain("Its first item alone passes");
    expect(refused).toContain("Ask for less: a smaller per_page, one item by its number");
  });
});
