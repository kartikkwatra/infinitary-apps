import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  api,
  gate,
  model,
  placedWorldHooks,
  said,
  world,
} from "../../../tests/helpers/placedWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CONTRACT_CHANGES } from "../connection/contractChanges";

/**
 * The rule (outside issue #2738): after the app on a computer that runs work
 * restarts, whatever moment of its return a message for one of its tasks
 * comes at, the message waits until the conversation is open again, reaches
 * it once with no attempt spent, and the task stays open.
 *
 * Bounded: each step of the return the home asks that computer for, held
 * before it is asked and once it is answered, against each thing that sends
 * waiting messages. Both computers, their connection, the crew's lanes and Pi
 * are real; only the model's endpoint stands in.
 */

// Integration budget (docs/test-cohorts/words-at-a-computers-return.md): the slowest case restarts
// the computer six times over a real connection.
vi.setConfig({ testTimeout: 15_000 });
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
placedWorldHooks({ now: Date.now, reset: () => vi.restoreAllMocks() });

const TASK = "t-footer";
const CUT = "t-header";
const STEPS = ["inf:session:roster", "inf:session:personal", "inf:session:open"] as const;
const MOMENTS = STEPS.flatMap((step) => [
  { step, when: "asked" as const },
  { step, when: "answered" as const },
]);
/** What sends the waiting message: itself, the minute's sweep, or the last events of a turn the restart cut. */
const SENDERS = ["the captain's message", "the minute's sweep", "another task's events"] as const;

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const until = (holds: () => boolean, what: string) =>
  vi.waitFor(() => expect(holds(), what).toBe(true), { timeout: 8_000, interval: 10 });

/**
 * Holds the step while the sender's turn runs: words sent too early are refused within it, and
 * words that wait show nothing to wait for, so only time can bound it.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

describe("a message for a task whose computer's app restarted", () => {
  it.each(SENDERS)(
    "reaches its conversation once at every moment of the return: %s",
    async (sender) => {
      vi.stubEnv("HOME", scratchDir("infinitary-return-computer-"));
      const personal = scratchDir("infinitary-return-home-");
      put(join(personal, "AGENTS.md"), "Rule 0.\n");
      const at = await world(undefined, { personal: { home: personal } });
      const home = at.home();
      let holding: ReturnType<typeof gate> | undefined;
      model((request) =>
        said(request).includes("Fix the header.") && holding
          ? { text: "Never finished.", held: holding.held }
          : { text: "Done." },
      );
      await at.start(TASK);
      await at.start(CUT, "Fix the header.");
      const idle = (task: string) => home.tasks.get(task)?.activity === "idle";
      await until(() => idle(TASK) && idle(CUT), "both first turns");

      let prompts = 0;
      // Whether the home's set crossed in this return, and any open of the task asked before it.
      let brought = false;
      let early = 0;
      let hold: ((channel: string, when: "asked" | "answered") => Promise<void>) | undefined;
      const ask = home.devices.ask.bind(home.devices);
      vi.spyOn(home.devices, "ask").mockImplementation(async (device, channel, args, options) => {
        const task = (args as { task?: string }[] | undefined)?.[0]?.task;
        const held = channel === "inf:session:open" && task !== TASK ? undefined : hold;
        if (channel === "inf:session:prompt" && task === TASK) prompts += 1;
        if (channel === "inf:session:open" && task === TASK && !brought) early += 1;
        await held?.(channel, "asked");
        const answer = await ask(device, channel, args, options);
        if (channel === "inf:session:personal") brought = true;
        await held?.(channel, "answered");
        return answer;
      });
      let events: ReturnType<typeof gate> | undefined;
      const answer = home.placed.answer.bind(home.placed);
      vi.spyOn(home.placed, "answer").mockImplementation(async (device, channel, request) => {
        if (channel === "inf:work:events") await events?.held;
        return answer(device, channel, request);
      });

      for (const [index, moment] of MOMENTS.entries()) {
        const words = `Message ${index + 1}.`;
        const where = `${moment.step} ${moment.when}`;
        const write = () => home.supervisor.steer.steerCrewmate(TASK, words, "captain");
        if (sender === "another task's events") {
          holding = gate();
          const asked = api.requests.length;
          await home.supervisor.steer.steerCrewmate(CUT, "Fix the header.", "captain");
          await until(() => api.requests.length > asked, "the turn to cut");
          events = gate();
        }
        await at.stopComputer();
        await until(() => !home.devices.inReach(at.deviceId), "the computer gone");
        holding?.open();
        holding = undefined;
        // The home's set changed meanwhile, so the return sends it.
        put(join(personal, "AGENTS.md"), `Rule ${index + 1}.\n`);
        if (sender !== "the captain's message") await write();
        const from = api.requests.length;
        prompts = 0;
        brought = false;
        early = 0;
        let reached = false;
        hold = async (channel, when) => {
          if (reached || channel !== moment.step || when !== moment.when) return;
          reached = true;
          if (sender === "the captain's message") void write();
          else if (sender === "the minute's sweep")
            void home.supervisor.watch.sweepInbox(Date.now());
          else events?.open();
          await settle();
        };
        await at.restartComputer();
        const heard = () =>
          api.requests.slice(from).filter((request) => {
            const last = JSON.stringify(request.body.messages?.at(-1) ?? "");
            return last.includes(words);
          }).length;
        await until(
          () => home.tasks.get(TASK)?.status !== "active" || (heard() > 0 && idle(TASK)),
          `${where}: the message told`,
        );
        hold = undefined;
        expect(reached, where).toBe(true);
        expect(home.tasks.get(TASK)?.status, where).toBe("active");
        expect(heard(), where).toBe(1);
        // Asked of that computer once: it waited here, never sent early and refused there.
        expect(prompts, where).toBe(1);
        // A conversation opened before the home's set crossed would read the earlier one.
        expect(early, where).toBe(0);
        expect(home.inbox.allFor(TASK), where).toEqual([]);
        await until(() => idle(CUT), `${where}: the other task`);
      }
    },
  );
});

/** The home hears no loss of a computer from here on; answers how many it missed. */
function lossUnnoticed(home: { devices: object }): () => number {
  const devices = home.devices as {
    hear(contact: { deviceId: string; contact: "in-reach" | "gone" }): void;
  };
  const hear = devices.hear.bind(devices);
  let missed = 0;
  vi.spyOn(devices, "hear").mockImplementation((contact) => {
    if (contact.contact === "gone") missed += 1;
    else hear(contact);
  });
  return () => missed;
}

describe("a message for a task whose computer came back before its loss was noticed", () => {
  // Outside issue #2738: a message held during the return goes at once, not at the minute's sweep.
  // A computer that lost power is welcomed again while its old connection still looks open.
  it("goes as soon as the conversation is open again", async () => {
    const at = await world();
    const home = at.home();
    model([{ text: "Started." }, { text: "Read it." }]);
    await at.start(TASK);
    await until(() => home.tasks.get(TASK)?.activity === "idle", "the first turn");
    const unnoticed = lossUnnoticed(home);
    let written = false;
    const ask = home.devices.ask.bind(home.devices);
    vi.spyOn(home.devices, "ask").mockImplementation(async (device, channel, args, options) => {
      if (channel === "inf:session:open" && !written) {
        written = true;
        void home.supervisor.steer.steerCrewmate(TASK, "Fix the header too.", "captain");
        await settle();
      }
      return ask(device, channel, args, options);
    });
    await at.restartComputer();
    await until(() => home.tasks.get(TASK)?.outcome === "Read it.", "the message told");
    expect({ unnoticed: unnoticed(), written }).toEqual({ unnoticed: 1, written: true });
    expect(home.tasks.get(TASK)?.status).toBe("active");
    expect(home.inbox.allFor(TASK)).toEqual([]);
  });

  it("goes as soon as the home took what a conversation still open there did meanwhile", async () => {
    const at = await world();
    const home = at.home();
    const working = gate();
    model((request) =>
      said(request).includes("Fix the header too.")
        ? { text: "Read it." }
        : { text: "Started.", held: working.held },
    );
    const asked = api.requests.length;
    await at.start(TASK);
    await until(() => api.requests.length > asked, "the turn there");
    const unnoticed = lossUnnoticed(home);
    await home.drop();
    working.open();
    await settle();
    let written = false;
    const answer = home.placed.answer.bind(home.placed);
    vi.spyOn(home.placed, "answer").mockImplementation(async (device, channel, request) => {
      if (channel === "inf:work:events" && !written) {
        await until(() => home.placed.conversationOpen(at.deviceId, TASK), "its new list");
        written = true;
        void home.supervisor.steer.steerCrewmate(TASK, "Fix the header too.", "captain");
        await settle();
      }
      return answer(device, channel, request);
    });
    await home.listen();
    await until(() => home.tasks.get(TASK)?.outcome === "Read it.", "the message told");
    expect(unnoticed()).toBeGreaterThan(0);
    expect(written).toBe(true);
    expect(home.tasks.get(TASK)?.status).toBe("active");
    expect(home.inbox.allFor(TASK)).toEqual([]);
  });
});

/** The refusal's words, as every version sends them. */
const NOT_OPEN = "No conversation is open for this task here.";

describe("a message that computer refuses because no conversation is open there", () => {
  // Outside issue #2738: the refusal means not open yet, from a computer that
  // marks it and from an older one that sends its words alone.
  it.each(["this version", "a version before the mark"])(
    "goes back unspent and reaches the conversation opened next: %s",
    async (version) => {
      const older = version !== "this version";
      const at = await world(
        undefined,
        older
          ? {
              changes: CONTRACT_CHANGES.names.filter(
                (change) => change !== "conversation-not-open",
              ),
            }
          : {},
      );
      const home = at.home();
      model([{ text: "Started." }, { text: "Read it." }]);
      await at.start(TASK);
      await until(() => home.tasks.get(TASK)?.activity === "idle", "the first turn");
      const refusals: Error[] = [];
      const reparked: number[] = [];
      const ask = home.devices.ask.bind(home.devices);
      vi.spyOn(home.devices, "ask").mockImplementation(async (device, channel, args, options) => {
        if (channel !== "inf:session:prompt" || refusals.length > 0)
          return ask(device, channel, args, options);
        // Named for a task that computer holds nothing of, the order meets its own refusal there.
        const [order] = args as [{ task: string }];
        try {
          return await ask(device, channel, [{ ...order, task: "t-unopened" }], options);
        } catch (caught) {
          const refusal = older ? new Error((caught as Error).message) : (caught as Error);
          refusals.push(refusal);
          throw refusal;
        }
      });
      const repark = home.inbox.reparkUndelivered.bind(home.inbox);
      vi.spyOn(home.inbox, "reparkUndelivered").mockImplementation((ids) => {
        repark(ids);
        for (const id of ids) reparked.push(home.inbox.get(id)?.attempts ?? -1);
      });
      const requests = api.requests.length;
      await home.supervisor.steer.steerCrewmate(TASK, "Fix the header too.", "captain");
      await until(
        () =>
          home.tasks.get(TASK)?.status !== "active" || home.tasks.get(TASK)?.outcome === "Read it.",
        "the message told",
      );
      expect(refusals.map((refusal) => refusal.message)).toEqual([NOT_OPEN]);
      expect(home.tasks.get(TASK)?.status).toBe("active");
      expect(reparked).toEqual([0]);
      expect(api.requests.slice(requests).map(said)).toEqual([
        expect.stringContaining("Fix the header too."),
      ]);
      expect(home.inbox.allFor(TASK)).toEqual([]);
    },
  );
});

describe("a message its computer refused as the task closed", () => {
  // Outside issue #2738: a refused message was counted as read, so nothing
  // said the person's words never arrived.
  it("is said on the timeline as never delivered", async () => {
    const at = await world();
    const home = at.home();
    model([{ text: "Started." }]);
    await at.start(TASK);
    await until(() => home.tasks.get(TASK)?.activity === "idle", "the first turn");
    at.refuseWorkOrders("Its disk is full.");
    await home.supervisor.steer.steerCrewmate(TASK, "Fix the header too.", "captain");
    await until(() => home.tasks.get(TASK)?.status !== "active", "the close");
    const undelivered = home.tasks
      .timeline(TASK)
      .filter((event) => (event.data as { undelivered?: number } | null)?.undelivered);
    expect(undelivered.map((event) => event.text)).toEqual([
      expect.stringContaining("Fix the header too."),
    ]);
  });
});
