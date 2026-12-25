import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FreezeIncident, freezeIncidentSchema } from "./freezeRecorder";
import { NATIVE_SAMPLER_SOURCE, READ_NATIVE_STACK } from "./nativeSample";
import { WATCHDOG_SOURCE } from "./watchdog";

// INF-16244: "When a core main-thread stall passes a few seconds with no
// JavaScript frame captured, the freeze recorder keeps a native stack sample
// of the main thread beside the stall, so a wait outside JavaScript names its
// native frames." INF-16226 met one of 48 seconds the record could not name.

/**
 * Two real reports of `/usr/bin/sample` on Electron's main thread, cut to the
 * threads a case reads: one held in a wait, one busy parsing and compressing.
 */
const report = (name: string) =>
  readFileSync(
    join(__dirname, "../../../tests/fixtures/native-sample", `electron-${name}.txt`),
    "utf8",
  );
const WAIT = report("wait");
const BUSY = report("busy");

type NativeStack = NonNullable<FreezeIncident["native"]>;
const readNativeStack = new Function(`${READ_NATIVE_STACK}; return readNativeStack;`)() as (
  text: string,
) => NativeStack | null;

describe("the native stack in a sample's report", () => {
  it("names the wait a stuck main thread is in, innermost first", () => {
    const stack = readNativeStack(WAIT);
    expect(stack?.samples).toBe(89);
    expect(stack?.frames.slice(0, 2)).toEqual([
      { name: "__psynch_cvwait", library: "libsystem_kernel.dylib", samples: 89, offset: 8 },
      { name: "_pthread_cond_wait", library: "libsystem_pthread.dylib", samples: 89, offset: 1024 },
    ]);
    expect(stack?.frames.at(-1)).toEqual({
      name: "start",
      library: "dyld",
      samples: 89,
      offset: 6652,
    });
  });

  it("follows a busy main thread to the innermost function half its stacks share", () => {
    const stack = readNativeStack(BUSY);
    expect(stack?.samples).toBe(87);
    expect(stack?.frames[0]).toEqual({
      name: "v8::String::MakeExternal(v8::String::ExternalOneByteStringResource*)",
      library: "Electron Framework",
      samples: 47,
      offset: 112_088,
    });
    // Machine code V8 made for JavaScript belongs to no library, so it has no offset.
    expect(stack?.frames[3]).toEqual({ name: "???", library: "<unknown binary>", samples: 51 });
  });

  it("gives an unnamed function's place in its library, so its name can be looked up", () => {
    // The same busy report's thread that waits for the inspector's signal.
    const thread = BUSY.slice(BUSY.lastIndexOf("\n    87 Thread_"));
    const stack = readNativeStack(`Call graph:${thread}`);
    expect(stack?.frames.find((frame) => frame.name === "???")).toEqual({
      name: "???",
      library: "Electron Framework",
      samples: 87,
      offset: 0x5f70,
    });
  });

  it("reads nothing from a report with no call graph, as a refused sample leaves", () => {
    expect(readNativeStack("")).toBeNull();
  });
});

const RECORD = "/record/freezes.jsonl";
/** The silence that makes a stall here. */
const LINE_MS = 50;
/** The watchdog looks at least once each line's length, so it has noticed a silence of two. */
const NOTICED_MS = 2 * LINE_MS;
const IN_WAIT = "__psynch_cvwait";
const IN_WORK = "v8::String::MakeExternal(v8::String::ExternalOneByteStringResource*)";

/** One run of `sample`: which stall it was started in, and what the check has had it do. */
type Sampler = {
  stall: number;
  args: string[];
  stderr: EventEmitter;
  finish: (error: Error | null, report: string) => void;
  taken?: "inside" | "after";
  finished?: boolean;
};

/** Who the watchdog hears first once a write that held it ends. */
const HEARD = ["main", "sampler", "clock"] as const;
type Heard = (typeof HEARD)[number];

/**
 * The watchdog's and its sampler's real sources, each a thread, beside a main
 * thread this check moves by hand: the clock and timers are Vitest's, the
 * record is kept in memory so it outlives a killed process, and the inspector
 * and the programs they start answer only when the check says so. A write of
 * the record can hold the watchdog while the other two go on.
 */
class Bench {
  readonly posted: unknown[] = [];
  readonly samplers: Sampler[] = [];
  /** The unanswered request for the JavaScript call path of each stall, by the stall's number. */
  readonly paths = new Map<number, (error: null, answer: unknown) => void>();
  /** The stalls whose call path the watchdog asked for. */
  readonly asked = new Set<number>();
  /** When the watchdog heard each stall end. */
  readonly heardEnd: number[] = [];
  /** Stalls ended so far, which is also the number of the one going on. */
  ended = 0;
  beatAt = 0;
  /** What goes on while the watchdog's next write of the record holds it. */
  duringWrite: (() => void) | undefined;
  private held: Record<Heard, (() => void)[]> | undefined;
  private hear: (message: unknown) => void = () => {};
  private readonly beatClock = new BigInt64Array(new SharedArrayBuffer(32));
  private before: Record<string, unknown> | undefined;

  constructor(private readonly files: Map<string, string>) {
    // Vitest's hrtime starts at zero, again after clearAllTimers, where a computer's never is: the
    // sampler reads a heartbeat of zero as none yet, and would leave the first stall unsampled.
    vi.advanceTimersByTime(1);
    const bench = this;
    this.run(
      WATCHDOG_SOURCE,
      {
        parentPort: {
          on: (_event: string, hear: (message: unknown) => void) => {
            this.hear = hear;
          },
          postMessage: (message: unknown) => this.posted.push(structuredClone(message)),
        },
        workerData: {
          lateMs: 1_000,
          systemMs: 5_000,
          nativeAfterMs: 1_000,
          samplerSource: NATIVE_SAMPLER_SOURCE,
          armed: new Int32Array(new SharedArrayBuffer(4)),
        },
        Worker: class {
          private tell: (message: unknown) => void = () => {};
          constructor(source: string, { workerData }: { workerData: unknown }) {
            const postMessage = (message: unknown) => {
              const copy = structuredClone(message);
              bench.reach("sampler", () => this.tell(copy));
            };
            bench.run(source, { parentPort: { postMessage }, workerData });
          }
          on(event: string, tell: (message: unknown) => void) {
            if (event === "message") this.tell = tell;
          }
          unref() {}
        },
      },
      (work, ms) => setTimeout(() => this.reach("clock", work), ms),
    );
    this.hear({
      record: { path: RECORD, thresholdMs: LINE_MS, maxLines: 500, beatClock: this.beatClock },
    });
  }

  /** Runs one thread's source. */
  private run(
    source: string,
    threads: Record<string, unknown>,
    timer: (work: () => void, ms: number) => unknown = setTimeout,
  ): void {
    const real = createRequire(import.meta.url);
    const ask = (answer: (error: null, answer: unknown) => void) => {
      this.asked.add(this.ended);
      this.paths.set(this.ended, answer);
    };
    const standIns: Record<string, unknown> = {
      "node:worker_threads": threads,
      "node:inspector": {
        Session: class {
          connectToMainThread() {}
          post = (_method: string, _params: unknown, answer: (e: null, a: unknown) => void) =>
            ask(answer);
        },
      },
      "node:child_process": {
        execFile: (
          program: string,
          args: string[],
          _options: unknown,
          finish: Sampler["finish"],
        ) => {
          const stderr = new EventEmitter();
          const sampler: Sampler = { stall: this.ended, args, stderr, finish };
          if (program === "/usr/bin/sample") this.samplers.push(sampler);
          return { stderr, kill: () => this.finish(sampler, new Error("killed")) };
        },
      },
      "node:fs": {
        readFileSync: (path: string) => {
          const text = this.files.get(path);
          if (text === undefined) throw new Error("ENOENT");
          return text;
        },
        openSync: (path: string) => {
          this.files.set(path, "");
          return path;
        },
        writevSync: (file: string, pieces: Buffer[]) => {
          const bytes = Buffer.concat(pieces);
          const during = this.duringWrite;
          this.duringWrite = undefined;
          during?.();
          this.files.set(file, bytes.toString());
          return bytes.length;
        },
        closeSync: () => {},
        renameSync: (from: string, to: string) => {
          this.files.set(to, this.files.get(from) ?? "");
          this.files.delete(from);
        },
      },
    };
    new Function("require", "process", "setTimeout", source)(
      (name: string) => standIns[name] ?? real(name),
      { platform: "darwin", pid: 4242, hrtime: process.hrtime },
      timer,
    );
  }

  /** Something reaches the watchdog, which hears it once no write holds it. */
  private reach(from: Heard, hear: () => void): void {
    if (this.held) this.held[from].push(hear);
    else hear();
  }

  hold(): void {
    this.held = { main: [], sampler: [], clock: [] };
  }

  /** The write ends. What reached the watchdog meanwhile is heard once it has gone on from there. */
  free(first: Heard): void {
    const held = this.held;
    this.held = undefined;
    if (!held) return;
    const order = [first, ...HEARD.filter((from) => from !== first)];
    setTimeout(() => {
      for (const hear of order.flatMap((from) => held[from])) hear();
    }, 0);
  }

  /** The main thread's heartbeat, which ends the stall going on; the next one starts with it. */
  beat(): void {
    const reading = {
      at: process.hrtime.bigint(),
      probeNs: 6_000,
      cpu: { user: 0, system: 0 },
      memory: { major: 0, minor: 0, rss: 0, fsRead: 0, voluntary: 0 },
    };
    Atomics.store(this.beatClock, 0, reading.at);
    this.beatAt = Date.now();
    const before = this.before;
    const stall = this.ended;
    if (before) this.ended += 1;
    this.before = reading;
    this.reach("main", () => {
      if (before) this.heardEnd[stall] = Date.now();
      this.hear({ ...reading, fastestNs: 6_000, ...(before ? { before } : {}) });
    });
  }

  /** The main thread answers a stall's request with the JavaScript it runs then. */
  answer(stall: number): void {
    const answer = this.paths.get(stall);
    this.paths.delete(stall);
    const frames = [{ name: "onStreamRead", file: "stream_base_commons", line: 171, column: 22 }];
    const at = process.hrtime.bigint().toString();
    this.reach("main", () => answer?.(null, { result: { value: { frames, at } } }));
  }

  /** `sample` says its last stack is taken. */
  take(sampler: Sampler): void {
    sampler.taken = sampler.stall === this.ended ? "inside" : "after";
    sampler.stderr.emit("data", "Sampling completed, processing symbols...\n");
  }

  /** `sample` has named its stacks and exits, unless it was stopped before; the first saw a wait, the next one work. */
  finish(sampler: Sampler, stopped: Error | null = null): void {
    sampler.finished = true;
    sampler.finish(stopped, stopped ? "" : sampler === this.samplers[0] ? WAIT : BUSY);
  }

  lines(): FreezeIncident[] {
    return (this.files.get(RECORD) ?? "")
      .split("\n")
      .filter(Boolean)
      .map((text) => freezeIncidentSchema.parse(JSON.parse(text)));
  }
}

/**
 * Everything that can happen next: time passing, one of the parties the
 * watchdog waits on, or its next write of the record holding it for a while.
 */
type Step =
  | "time"
  | "beat"
  | `answer ${number}`
  | `take ${number}`
  | `end ${number}`
  | "hold"
  | `free ${Heard}`;

/** One order of events, played from the start of an app whose main thread has just gone silent. */
class Order {
  readonly files = new Map<string, string>();
  readonly bench = new Bench(this.files);
  readonly answered = new Set<number>();
  /** Whether a write holds the watchdog as the order ends. */
  held = false;
  private freed = false;
  /** What can happen after this order. */
  following: Step[] | undefined;

  constructor(
    readonly steps: readonly Step[],
    private readonly stalls: number,
  ) {
    this.bench.beat();
    this.play([...steps]);
  }

  /** How long the main thread has been silent. */
  silence(): number {
    return Date.now() - this.bench.beatAt;
  }

  private play(left: Step[]): void {
    for (let step = left.shift(); step; step = left.shift()) {
      const [what, which] = step.split(" ");
      if (what === "free") {
        this.held = false;
        this.freed = true;
        this.bench.free(which as Heard);
        return;
      }
      if (what === "hold") {
        this.bench.duringWrite = () => {
          this.held = true;
          this.bench.hold();
          this.play(left);
        };
        continue;
      }
      const place = Number(which);
      const sampler = this.bench.samplers[place];
      if (what === "time") vi.advanceTimersByTime(2_050);
      else if (what === "beat") this.bench.beat();
      else if (what === "answer") {
        this.answered.add(place);
        this.bench.answer(place);
      } else if (sampler && what === "take") this.bench.take(sampler);
      else if (sampler) this.bench.finish(sampler);
      // A freed watchdog hears what waited for it and looks before anything else happens.
      if (this.freed) vi.advanceTimersByTime(NOTICED_MS + 1);
      this.freed = false;
    }
    this.following ??= this.next();
  }

  private next(): Step[] {
    const { bench } = this;
    // One step of time already passes every wait the watchdog has, so two in a row add no order.
    const steps: Step[] = this.steps.at(-1) === "time" ? [] : ["time"];
    if (this.silence() >= LINE_MS && bench.ended < this.stalls) steps.push("beat");
    for (const stall of bench.paths.keys()) steps.push(`answer ${stall}`);
    for (const [place, sampler] of bench.samplers.entries()) {
      if (!sampler.taken) steps.push(`take ${place}`);
      else if (!sampler.finished) steps.push(`end ${place}`);
    }
    if (this.held) steps.push("free main", "free sampler", "free clock");
    return steps;
  }
}

describe("a stall's native sample", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "hrtime"],
      now: new Date("2026-12-20T08:10:46.089Z"),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is asked for once a stall has gone a second with no JavaScript frame read", () => {
    const bench = new Bench(new Map());
    bench.beat();
    vi.advanceTimersByTime(950);
    expect(bench.samplers).toEqual([]);
    vi.advanceTimersByTime(20_000);
    expect(bench.samplers.map((sampler) => sampler.args)).toEqual([
      ["4242", "1", "10", "-file", "/dev/stdout"],
    ]);
    // A process that dies stuck shows the sample was asked for, even with none back.
    expect(bench.lines()).toEqual([
      expect.objectContaining({ status: "started", nativeRequestedAt: expect.any(String) }),
    ]);
  });

  it("is never asked for in a stall whose JavaScript was read", () => {
    const bench = new Bench(new Map());
    bench.beat();
    vi.advanceTimersByTime(60);
    bench.answer(0);
    vi.advanceTimersByTime(20_000);
    expect(bench.samplers).toEqual([]);
  });

  /** Kills the app after an order, and checks what the next start finds and what was counted. */
  function check(order: Order, kept: Set<string>): void {
    const { bench, files, answered } = order;
    const now = Date.now();
    const stalls = bench.ended + (order.silence() >= NOTICED_MS ? 1 : 0);
    vi.clearAllTimers();
    const recovering = new Bench(files);
    const lines = recovering.lines().sort((a, b) => a.at.localeCompare(b.at));
    const counted = [...bench.posted, ...recovering.posted].flatMap((message) => {
      const line = freezeIncidentSchema.safeParse(message);
      return line.success ? [line.data] : [];
    });
    const joined = bench.posted.flatMap((message) =>
      message && typeof message === "object" && "sampled" in message
        ? [freezeIncidentSchema.parse(message.sampled)]
        : [],
    );
    const words = order.steps.join(", ");
    expect(lines, words).toHaveLength(stalls);
    for (const [stall, line] of lines.entries()) {
      const complete =
        stall < bench.ended &&
        (!bench.asked.has(stall) ||
          answered.has(stall) ||
          now - (bench.heardEnd[stall] ?? now) >= 1_000);
      expect(line.status, words).toBe(complete ? "completed" : "interrupted");
      const mine = counted.filter((one) => one.incidentId === line.incidentId);
      expect(mine, words).toHaveLength(1);
      const place = bench.samplers.findIndex((sampler) => sampler.stall === stall);
      const sampler = bench.samplers[place];
      const named = sampler?.finished && sampler.taken === "inside";
      const name = named ? (place === 0 ? IN_WAIT : IN_WORK) : undefined;
      expect(line.native?.frames[0]?.name, words).toBe(name);
      const heard = [...mine, ...joined.filter((one) => one.incidentId === line.incidentId)];
      expect(heard.at(-1)?.native?.frames[0]?.name, words).toBe(name);
      if (name) kept.add(name);
    }
  }

  function everyOrder(from: Step[], length: number, stalls: number): Set<string> {
    const kept = new Set<string>();
    const walk = (steps: Step[]): void => {
      vi.clearAllTimers();
      const order = new Order(steps, stalls);
      if (!order.held) check(order, kept);
      if (steps.length < length) for (const step of order.following ?? []) walk([...steps, step]);
    };
    walk(from);
    return kept;
  }

  // Rule: whatever order a long stall's native sample, its call path and its
  // end come in, and wherever the app is then killed, the stall has one line
  // and is counted once, and both hold its own sample once that is read,
  // unless the stall ended before its last stack was taken.
  it("stays with its own stall, counted once, in every order of eight events and a kill", () => {
    // The orders reach far enough that each of the two stalls kept a sample in some of them.
    expect(everyOrder(["time"], 8, 2)).toEqual(new Set([IN_WAIT, IN_WORK]));
  }, 60_000);

  // INF-17252: the watchdog was stuck in the write of one stall through the
  // whole of the next, longer one.
  it("stays with a stall that came and went while the write before it held the watchdog", () => {
    expect(everyOrder(["hold", "time"], 8, 3)).toEqual(new Set([IN_WAIT, IN_WORK]));
  }, 60_000);

  it("stays with its own stall when a write holds the watchdog partway through", () => {
    expect(everyOrder(["time", "hold"], 7, 3)).toEqual(new Set([IN_WAIT]));
  }, 60_000);

  // Freed while the third stall is going on, the watchdog can notice that one
  // before it hears that the second came and went.
  it("stays with the middle one of three stalls when writing the first held the watchdog", () => {
    expect(everyOrder(["time", "answer 0", "hold"], 8, 3)).toEqual(new Set([IN_WAIT]));
  }, 60_000);
});
