import { join } from "node:path";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { type PlacedEvent, type PlacedRosterTask, workOrders } from "@shared/work";
import { describe, expect, it } from "vitest";
import { computerSelectors } from "../../../tests/helpers/accountSelectors";
import { freshDatabase } from "../../../tests/helpers/database";
import { fakeBinding } from "../../../tests/helpers/fakeSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { crewmateSessionSpec } from "../orchestrator/crewSession";
import { appPathsFor } from "../paths";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import type { ModelSession } from "../session/session";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { PlacedSessions } from "./placedSessions";
import { WorkDevices } from "./workDevices";

/**
 * The rule (INF-24100): whenever the home last read what a computer that runs
 * work runs, and whatever that computer did since, a conversation the home
 * opens there again reads as working while the newest turn the home knows of
 * runs, and never for a turn whose end it took. Its source is a defect: a task
 * that rested waiting for its batch read Working again, for a turn its old
 * list named and which had long ended, and messages waited for that turn.
 *
 * Bounded: two turns with other events around them, every moment the list was
 * read, every moment the home let the conversation go and opened it again, and
 * every moment that computer had reached by then. The home is the real
 * `PlacedSessions`; the computer answers its orders at the connection in the
 * contract's shapes (src/shared/work.ts).
 */

const THERE = "work-computer";
const TASK = "t-footer";
const OTHER: PlacedEvent = { type: "background_work_changed" };
const started = (turn: number): PlacedEvent => ({
  type: "turn_started",
  turn,
  orderId: `prompt:${turn}`,
});
const ended = (turn: number): PlacedEvent => ({
  type: "turn_ended",
  turn,
  outcome: "done",
  orderId: `prompt:${turn}`,
  undelivered: [],
});
const HISTORY: readonly PlacedEvent[] = [started(1), OTHER, ended(1), OTHER, started(2), ended(2)];
/** The turn that runs once that many of the events above happened. */
const RUNS = [0, 1, 1, 0, 0, 2, 0] as const;

/**
 * The list named the task's open conversation, only the turn it runs, as for one that computer
 * does not say it holds open, or not the task at all.
 */
type Listed = "open" | "turn only" | "absent";

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** The home after that computer listed its work at `list` events. */
async function homeListing(listed: Listed, list: number, paths: ReturnType<typeof appPathsFor>) {
  /** How many events that computer has reached. */
  let at = list;
  const state = () => ({
    sessionId: "session-1",
    backend: "pi" as const,
    controlProfile: PI_CONTROL_PROFILE,
    streaming: RUNS[at] !== 0,
  });
  const row = (): PlacedRosterTask => {
    const turn = RUNS[at];
    return {
      task: TASK,
      open: listed === "open",
      closed: false,
      seq: at,
      ...(turn ? { running: { turn, orderId: `prompt:${turn}` } } : {}),
      ...(listed === "open" ? { state: state() } : {}),
    };
  };
  const answer = async (channel: string): Promise<unknown> => {
    if (channel === "inf:session:roster")
      return workOrders[channel].response.parse({
        tasksDir: join("/there", "tasks"),
        tasks: listed === "absent" ? [] : [row()],
      });
    if (channel === "inf:session:open")
      return workOrders[channel].response.parse({ state: state() });
    if (channel === "inf:session:detach")
      return workOrders[channel].response.parse({ ok: true, letGo: RUNS[at] === 0 });
    if (channel === "inf:session:copy")
      return workOrders[channel].response.parse({ files: [], more: false });
    return new Promise(() => {});
  };
  const db = freshDatabase();
  const tasks = new TaskService({ db, now: () => Date.now() });
  seedTask(tasks, { id: TASK, title: "Footer", status: "idle", deviceId: THERE });
  const devices = new WorkDevices();
  let contact: (heard: { deviceId: string; contact: "in-reach" | "gone" }) => void = () => {};
  devices.attach({
    ask: (_deviceId, channel) => answer(channel),
    onWorkDevice: (listener) => {
      contact = listener;
      return () => {};
    },
    onViewDevice: () => () => {},
    welcomedNow: () => ({
      versions: [
        [THERE, { contract: PROTOCOL_VERSION, takesWork: true, changes: ["app-command-tool"] }],
      ],
      work: [],
      views: [],
    }),
  });
  const accountSelectors = computerSelectors(() => null);
  const placed = new PlacedSessions({
    selectors: () => accountSelectors,
    tasks,
    paths,
    devices,
    profiles: { pi: PI_CONTROL_PROFILE },
    deviceName: () => "Work computer",
    projectName: () => undefined,
    broadcastEvent: () => {},
    now: () => Date.now(),
    log: () => {},
  });
  let held: ModelSession | undefined;
  const open = async () => {
    held = await placed.factories(THERE)?.pi?.open(
      crewmateSessionSpec(
        paths,
        {
          taskId: TASK,
          machineId: THERE,
          cwd: `/there/${TASK}`,
          model: { provider: "openai-codex", id: "gpt-5.5" },
          appCommandTool: true,
        },
        fakeBinding(),
      ),
    );
    if (!held) throw new Error("no conversation opened there");
    return held;
  };
  placed.serve({
    adopt: async () => {
      await open();
    },
    caughtUp: () => {},
    settled: () => {},
    jobExit: () => {},
    reopened: () => {},
  });
  contact({ deviceId: THERE, contact: "in-reach" });
  await settle();
  return {
    placed,
    open,
    letGo: () => {
      held?.dispose();
      held = undefined;
    },
    /** That computer goes on to `reached` events. */
    reach: (reached: number) => {
      at = reached;
    },
    /** The home takes that computer's events after `from`, up to `to`. */
    take: async (from: number, to: number) => {
      const events = HISTORY.slice(from, to).map((event, index) => ({
        seq: from + index + 1,
        at: 1_798_676_069_256,
        event,
      }));
      if (events.length > 0) await placed.answer(THERE, "inf:work:events", { task: TASK, events });
    },
    close: () => {
      held?.dispose();
      db.close();
    },
  };
}

/** Each moment misread, and how many moments were tried. */
async function misreads(listed: Listed): Promise<{ wrong: string[]; tried: number }> {
  const wrong: string[] = [];
  const paths = appPathsFor(scratchDir("infinitary-placed-turn-there-"));
  let tried = 0;
  for (let list = 0; list <= HISTORY.length; list += 1)
    for (let taken = 0; taken <= HISTORY.length; taken += 1)
      for (let reached = Math.max(list, taken); reached <= HISTORY.length; reached += 1) {
        tried += 1;
        const home = await homeListing(listed, list, {
          ...paths,
          crewmatesDir: join(paths.crewmatesDir, `${tried}`),
        });
        const where = `listed at ${list}, let go at ${taken}, opened again at ${reached}`;
        const reads = (when: string, works: boolean, runs: boolean) => {
          if (works !== runs) wrong.push(`${where}, ${when}: ${works ? "works" : "rests"}`);
        };
        try {
          home.reach(Math.max(list, taken));
          await home.take(0, taken);
          home.letGo();
          const known = RUNS[listed === "absent" ? taken : Math.max(list, taken)];
          if (listed !== "open")
            reads("before it opens", home.placed.conversationOpen(THERE, TASK), known !== 0);
          // A list that names no conversation has none this open could be.
          if (listed === "turn only") continue;
          home.reach(reached);
          const session = await home.open();
          // A turn whose start or end is still on its way may read either way until it comes.
          if (known === RUNS[reached]) reads("opened", session.isStreaming(), known !== 0);
          await home.take(taken, reached);
          reads("every event taken", session.isStreaming(), RUNS[reached] !== 0);
          home.reach(HISTORY.length);
          await home.take(reached, HISTORY.length);
          reads("every turn ended", session.isStreaming(), false);
        } finally {
          home.close();
        }
      }
  return { wrong, tried };
}

describe("a conversation the home opens again on a computer that runs work", () => {
  it.each<Listed>(["open", "turn only", "absent"])(
    "works there only while a turn runs, its list naming it: %s",
    async (listed) => {
      expect(await misreads(listed)).toEqual({ wrong: [], tried: 140 });
    },
  );
});
