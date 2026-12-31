import type { DeviceSystem } from "@shared/devices";
import type { RoomShort } from "@shared/placement";
import type { ResourceMemory } from "@shared/resources";
import { describe, expect, it } from "vitest";
import { memoryUsedBytes } from "../placed/memoryUsed";
import {
  evaluatePlacement,
  type PlacementCandidate,
  type PlacementDecision,
  resolvePlacementRequirements,
} from "./placementEngine";

/**
 * INF-18586, from outside issue #929: the captain can start one task that
 * waits for room anyway.
 *
 * The rule, for every case below: the captain's word changes nothing while
 * the ordinary rules choose a computer, a Mac short on memory that can take
 * its one task included. When they choose none, the task
 * starts on the computer with the most room among those refused for room
 * alone, critical memory pressure included, and on no computer refused for
 * anything else. A decision model's wait pick starts on the computer it
 * waits for, and a pick that holds the task starts nothing. Without the
 * word the wait names that same computer and what it is short of.
 *
 * A bounded check: two computers, every pair of the room states and refusals
 * below, with the better model on either one, every pick, and a crewmate at
 * work or nobody at work. The expected
 * answer is worked out here from each state's room, typed by hand.
 */

const HOME = "a".repeat(64);
const MINI = "b".repeat(64);

/** Readings the app saved in its own resource record: a 48 GiB Mac at warning, a 24 GiB Mac at normal. */
const WARNING = {
  totalBytes: 51_539_607_552,
  swapUsedBytes: 10_867_507_200,
  freeBytes: 1_129_660_416,
  purgeableBytes: 32_768,
  fileBackedBytes: 10_819_354_624,
  inactiveBytes: 8_612_773_888,
  speculativeBytes: 27_295_744,
  memoryPressure: "warning",
} satisfies ResourceMemory;
const NORMAL = {
  totalBytes: 25_769_803_776,
  swapUsedBytes: 2_268_006_973,
  freeBytes: 71_958_528,
  purgeableBytes: 64_077_824,
  fileBackedBytes: 2_823_258_112,
  inactiveBytes: 4_542_005_248,
  speculativeBytes: 268_206_080,
  memoryPressure: "normal",
} satisfies ResourceMemory;
const { memoryPressure: _level, ...NO_LEVEL } = NORMAL;

type State = {
  memory: ResourceMemory;
  cpu: { logicalCpus: number; idleFraction: number };
  /** Spare processors and GiB for new work, worked out by hand from the reading. */
  room: { cpu: number; gib: number };
  /** What the computer is short of for a standard task; absent, it has room. */
  short?: RoomShort;
};
const IDLE = { logicalCpus: 15, idleFraction: 0.661_932_802_216_834 };
/*
 * Room by hand: four fifths of the idle processors; installed memory less
 * what is used and a tenth of it kept back, with all of it used from warning up.
 */
const STATES = {
  roomy: {
    memory: NORMAL,
    cpu: { logicalCpus: 10, idleFraction: 0.68 },
    room: { cpu: 5.44, gib: 2.147 },
  },
  "short of processors": {
    memory: NORMAL,
    cpu: { logicalCpus: 10, idleFraction: 0.02 },
    room: { cpu: 0.16, gib: 2.147 },
    short: "processor",
  },
  "short of memory, no level read": {
    memory: NO_LEVEL,
    cpu: { logicalCpus: 10, idleFraction: 0.68 },
    room: { cpu: 5.44, gib: 0.36 },
    short: "memory",
  },
  warning: { memory: WARNING, cpu: IDLE, room: { cpu: 7.94, gib: 0 }, short: "warning" },
  // The record holds no critical reading: real pages, with the level stood in.
  critical: {
    memory: { ...WARNING, memoryPressure: "critical" },
    cpu: IDLE,
    room: { cpu: 7.94, gib: 0 },
    short: "critical",
  },
} satisfies Record<string, State>;
type StateName = keyof typeof STATES;

type Refusal = Partial<PlacementCandidate> & {
  /** Refused by what the task may run on, not by a fact of the computer. */
  bound?: true;
  modelIs?: Partial<NonNullable<PlacementCandidate["model"]>>;
};
/** Everything besides room that refuses a computer, one at a time. */
const REFUSALS = {
  none: {},
  "out of reach": { inReach: false },
  "takes no work": { workEnabled: false },
  "outside its hours": { outsideHours: true },
  "bound elsewhere": { bound: true },
  "another system": { system: "windows" satisfies DeviceSystem },
  "system unknown": { system: undefined },
  "another chip": { chip: "x64" },
  "tool missing": { tools: { git: "unavailable" } },
  "tool unread": { tools: { git: "unknown" } },
  "project access unread": { projectAccess: "unknown" },
  // Compared for room too, so its wait can say room; still refused.
  "project access unanswered": { projectAccess: "unknown", projectUnanswered: true },
  "no project access": { projectAccess: "unavailable" },
  "no model facts": { model: null },
  "the named model is not served": {
    modelIs: { named: { model: "claude-opus-5-5", served: false, exact: false } },
  },
  "waits for the level asked": { modelIs: { requiresReasoningWait: true } },
  "physical computer unread": { physicalComputerId: null },
  "reading too old": { resources: { status: "unknown", reason: "stale" } },
  "no reading": { resources: { status: "unknown", reason: "unsupported" } },
} satisfies Record<string, Refusal>;
type RefusalName = keyof typeof REFUSALS;

const BETTER = ["same", "home", "other"] as const;
const PICKS = {
  "no pick": undefined,
  "start at home": { computerId: null, mode: "start" },
  "start on the other computer": { computerId: "mac-mini", mode: "start" },
  "wait for home": { computerId: null, mode: "wait" },
  "wait for the other computer": { computerId: "mac-mini", mode: "wait" },
  hold: { computerId: null, mode: "hold" },
} satisfies Record<
  string,
  { computerId: string | null; mode: "start" | "wait" | "hold" } | undefined
>;

/** Who is at work: somewhere nobody identified, so no Mac takes its one task, or nobody. */
const AT_WORK = { someone: [null], nobody: [] } satisfies Record<string, (string | null)[]>;

type Side = { state: StateName; refusal: RefusalName };
type Case = {
  home: Side;
  other: Side;
  better: (typeof BETTER)[number];
  pick: keyof typeof PICKS;
  atWork: keyof typeof AT_WORK;
};
const SIDES: Side[] = (Object.keys(STATES) as StateName[]).flatMap((state) =>
  (Object.keys(REFUSALS) as RefusalName[]).map((refusal) => ({ state, refusal })),
);

function candidate(computerId: string | null, side: Side, rank: number): PlacementCandidate {
  const { memory, cpu } = STATES[side.state];
  const { bound: _bound, modelIs, ...refused }: Refusal = REFUSALS[side.refusal];
  const used = memoryUsedBytes(memory);
  if (used === undefined) throw new Error(`The ${side.state} reading gives no memory figure.`);
  return {
    computerId,
    physicalComputerId: computerId === null ? HOME : MINI,
    inReach: true,
    workEnabled: true,
    system: "macos",
    chip: "arm64",
    tools: { git: "available" },
    projectAccess: "available",
    resources: {
      status: "fresh",
      ageMs: 50,
      memoryUsedBytes: used,
      observation: {
        epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
        sequence: 1,
        status: "sampled",
        sampleMs: 1951.6,
        cpu,
        memory,
      },
    },
    model: {
      result: {
        choice: {
          provider: "anthropic-claude",
          id: rank ? "claude-sonnet-5-5" : "claude-opus-5-5",
        },
        bucket: "high",
        rule: "R1a",
      },
      reasons: [],
      preferenceRank: rank,
      requiresReasoningWait: false,
      ...modelIs,
    },
    ...refused,
  };
}

const requirements = resolvePlacementRequirements({
  home: { system: "macos", chip: "arm64" },
  project: { profile: "standard", systems: ["macos"], chips: ["arm64"] },
  workingCopy: true,
});

function decide(at: Case, anyway: boolean): PlacementDecision {
  const pick = PICKS[at.pick];
  const readers = [
    ...(at.home.refusal === "bound elsewhere" ? [] : [null]),
    ...(at.other.refusal === "bound elsewhere" ? [] : ["mac-mini"]),
  ];
  return evaluatePlacement({
    requirements,
    candidates: [
      candidate(null, at.home, at.better === "other" ? 1 : 0),
      candidate("mac-mini", at.other, at.better === "home" ? 1 : 0),
    ],
    reservations: [],
    atWork: AT_WORK[at.atWork],
    approvedBaseReaders: readers,
    ...(pick ? { pick } : {}),
    ...(anyway ? { anyway: true as const } : {}),
  });
}

type Answer =
  /** The ordinary rules choose it, with the word or without. */
  | { starts: string | null }
  /** Only the captain's word starts it, and there. */
  | { waits: true; past?: { computerId: string | null; short: RoomShort } };

/** The rule's own answer. */
function expected(at: Case): Answer {
  const sides = [
    { computerId: null, better: at.better !== "other", ...at.home },
    { computerId: "mac-mini", better: at.better !== "home", ...at.other },
  ].map((side) => ({ ...side, ...(STATES[side.state] as State), clean: side.refusal === "none" }));
  const past = (row: (typeof sides)[number] | undefined): Answer => ({
    waits: true,
    ...(row?.short ? { past: { computerId: row.computerId, short: row.short } } : {}),
  });
  const pick = PICKS[at.pick];
  if (pick?.mode === "hold") return { waits: true };
  const picked = pick && sides.find((side) => side.computerId === pick.computerId);
  // macOS's warning is the one level here that is short of memory and below critical.
  const takesOne = (side: (typeof sides)[number]) =>
    at.atWork === "nobody" && side.short === "warning";
  if (picked?.clean)
    return pick?.mode === "start" || !picked.short || takesOne(picked)
      ? { starts: picked.computerId }
      : past(picked);
  // A computer out of reach may have room once it is back: its pick waits for it.
  if (pick?.mode === "wait" && picked?.refusal === "out of reach") return { waits: true };

  // The better model wins only among the computers that can run the task.
  const served = sides.filter(
    (side) => side.clean && (side.better || !sides.some((each) => each.clean && each.better)),
  );
  const most = served.sort((a, b) => {
    const room = ({ room: { cpu, gib } }: State) => Math.min(cpu / 0.5, gib / 2);
    return (
      room(b) - room(a) || Number(a.short === "critical") - Number(b.short === "critical") || 0
    );
  });
  const roomy = most.find((side) => !side.short) ?? most.find(takesOne);
  return roomy ? { starts: roomy.computerId } : past(most[0]);
}

describe("starting a task that waits for room", () => {
  it("passes room alone, and nothing else, in every case", { timeout: 120_000 }, () => {
    const wrong: unknown[] = [];
    const seen = { starts: 0, past: 0, held: 0 };
    let cases = 0;
    for (const home of SIDES)
      for (const other of SIDES)
        for (const better of BETTER)
          for (const pick of Object.keys(PICKS) as Case["pick"][])
            for (const atWork of Object.keys(AT_WORK) as Case["atWork"][]) {
              const at = { home, other, better, pick, atWork };
              cases += 1;
              const said = expected(at);
              const plain = decide(at, false);
              const word = decide(at, true);
              const start = "starts" in said ? { computerId: said.starts } : undefined;
              const past = "waits" in said ? said.past : undefined;
              seen[start ? "starts" : past ? "past" : "held"] += 1;
              const right =
                plain.chosen?.computerId === start?.computerId &&
                plain.anyway === undefined &&
                plain.roomOnly?.computerId === past?.computerId &&
                plain.roomOnly?.short === past?.short &&
                word.chosen?.computerId === (start ?? past)?.computerId &&
                word.anyway === (past ? true : undefined);
              if (!right)
                wrong.push({
                  at,
                  said,
                  plain: { chosen: plain.chosen?.computerId, roomOnly: plain.roomOnly },
                  word: { chosen: word.chosen?.computerId, anyway: word.anyway },
                });
            }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(cases).toBe(324_900);
    // Each kind of answer is reached, so no case list passes by emptiness.
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(500);
  });
});
