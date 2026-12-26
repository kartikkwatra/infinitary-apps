import type { BatchChange } from "@shared/batches";
import { expect, it } from "vitest";
import { failed, id, REPO, setup } from "../../../tests/helpers/batchesHarness";
import type { ForgePull } from "../forge";

// Intent: INF-17141's proposal A, "Batches.revise answers at once, without taking a turn, when
// the batch record names the task nowhere and no write for that task is waiting", with its named
// risk, "an approval for the same task that is queued at that moment". The rules, in plain words:
// 1. However approvals, withdrawals and confirmed stories of one task interleave with passes,
//    its place in line ends as if each had taken effect in the order it was asked.
// 2. A story confirmed while a pass runs answers before that pass ends exactly when the task
//    has no place in line and nothing asked earlier for it still waits.
//
// Bounded check: every sequence of up to 4 events below on the real `Batches`, over a held
// batch whose pull request reads wait until the sequence ends one.

type Event = "approve 1" | "approve 2" | "offer 1" | "offer 2" | "withdraw" | "end";
const EVENTS: readonly Event[] = [
  "approve 1",
  "approve 2",
  "offer 1",
  "offer 2",
  "withdraw",
  "end",
];
const BOUND = 4;

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

type Place = { version: string; title: string } | undefined;

/**
 * The task's place in line after one ask, worked out from docs/forge.md: a version approved
 * again while it waits in line never left it, so it keeps the words its story last gave it.
 */
function after(place: Place, event: Event): Place {
  const [verb, version = ""] = event.split(" ");
  if (verb === "approve")
    return place?.version === version ? place : { version, title: "as approved" };
  if (verb === "withdraw") return undefined;
  return place?.version === version ? { version, title: "as revised" } : undefined;
}

function* sequences(length: number): Generator<Event[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const head of sequences(length - 1)) for (const event of EVENTS) yield [...head, event];
}

it(`keeps every ask of one task in order over every sequence of up to ${BOUND} events`, async () => {
  const home = setup();
  const member: BatchChange = {
    taskId: "t-parser",
    branch: "inf/parser-dates",
    head: id("parser"),
    title: "fix(parser): read dates with a time zone",
    body: "",
    at: 1_000,
  };
  await home.approve(member);
  await home.pass();
  home.host.report([failed("build")]);
  await home.pass();
  expect(home.open().hold).toMatchObject({ reason: "checks" });

  /** The reads of the batch's pull request the host has yet to answer: one while a pass runs. */
  const reading: (() => void)[] = [];
  const pull = home.forge.pull?.bind(home.forge);
  if (!pull) throw new Error("the stand-in host reads pull requests");
  home.forge.pull = async (number: number): Promise<ForgePull> => {
    await new Promise<void>((resolve) => reading.push(resolve));
    return pull(number);
  };
  const end = async () => {
    reading.shift()?.();
    await settle();
  };

  const broken: string[] = [];
  let cases = 0;
  let early = 0;
  for (let length = 1; length <= BOUND; length++)
    for (const sequence of sequences(length)) {
      cases += 1;
      const taskId = `t-${cases}`;
      const change = (version: string, title: string): BatchChange => ({
        taskId,
        branch: `inf/change-${cases}`,
        head: id(`${taskId} ${version}`),
        title,
        body: "",
        at: 2_000,
      });
      const place = (): Place => {
        const entry = home.record().line.find((each) => each.taskId === taskId);
        if (!entry) return undefined;
        return {
          version: entry.head === change("1", "").head ? "1" : "2",
          title: entry.title,
        };
      };
      void home.pass();
      await settle();
      let applied: Place;
      let waiting: Event[] = [];
      for (const event of sequence) {
        if (event === "end") {
          await end();
          applied = waiting.reduce(after, applied);
          waiting = [];
          continue;
        }
        const busy = reading.length > 0;
        const [verb, version = ""] = event.split(" ");
        let answered = false;
        const asked =
          verb === "approve"
            ? home.approve(change(version, "as approved"))
            : verb === "withdraw"
              ? home.batches.withdraw(REPO, taskId)
              : home.batches.revise(REPO, change(version, "as revised"));
        void asked.then(() => {
          answered = true;
        });
        await settle();
        const atOnce = !busy || (verb === "offer" && applied === undefined && waiting.length === 0);
        if (busy && atOnce) early += 1;
        if (answered !== atOnce)
          broken.push(`rule 2: ${event} ${answered ? "ran early" : "waited"} (${sequence})`);
        if (atOnce) applied = after(applied, event);
        else waiting.push(event);
      }
      while (reading.length) await end();
      const expected = waiting.reduce(after, applied);
      if (JSON.stringify(place()) !== JSON.stringify(expected))
        broken.push(`rule 1: ${JSON.stringify(place())} (${sequence})`);
      const left = home.batches.withdraw(REPO, taskId);
      await settle();
      while (reading.length) await end();
      await left;
    }
  expect(broken.slice(0, 20)).toEqual([]);
  // 6 + 6² + 6³ + 6⁴ sequences.
  expect(cases).toBe(1_554);
  expect(early).toBeGreaterThan(0);
}, 120_000);
