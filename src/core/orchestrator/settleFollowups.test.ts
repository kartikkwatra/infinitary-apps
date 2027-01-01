/**
 * The rows a merge card carries for the follow-ups filed under its task
 * (`SettleFacts.followupNotice`, docs/task-graph.md): each row's word from
 * the record's links, status and start policy, and its hover sentence.
 * Each case drives a real CrewSupervisor through the crew harness
 * (tests/helpers/crewHarness.ts) and reads the card it puts up.
 */

import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  SETTLE_MERGE,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { CrewmateSpec } from "./crewSession";

fakeCrewTimersEachTest();

describe("the follow-up rows on a merge card", () => {
  it("a settle card names the follow-ups filed under its task", async () => {
    const crewmate = fakeCrewmate();
    const { supervisor, specs, cards, tasks } = setup(crewmate);
    const { taskId } = await supervisor.intake.commission({
      title: "Fix the keychain prompt",
      intent: intentOf("fix the keychain thing"),
    });
    await tick();
    const spec = specs[0] as CrewmateSpec;
    spec.onFollowup?.({ title: "Flaky meter test", goal: "g", why: "w" });
    spec.onFollowup?.({ title: "Rotate the signing key", goal: "g", why: "w", blocksMe: true });
    spec.onFollowup?.({ title: "Continue: show it in Settings", goal: "g", why: "w" });
    spec.onFollowup?.({ title: "Retry the upload later", goal: "g", why: "w" });
    spec.onFollowup?.({ title: "Ship the docs page", goal: "g", why: "w" });
    const filed = (prefix: string) =>
      tasks.graph.discoveredFrom(taskId).find((t) => t.title.startsWith(prefix))?.id ?? "";
    // A crew filing waits on request, so this one waits for this merge and
    // then for the captain's Start (INF-1283).
    tasks.graph.link(taskId, filed("Continue"), "blocks", "host");
    // Queued by its start policy, held so nothing starts it during the test.
    for (const queued of ["Retry", "Ship"]) {
      tasks.placement.setGate(filed(queued), { kind: "at-time", until: Date.now() + 60_000 });
      tasks.updateFields(filed(queued), { startPolicy: "when-ready" }, "host");
    }
    tasks.graph.link(taskId, filed("Ship"), "blocks", "host");
    tasks.updateFields(
      filed("Flaky"),
      { verdict: "Worth a look after the meter rewrite." },
      "firstmate",
    );
    crewmate.finishPrompt();
    await tick();
    supervisor.addFirstmateCard({
      requiredActions: [],
      taskId,
      title: "Settle",
      body: "<p>Pick the course to take.</p><p>Both keep the crew on schedule.</p>",
      actions: [{ id: "land", label: "Land locally", default: true, effect: SETTLE_MERGE }],
    });
    await tick();
    const body = cards().find((card) => card.taskId === taskId && card.actions.length > 0)?.body;
    expect(body).toContain("Filed while working on this");
    const rows = [
      ...(body ?? "").matchAll(
        /data-followup="(\w+)" title="([^"]*)"><span[^>]*>([^<]*)<\/span><span[^>]*>[^<]*<\/span><span[^>]*>(?:<svg[\s\S]*?<\/svg>)?([^<]*)</g,
      ),
    ];
    // Must close first leads, whatever the filing order. A follow-up waiting
    // for this merge reads its start policy (INF-1283): on request it waits
    // for your Start after the merge, when ready it starts. Then the Tasks
    // panel's own words: queued before backlog.
    expect(rows.map((row) => [row[1], row[3], row[4]])).toEqual([
      ["hold", "SCR-3", "must close first"],
      ["after", "SCR-6", "starts once this merges"],
      ["deferred", "SCR-4", "after this merges, waits for your Start"],
      ["queued", "SCR-5", "queued"],
      ["backlog", "SCR-2", "backlog"],
    ]);
    // Each crew filing's hover adds where it stands with the first mate, as
    // its Backlog wait does: unread, or the first mate's verdict (#690). A
    // normal one with no verdict owes them no reading, so it adds nothing.
    const titles = Object.fromEntries(rows.map((row) => [row[3], row[2]]));
    expect(titles["SCR-4"]).toBe(
      "It waits for this to merge, then for your Start. It does not hold this merge up.",
    );
    expect(titles["SCR-3"]).toMatch(/ Your first mate has not looked at it yet\.$/);
    expect(titles["SCR-2"]).toBe(
      "It waits for your word to start. It does not hold this merge up. Your first mate’s verdict: Worth a look after the meter rewrite.",
    );
    // A when-ready filing has no filing state, so its hover adds nothing.
    expect(titles["SCR-6"]).toBe(
      "It waits for this to merge, then starts. It does not hold this merge up.",
    );
    expect(body).toContain("Flaky meter test");
    // A card with no settle action says nothing: this is a landing decision.
    supervisor.addFirstmateCard({
      taskId,
      title: "Something else",
      body: "<p>Pick the course to take.</p><p>Both keep the crew on schedule.</p>",
      actions: [{ id: "keep-going", label: "Keep going", default: true }],
    });
    await tick();
    expect(cards().find((card) => card.title === "Something else")?.body).not.toContain(
      "Filed while working on this",
    );
  });

  // INF-21966's approved plan, part filed-list, on the captain's "the short story thing should only
  // be helping combine multiple steps into one, not affecting what the card shows": what a change
  // leaves open is filed only once its card is up, so a card that went up with no rows gains them.
  it("a merge card already up gains the tasks named for its change, and loses them as they close", async () => {
    const crewmate = fakeCrewmate();
    const { supervisor, cards, tasks } = setup(crewmate);
    const { taskId } = await supervisor.intake.commission({
      title: "Show the true reading",
      intent: intentOf("fix the meter"),
    });
    await tick();
    crewmate.finishPrompt();
    await tick();
    for (const [title, action] of [
      ["Settle", { id: "land", label: "Land locally", effect: SETTLE_MERGE }],
      ["Pick a dial", { id: "round", label: "Round" }],
    ] as const)
      supervisor.addFirstmateCard({
        requiredActions: [],
        taskId,
        title,
        body: "<p>Pick the course to take.</p><p>Both keep the crew on schedule.</p>",
        actions: [{ ...action, default: true }],
      });
    await tick();
    const body = (title: string) => cards().find((card) => card.title === title)?.body ?? "";
    const shown = (title: string) =>
      [...body(title).matchAll(/data-followup="(\w+)"[^>]*><span[^>]*>([^<]*)</g)].map((row) => [
        row[1],
        row[2],
      ]);
    expect(shown("Settle")).toEqual([]);
    const held = supervisor.intake.plan({
      title: "Rotate the log on time",
      intent: intentOf("rotate the log on time"),
    });

    const change = tasks.get(taskId)?.key ?? "";
    const filed = supervisor.intake.plan({
      title: "Free the needle",
      intent: intentOf("free the needle"),
      foundOn: change,
    });
    const started = await supervisor.intake.commission({
      title: "Stop the leak",
      intent: intentOf("stop the leak"),
      foundOn: change,
      startAfter: { at: Date.now() + 60_000 },
    });
    tasks.graph.linkFound(held.id, taskId, false);
    await tick();
    expect(shown("Settle")).toEqual([
      ["queued", tasks.get(started.taskId)?.key],
      ["backlog", filed.key],
      ["backlog", held.key],
    ]);
    // Only a landing decision lists them, and none of them holds it.
    expect(shown("Pick a dial")).toEqual([]);
    expect(tasks.graph.closeRefusal(taskId)).toBeUndefined();

    for (const id of [filed.id, started.taskId, held.id])
      tasks.close(id, { status: "dropped", reason: "discarded", actor: "captain" });
    await tick();
    expect(body("Settle")).not.toContain("data-followups");
  });

  it("files and starts nothing for a change it cannot find", async () => {
    const { supervisor, tasks } = setup(fakeCrewmate());
    const ask = {
      title: "Free the needle",
      intent: intentOf("free the needle"),
      foundOn: "SCR-99",
    };
    expect(() => supervisor.intake.plan(ask)).toThrow('Unknown task "SCR-99" in found_on');
    await expect(supervisor.intake.commission(ask)).rejects.toThrow("in found_on");
    expect(tasks.list()).toEqual([]);
  });

  it("a settle card reads a filed wait the captain's words passed as free, as the close gate does", async () => {
    // INF-3203: the row reads the wait the way the close gate, the board's
    // flag and Blocked by do, so once the captain's recorded override passes
    // it, the card stops saying the follow-up must close before this merge.
    const crewmate = fakeCrewmate();
    const { supervisor, specs, cards, tasks } = setup(crewmate);
    const { taskId } = await supervisor.intake.commission({
      title: "Fix the keychain prompt",
      intent: intentOf("fix the keychain thing"),
    });
    await tick();
    (specs[0] as CrewmateSpec).onFollowup?.({
      title: "Rotate the signing key",
      goal: "g",
      why: "w",
      blocksMe: true,
    });
    crewmate.finishPrompt();
    await tick();
    const offer = async () => {
      supervisor.addFirstmateCard({
        id: "settle",
        requiredActions: [],
        taskId,
        title: "Settle",
        body: "<p>Pick the course to take.</p><p>Both keep the crew on schedule.</p>",
        actions: [{ id: "land", label: "Land locally", default: true, effect: SETTLE_MERGE }],
      });
      await tick();
      const body =
        cards().find((card) => card.taskId === taskId && card.actions.length > 0)?.body ?? "";
      return [...body.matchAll(/data-followup="(\w+)"/g)].map((row) => row[1]);
    };
    expect(await offer()).toEqual(["hold"]);
    expect(tasks.graph.blockerRefusal(taskId)).toBeDefined();
    seedDelivery(tasks, taskId, {
      override: { words: "merge it, the key can wait", holds: ["waits"], until: "task", at: 1 },
    });
    expect(tasks.graph.blockerRefusal(taskId)).toBeUndefined();
    expect(await offer()).toEqual(["backlog"]);
  });
});
