import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "@shared/deviceNames";
import { type InvokeRequest, invokeContract, type WorkInvokeChannel } from "@shared/ipc";
import { requestRepeatsSafely } from "@shared/work";
import { z } from "zod";
import { CHANGE_RECOVERY, changeRecoveryCheck } from "../session/workRecovery";
import { AppendLog, type LineSpot, lineAt } from "../storage/appendLog";

/**
 * What the home keeps of one task's conversation on a computer that runs
 * work, in `crewmates/<task>/placed/` (docs/helper.md, "Work requests"):
 *
 * - `calls.jsonl`, each callback's answer or refusal, kept before it is
 *   returned, so a callback asked again after a drop is answered from here,
 *   read back from the file: memory holds only where each one sits;
 * - `begun.jsonl`, each non-repeatable change's call id, synced to disk
 *   before the change, so a cut answer never repeats its effect;
 * - `state.json`, the newest event kept for good and the newest turn's end,
 *   saved at every model turn's end.
 *
 * A line a quit cut short in either log was never answered or begun: it is
 * read as absent (`AppendLog`).
 */

/** One callback answered, as `calls.jsonl` keeps it. */
export type CallLine = {
  callId: string;
  channel: string;
  /** The newest event the home had taken in when it answered. */
  after: number;
  answer?: unknown;
  error?: string;
  /** A report's words, which a restart here gives its turn again. */
  report?: { text: string; summary?: string; declared?: unknown };
};

const keptStateSchema = z.object({
  kept: z.number().int().nonnegative(),
  ended: z.number().int().nonnegative(),
});

const callLineSchema = z.object({
  callId: z.string(),
  channel: z.string(),
  after: z.number().int().nonnegative(),
  answer: z.unknown().optional(),
  error: z.string().optional(),
  report: z
    .object({ text: z.string(), summary: z.string().optional(), declared: z.unknown().optional() })
    .optional(),
});

export type BrowserRevocation = { device: string; token: string; pageUnknown?: true };

/** The `calls.jsonl` a kept answer's line is in: the task's own, or the one an earlier conversation set aside. */
type CallsFile = { file: string };

/**
 * Where a kept answer's line sits, and the event it was answered after. A
 * task's answers hold what its crewmate's commands read, whole - folder
 * listings, task records, files - so one long conversation's run to tens of
 * megabytes. Held parsed, they take about 1.6 times their size in the script
 * heap, for every task the home loads until it restarts. A report's line is
 * held whole, since a load replays its words (`reports`) and its answer is a
 * line of text.
 */
type KeptCall = LineSpot & { in: CallsFile; after: number; report?: CallLine };

/** The files that count one conversation's events (`setAside`). */
const COUNTED_FILES = ["state.json", "calls.jsonl", "begun.jsonl"] as const;

export class PlacedLedger {
  /**
   * Where each answer in `calls.jsonl` sits, by call id, read once at first
   * use; an answer whose sync is not done yet holds its place as `undefined`.
   */
  private calls: Map<string, KeptCall | undefined> | undefined;
  /** The file this ledger appends to now, which `setAside` moves away. */
  private callsIn: CallsFile;
  /** `begun.jsonl`, read once at the first change. */
  private begun: Set<string> | undefined;
  private readonly callLog: AppendLog;
  private readonly begunLog: AppendLog;

  /** `dir` is the task's `crewmates/<task>/placed/` folder. */
  constructor(private readonly dir: string) {
    this.callLog = new AppendLog(join(dir, "calls.jsonl"), 0o644);
    this.begunLog = new AppendLog(join(dir, "begun.jsonl"), 0o644);
    this.callsIn = { file: this.callLog.file };
  }

  /** Where the callbacks' answers are kept, which retention rewrites in place (`rewriteOutsideData`). */
  get callsFile(): string {
    return this.callLog.file;
  }

  /** The newest event kept for good and the newest turn's end kept; none before the first. */
  place(): z.infer<typeof keptStateSchema> {
    try {
      return keptStateSchema.parse(JSON.parse(readFileSync(join(this.dir, "state.json"), "utf8")));
    } catch {
      return { kept: 0, ended: 0 };
    }
  }

  /** Saves the place at a model turn's end, whole or not at all; throws when it cannot. */
  keepPlace(kept: number, ended: number): void {
    mkdirSync(this.dir, { recursive: true });
    const next = join(this.dir, "state.json.next");
    writeFileSync(next, `${JSON.stringify({ kept, ended })}\n`);
    renameSync(next, join(this.dir, "state.json"));
  }

  /**
   * Sets what it counted of an earlier conversation aside into `to` - its
   * place, and the answers and changes kept under it, whose `after` numbers
   * that conversation's events - so a restart here reads none of it. The
   * answers and changes already kept are still answered from where they
   * went, so a callback asked again in this run is still answered once. The
   * marks about the conversation held there now, such as `refused`, stay.
   */
  setAside(to: string): void {
    this.read();
    this.readBegun();
    mkdirSync(to, { recursive: true });
    for (const name of COUNTED_FILES) {
      const from = join(this.dir, name);
      if (!existsSync(from)) continue;
      renameSync(from, join(to, name));
      if (name === "calls.jsonl") this.callsIn.file = join(to, name);
    }
    this.callsIn = { file: this.callLog.file };
  }

  /**
   * Marks, or clears, that the conversation held there was refused words
   * here (`PlacedSessions.refuseHeld`): kept across this Mac's restarts, so
   * the next open there opens anew instead of reattaching to it.
   */
  keepRefused(refused: boolean): void {
    this.keepMark("refused", refused ? "" : undefined);
  }

  /**
   * The task's stay this ledger counts (docs/helper.md, "A task's stay"):
   * a ledger kept before stays were numbered counts the stay a record from
   * then reads as, the first.
   */
  stay(): number {
    try {
      const stay = Number.parseInt(readFileSync(join(this.dir, "stay"), "utf8"), 10);
      return Number.isSafeInteger(stay) && stay > 0 ? stay : 1;
    } catch {
      return 1;
    }
  }

  /** Marks the ledger as `stay`'s, before anything of that stay is kept in it. */
  keepStay(stay: number): void {
    this.keepMark("stay", `${stay}\n`);
  }

  /**
   * Moves the whole ledger to `to`, or, when that fails, empties it in
   * place; answers whether the ledger's folder is gone, with what failed
   * logged.
   */
  leave(to: string, log: (problem: unknown) => void): boolean {
    try {
      if (existsSync(this.dir)) renameSync(this.dir, to);
      return true;
    } catch (caught) {
      log(caught);
    }
    try {
      rmSync(this.dir, { recursive: true, force: true });
      return true;
    } catch (caught) {
      log(caught);
      return false;
    }
  }

  /** Writes a marker file holding `content`, or removes it when `content` is undefined. */
  private keepMark(name: string, content: string | undefined): void {
    const file = join(this.dir, name);
    if (content === undefined) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(file, content);
  }

  private hasMark(name: string): boolean {
    return existsSync(join(this.dir, name));
  }

  /** Whether the conversation held there was refused words here (`keepRefused`). */
  refused(): boolean {
    return this.hasMark("refused");
  }

  /**
   * Marks, or clears, that the place was taken up from that computer's count
   * and no event was taken since (`PlacedSessions.takeCount`): kept across
   * this Mac's restarts, so a batch sent again then is taken, not skipped.
   */
  keepCounted(counted: boolean): void {
    this.keepMark("counted", counted ? "" : undefined);
  }

  /** Whether the place was taken up from that computer's count, with nothing taken since (`keepCounted`). */
  counted(): boolean {
    return this.hasMark("counted");
  }

  /**
   * Marks, or clears, that the completions counted before the place was
   * taken up from that computer's count were lost (`PlacedSessions.takeCount`):
   * kept across this Mac's restarts until the next completion is taken.
   */
  keepObservationsLost(lost: boolean): void {
    this.keepMark("observations-lost", lost ? "" : undefined);
  }

  /** Whether completions were lost before the next one taken (`keepObservationsLost`). */
  observationsLost(): boolean {
    return this.hasMark("observations-lost");
  }

  /** A confirmed fresh shell sent without a browser; invalidated before dispatch can replace its grant. */
  keepBrowserlessGrant(device: string | undefined): void {
    const file = join(this.dir, "browserless-grant");
    if (device === undefined) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(`${file}.next`, device);
    renameSync(`${file}.next`, file);
  }

  browserlessGrant(): string | undefined {
    const file = join(this.dir, "browserless-grant");
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  }

  /** Kept before asking for a legacy close: a lost reply does not tell whether it revoked the key. */
  keepBrowserRevocation(revocation: BrowserRevocation | undefined): void {
    const file = join(this.dir, "browser-revocation");
    if (revocation === undefined) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(`${file}.next`, JSON.stringify(revocation));
    renameSync(`${file}.next`, file);
  }

  browserRevocation(): BrowserRevocation | undefined {
    const file = join(this.dir, "browser-revocation");
    return existsSync(file)
      ? z
          .object({
            device: z.string(),
            token: z.string(),
            pageUnknown: z.literal(true).optional(),
          })
          .parse(JSON.parse(readFileSync(file, "utf8")))
      : undefined;
  }

  /**
   * The answer kept under `callId`, read back from its file off the main
   * thread; undefined at once while none is kept, so its caller knows in the
   * same step whether to do the callback. A line that can no longer be read
   * rejects, so nothing is done again over an answer the file held.
   */
  answered(callId: string): Promise<CallLine> | undefined {
    const kept = this.read().get(callId);
    if (!kept) return undefined;
    return kept.report ? Promise.resolve(kept.report) : this.readBack(callId, kept);
  }

  /** Every answer kept, in the order they were first kept. */
  lines(): Promise<CallLine[]> {
    const kept = [...this.read()].flatMap(([callId, call]) => (call ? [callId] : []));
    return (async () => {
      const lines: CallLine[] = [];
      for (const callId of kept) {
        const line = await this.answered(callId);
        if (line) lines.push(line);
      }
      return lines;
    })();
  }

  /** The reports kept with answers given after the event `since` or at it, in the order they were first kept. */
  reports(since: number): CallLine[] {
    return [...this.read().values()].flatMap((kept) =>
      kept?.report && kept.after >= since ? [kept.report] : [],
    );
  }

  private async readBack(callId: string, kept: KeptCall): Promise<CallLine> {
    const line = await callLineAt(kept);
    if (line?.callId === callId) return line;
    // Written again whole without `reread`, or set aside while it was read:
    // where its line sits now is read again once.
    if (kept.in === this.callsIn) this.calls = undefined;
    const again = this.read().get(callId);
    const reread = again && (await callLineAt(again));
    if (reread?.callId === callId) return reread;
    throw new Error(
      "This call's answer was kept but can no longer be read, so it is not done again.",
    );
  }

  /**
   * Kept before it is returned, so a callback asked again is answered from
   * here: written before this returns, and answered from here once the
   * promise resolves, when it is synced. A read or write that fails throws
   * here; a sync that fails rejects.
   */
  keep(line: CallLine): Promise<void> {
    const calls = this.read();
    const into = this.callsIn;
    const {
      spots: [spot],
      synced,
    } = this.callLog.appendThenSync([line]);
    // A later answer's sync can finish first: this one takes its place in
    // keep order now, as its line does in the file, and is answered once synced.
    if (!calls.has(line.callId)) calls.set(line.callId, undefined);
    return synced.then(() => {
      if (spot) calls.set(line.callId, keptCall(into, spot, line));
    });
  }

  /** `calls.jsonl` was rewritten in place: it is read again at its next use. */
  reread(): void {
    this.calls = undefined;
  }

  /** Synced before a non-repeatable change; a cut answer must never repeat its effect. */
  begin(channel: WorkInvokeChannel, request: Record<string, unknown>): void {
    if (invokeContract[channel].effect !== "change" || requestRepeatsSafely(channel)) return;
    const begun = this.readBegun();
    const callId = request.callId as string;
    if (begun.has(callId)) {
      const [action, result] = CHANGE_RECOVERY[channel] ?? [
        "updating this task",
        "the change may already be recorded",
      ];
      throw new Error(
        `${HOME.The} stopped while ${action}, so ${result}. ${changeRecoveryCheck(channel)}`,
      );
    }
    // Synced before the change: a mark a crash cut short was never synced, so no effect followed it.
    this.begunLog.append([callId]);
    begun.add(callId);
  }

  private readBegun(): Set<string> {
    this.begun ??= new Set(
      this.begunLog.read((value) => {
        const parsed = z.string().safeParse(value);
        return parsed.success ? parsed.data : undefined;
      }),
    );
    return this.begun;
  }

  private read(): Map<string, KeptCall | undefined> {
    if (this.calls) return this.calls;
    const calls = new Map<string, KeptCall | undefined>();
    const into = this.callsIn;
    this.callLog.scan(callLineOf, (call, spot) => {
      calls.set(call.callId, keptCall(into, spot, call));
    });
    this.calls = calls;
    return calls;
  }
}

function callLineOf(value: unknown): CallLine | undefined {
  const parsed = callLineSchema.safeParse(value);
  return parsed.success ? (parsed.data as CallLine) : undefined;
}

function keptCall(into: CallsFile, spot: LineSpot, line: CallLine): KeptCall {
  return { ...spot, in: into, after: line.after, ...(line.report ? { report: line } : {}) };
}

/** The answer a kept call's line holds now, read from its file; undefined when it no longer holds one. */
async function callLineAt(kept: KeptCall): Promise<CallLine | undefined> {
  return callLineOf(await lineAt(kept.in.file, kept));
}

/** The words of a report, kept with its answer so a restart here gives its turn them again. */
export function reportOf(
  channel: WorkInvokeChannel,
  request: unknown,
): Pick<CallLine, "report"> | Record<string, never> {
  if (channel !== "inf:work:report") return {};
  const { text, summary, declared } = request as InvokeRequest<"inf:work:report">[0];
  return {
    report: {
      text,
      ...(summary !== undefined ? { summary } : {}),
      ...(declared !== undefined ? { declared } : {}),
    },
  };
}
