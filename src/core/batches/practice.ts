import { randomBytes } from "node:crypto";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  type BatchChange,
  type BatchMember,
  type BatchRecord,
  repairTrialOf,
} from "@shared/batches";
import type { RepoView } from "@shared/repos";
import { resolvedWorkBranch } from "@shared/workingBranch";
import { gitFailure } from "../workspace/git";
import { KeptAncestry } from "../workspace/projectTags";
import type { BatchesOptions } from "./batches";
import { recordedVersions } from "./branchVersions";
import {
  combine as combineChanges,
  deleteRef,
  fetchDefault,
  LEFT_OUT_WORDS,
  mergedBaseIn,
  PRACTICE_REF_PREFIX,
  pushRef,
  readable,
  versionsClash,
} from "./combine";
import { readingApprovals } from "./heldAnswers";
import {
  carried,
  declarationsOf,
  mergedWith as mergedVersion,
  practiceTold,
  rebuildStands,
  rebuildTold,
  standing,
  toldPractice,
} from "./line";
import { freeOf, goesBehind, without } from "./lineBehind";
import { OwnEdits, type OwnVersion, ownVersion } from "./ownEdits";
import { tellStackMain } from "./rebuild";
import { trialStands } from "./repairSet";
import {
  type PracticeReads,
  practiceBatchKey,
  practiceChangeKey,
  practiceInputsKey,
  type StackDisposition,
  stackPracticeKey,
  stackStands,
} from "./stackPractice";
import { stackRefsStand } from "./stackReplay";
import { BATCH_WORDS } from "./words";

/** Where a practice combine keeps the default branch it read and the version it wrote. */
const PRACTICE_BASE_REF = "refs/infinitary/practice/base";
const PRACTICE_HEAD_REF = "refs/infinitary/practice/head";

/**
 * How many clash answers `BatchPractice` keeps: about twice the reads one practice of a
 * 60-change line asks (each clashing change against the default branch, and against every earlier
 * clashing change and every change that fits, whole and by their own edits), so a pass that size
 * still finds the last pass's answers, while keys of about 300 bytes keep it near three megabytes.
 */
const CLASH_ANSWERS_KEPT = 10_752;

/**
 * `waiting-base`: practice skipped it because of another change it is built on, named by
 * `ahead`, which has not merged: held back while that change is out of line, waiting for it to
 * combine, or left out until it is brought onto that change's version in line; for a pull
 * request stacked on a branch no change in the line or the open batch has, `ahead` names the
 * open task whose branch that is.
 * `clashes`: it clashes on a held batch's early run, where practice tells no rebuild until
 * that run's commit becomes the batch's version.
 * `clashes-branch`: an outside pull request that clashes with the branch work goes into, which
 * no rebuild is told for. `moved`: its pushed branch is no longer at the approved version.
 */
export type PracticeLineState =
  | "fits"
  | "rebuilding"
  | "waiting-repair"
  | "waiting-base"
  | "clashes"
  | "clashes-branch"
  | "moved";

export type BatchPracticeSnapshot = {
  /** The open batch head practiced against, or null when practiced against the default branch alone. */
  onto: string | null;
  /** Whether practice ran against a verified held batch snapshot (never mixing waiting work into it). */
  held: boolean;
  /** Present when practice ran onto a stale held batch's early run, whose commit `onto` names. */
  trial?: true;
  /** The branch work goes into, present only while an entry clashes with it. */
  branch?: string;
  entries: {
    taskId: string;
    head: string;
    state: PracticeLineState;
    ahead?: string;
  }[];
};

export type PracticeOwner = {
  options: Pick<
    BatchesOptions,
    | "stackReplay"
    | "combine"
    | "forgeFor"
    | "branchTask"
    | "live"
    | "merged"
    | "mergedBase"
    | "now"
    | "readApprovals"
    | "approvalsRead"
    | "rebuild"
    | "taskNote"
    | "unmergedBase"
  >;
  approved?: BatchesOptions["approved"];
  record: (repoId: string) => BatchRecord;
  save: (repoId: string, record: BatchRecord) => BatchRecord;
  stillAt: (repo: RepoView) => boolean;
  /** Tell a change's crewmate to rebuild on the open batch's version (`BatchRebuilds.tellRebuild`). */
  tellOpen: (repoId: string, change: BatchChange, reason: string) => void;
  /** Notify listeners when a project's waiting-line practice reading changed. */
  onPracticed?: (repoId: string) => void;
};

/**
 * A change rebuilt while it waits (docs/forge.md, "A change rebuilt while it
 * waits"): while approved changes wait in line, each pass practices the next
 * batch's combine at home - the same combine, onto the open batch's version
 * or the default branch, with the line in the order the next batch takes it,
 * less each change whose approval does not stand and each that waits for one -
 * and the combine itself pushes or checks nothing. Each change it leaves out
 * for a clash has its crewmate told once to rebuild it now: on the default
 * branch for a clash with it alone while no batch is open, on the open
 * batch's version while no waiting change fits, and otherwise on the practice
 * version carrying every waiting change that fits, ahead of it or behind,
 * since it goes behind them all once rebuilt (`carried`). The app publishes
 * that version only then, under a ref that is no branch
 * (`PRACTICE_REF_PREFIX`), and deletes it once no told rebuild names it.
 */
export class BatchPractice {
  /**
   * Cached only in memory: practice repeats after a restart, a changed batch input
   * or a different carrier-ref reading, not for rebuild instructions it just sent.
   */
  private readonly practiced = new Map<string, string>();

  private readonly stacks = new Map<
    string,
    { key: string; outcomes: Map<string, StackDisposition> }
  >();

  private readonly snapshots = new Map<string, BatchPracticeSnapshot>();

  /**
   * Clash answers, of whole versions and of own edits, by folder, both versions, what each is
   * read from and the regenerate setting, for this app run. All but the folder and the setting
   * are commits, which never change, so a practice repeated for a moved
   * default branch or a new approval asks git only about pairs it has not read; a failed read
   * is kept nowhere, so the next pass reads it again.
   */
  private readonly clashes = new KeptAncestry(CLASH_ANSWERS_KEPT);

  private async clash(
    repoDir: string,
    ours: string,
    theirs: string,
    from: string | undefined,
    regenerates: boolean,
  ): Promise<boolean> {
    const key = JSON.stringify([repoDir, ours, theirs, from ?? null, regenerates]);
    return this.kept(key, () => versionsClash(repoDir, ours, theirs, from, regenerates));
  }

  private async kept(key: string, read: () => Promise<boolean>): Promise<boolean> {
    const known = this.clashes.get(key);
    if (known !== undefined) return known;
    const answer = await read();
    this.clashes.keep(key, answer);
    return answer;
  }

  snapshot(repoId: string, record: BatchRecord): BatchPracticeSnapshot | undefined {
    const kept = this.snapshots.get(repoId);
    return kept && practicedOn(record, kept) ? kept : undefined;
  }

  private key(repo: RepoView, record: BatchRecord): string {
    return JSON.stringify([
      repo.path,
      repo.origin,
      earlyRunOf(record)?.head ?? null,
      this.reading(() => stackPracticeKey(record, this.reads(repo))),
    ]);
  }

  /** Each version's answer while one reading shares them (`reading`). */
  private answered: Map<string, boolean> | undefined;

  /**
   * One synchronous reading of a project's approvals: several keys may read every waiting change,
   * and each version's merge question is asked once for them all. Nothing may write inside it, and
   * the next reading asks again.
   */
  private reading<T>(read: () => T): T {
    if (this.answered) return read();
    this.answered = new Map();
    try {
      return readingApprovals(this.host.options, read);
    } finally {
      this.answered = undefined;
    }
  }

  private approved(repo: RepoView, taskId: string, head: string): boolean {
    const asked = `${taskId} ${head}`;
    const answer =
      this.answered?.get(asked) ??
      (!this.host.approved || this.host.approved(taskId, head, repo) === true);
    this.answered?.set(asked, answer);
    return answer;
  }

  private stacksStand(repo: RepoView, members: readonly BatchMember[]): boolean {
    return this.reading(() =>
      stackStands(
        {
          approved: (taskId, head) => this.approved(repo, taskId, head),
          stackReplay: this.host.options.stackReplay,
        },
        repo,
        members,
      ),
    );
  }

  private reads(repo: RepoView): PracticeReads {
    return {
      replay: (child, parent) => this.host.options.stackReplay?.(repo, child, parent),
      approved: (c) => this.approved(repo, c.taskId, c.head),
      merged: (taskId) => this.host.options.merged?.(taskId),
    };
  }

  private stack(repo: RepoView, key: string, child: string) {
    const prior = this.stacks.get(repo.id);
    return prior?.key === key ? prior.outcomes.get(child) : undefined;
  }

  constructor(private readonly host: PracticeOwner) {}

  private readonly stackProbes = new Map<string, string>();

  /** The idle sweep reads a decision, never Git. Only a new input schedules an unresolved practice. */
  stackDisposition(
    repo: RepoView,
    taskId: string,
    childHead: string,
    parentId: string,
    parentHead: string,
    serialize: (job: () => Promise<void>) => Promise<void>,
  ): StackDisposition {
    if (!this.host.options.stackReplay || !this.host.approved) return "recover";
    const record = this.host.record(repo.id);
    const entries = [...(record.open?.members ?? []), ...record.line];
    const child = entries.find((c) => c.taskId === taskId && c.head === childHead);
    if (
      !child?.admission?.parent ||
      child.after !== parentId ||
      declarationsOf(record, child).length > 0 ||
      child.onBatch ||
      child.fork ||
      child.heldBase
    )
      return "recover";
    const parent = entries.find((c) => c.taskId === parentId && c.head === parentHead);
    if (!parent) return "wait";
    if (!this.host.options.stackReplay(repo, child, parent)) return "recover";
    // From here an answer reads the line's approvals all at once. This caller cannot wait for a
    // start's read ahead of them, and asks again at its next look.
    if (this.host.options.approvalsRead?.()) return "wait";
    if (
      !record.open?.stale &&
      record.open?.members.some(
        (c) => c.taskId === taskId && c.head === childHead && c.appliedParent === parentHead,
      ) &&
      this.stacksStand(repo, record.open.members)
    )
      return "carry";
    if (
      record.open?.stale ||
      (record.open?.hold &&
        (record.open.hold.head !== record.open.head ||
          !record.open.members.every((m) => this.host.approved?.(m.taskId, m.head, repo) === true)))
    )
      return "wait";
    const key = this.key(repo, record);
    const outcome = this.stack(repo, key, taskId);
    if (outcome) return outcome;
    if (this.stackProbes.get(repo.id) === `checked:${key}`) return "recover";
    if (this.stackProbes.get(repo.id) !== key) {
      this.stackProbes.set(repo.id, key);
      void serialize(async () => {
        if (this.key(repo, this.host.record(repo.id)) === key) await this.run(repo);
      })
        .then(() => {
          if (this.stackProbes.get(repo.id) === key)
            this.stackProbes.set(repo.id, `checked:${key}`);
        })
        .catch((caught: unknown) =>
          console.warn("[batches] checking a stack:", gitFailure(caught)),
        );
    }
    return "wait";
  }

  /** The parent landed separately: practice and assembly share the durable one-tell for this child version. */
  tellStackMain(
    repo: RepoView,
    change: BatchChange,
    reason: string,
    target: { branch: string; head: string },
  ): void {
    if (this.host.stillAt(repo) && this.host.approved?.(change.taskId, change.head, repo) === true)
      tellStackMain(this.host, repo.id, this.host.record(repo.id), change, reason, target);
  }

  async run(repo: RepoView): Promise<void> {
    await this.deleteUnnamed(repo);
    // Each reading of the whole line gets a turn of its own, here and below: what is awaited
    // between two may end no turn, as git's kept answers do, and both would hold the app at once.
    await nextTurn();
    const record = this.host.record(repo.id);
    const open = record.open?.members.length ? record.open : undefined;
    // A stale batch is waiting to recombine, except onto its early run's commit, which only
    // counts what fits there and tells nothing until that commit is the batch's version. A held
    // batch's verified snapshot is permitted for provisional next-batch practice (pinned
    // choice), never for admission to the held repair.
    const trial = earlyRunOf(record);
    if (!this.host.options.rebuild || (open?.stale && !trial)) return;
    if (open?.hold && open.hold.head !== open.head) return;
    const closed = (taskId: string) =>
      open?.members.some((m) => m.taskId === taskId) || !this.host.options.live(taskId);
    // The line as the next batch takes it once the open batch is done, without a declared fix,
    // which is never practiced, whichever batch takes it, and without a clashing version whose
    // rebuild stands, which goes in no batch.
    const coming = carried({ ...record, open: undefined }, "none", closed).filter(
      (change) => declarationsOf(record, change).length === 0,
    );
    // No crewmate is handed work that is not approved, so a change whose approval does not stand
    // now, such as one still being checked, is tried by no practice and holds up only what waits
    // for it.
    const reads = this.reads(repo);
    const onMembers = trial?.members ?? open?.members ?? [];
    const version = (c: Pick<BatchChange, "taskId" | "head">) => `${c.taskId} ${c.head}`;
    // Read together, before the first wait: an approval is no part of `record`, so one lost
    // meanwhile would read as if the line had been chosen without it.
    const chosen = this.reading(() => {
      if (open?.hold && !open.members.every(reads.approved)) return undefined;
      const line = without(coming, (change) => !reads.approved(change), closed);
      return {
        line,
        inputsRead: practiceInputsKey(record, reads),
        changesRead: new Map(
          [...onMembers, ...line].map((c) => [version(c), practiceChangeKey(record, c, reads)]),
        ),
      };
    });
    if (!chosen) return;
    const { line, inputsRead, changesRead } = chosen;
    const heldBack = standing(record, closed).practice(line);
    // A stacked change waiting for one that is not approved has nothing to recover from.
    const heldStacks = new Map<string, StackDisposition>(
      coming
        .filter((change) => change.admission?.parent && !line.includes(change))
        .map((change) => [change.taskId, "wait"]),
    );
    if (line.length === 0) {
      if (heldStacks.size && !trial)
        this.stacks.set(repo.id, { key: this.key(repo, record), outcomes: heldStacks });
      if (heldBack.length === 0) {
        if (this.snapshots.delete(repo.id)) this.host.onPracticed?.(repo.id);
      } else this.keep(repo.id, snapshotOf(open, trial, heldBack));
      return;
    }
    // The line's own writes wait for this practice, but its tasks keep moving while git runs
    // here: an approval ends or is read again, a base merges. The practice goes on, and each
    // change is told only while it and all it carries stand.
    const batchRead = practiceBatchKey(record);
    const batchStands = () =>
      this.host.stillAt(repo) && practiceBatchKey(this.host.record(repo.id)) === batchRead;
    const changesStand = (changes: readonly BatchChange[]) => {
      const now = this.host.record(repo.id);
      return changes.every((c) => practiceChangeKey(now, c, reads) === changesRead.get(version(c)));
    };
    const forge = this.host.options.forgeFor(repo);
    const defaultBranch = await resolvedWorkBranch(repo.workingBranch, () => forge.defaultBranch());
    const remote = repo.origin ? { remote: repo.origin } : {};
    const main = await fetchDefault({
      repoDir: repo.path,
      defaultBranch,
      ref: PRACTICE_BASE_REF,
      ...remote,
    });
    const onto = trial?.head ?? open?.head ?? main;
    // The open batch's version may be missing from this clone, as tryLine finds: nothing to practice on.
    if (!(await readable(repo.path, onto))) return;
    const stacksStand = (carries: readonly BatchMember[]) =>
      !carries.some((c) => c.appliedParent) ||
      (!!this.host.approved && this.stacksStand(repo, carries));
    const refs = [...(open?.members ?? []), ...line];
    const lastStack = refs.findLastIndex(
      (c) =>
        c.admission?.parent &&
        refs.some((p) => p.taskId === c.after && p.head !== c.admission?.base),
    );
    // A force-push outside the app changes no task row; the normal batch pass refreshes this input, not the idle sweep.
    const refsCurrent =
      lastStack < 0 ||
      (await stackRefsStand(repo.path, repo.origin ?? "origin", refs.slice(0, lastStack + 1)));
    const regenerates = record.regenerated !== undefined;
    const practicedKey = (stackKey: string) =>
      JSON.stringify([main, onto, stackKey, refsCurrent, regenerates]);
    if (this.practiced.get(repo.id) === practicedKey(this.key(repo, record))) return;
    const inOpen = (taskId: string) =>
      open?.members.find((member) => member.taskId === taskId)?.head;
    const { merged } = this.host.options;
    const mergedWith = (taskId: string) => inOpen(taskId) ?? mergedVersion(record, taskId, merged);
    const result = await (this.host.options.combine ?? combineChanges)({
      repoDir: repo.path,
      defaultBranch,
      ...remote,
      changes: line,
      priorMembers: onMembers,
      defaultTip: main,
      stackReplay: (child, parent) => this.host.options.stackReplay?.(repo, child, parent),
      at: this.host.options.now(),
      onto,
      ...(record.ways ? { mergeCommits: record.ways.merge } : {}),
      ...(regenerates ? { regenerates } : {}),
      keep: PRACTICE_HEAD_REF,
      merged: mergedWith,
      versions: recordedVersions(record),
      ...(this.host.options.unmergedBase ? { unmergedBase: this.host.options.unmergedBase } : {}),
      ...(this.host.options.mergedBase ? { mergedBase: this.host.options.mergedBase } : {}),
      mergedWith,
    });
    if (!batchStands() || !stacksStand(onMembers)) return;
    const outcomes = new Map(heldStacks);
    for (const c of line) {
      if (!c.admission?.parent) continue;
      outcomes.set(
        c.taskId,
        result.members.some((m) => m.taskId === c.taskId && m.appliedParent)
          ? "carry"
          : refsCurrent && result.waiting?.some((w) => w.taskId === c.taskId)
            ? "wait"
            : "recover",
      );
    }
    const baseMerged = (taskId: string) => !inOpen(taskId) && merged?.(taskId) !== undefined;
    // Where a stacked change's branch may belong to another change: the open batch and the line
    // (INF-15989).
    const owners = [...(open?.members ?? []), ...record.line];
    // A stacked change skipped because the batch so far does not hold its branch waits for the
    // change whose branch that is, or, with no such change in the line or the open batch, for the
    // open task whose branch it is, such as one not approved yet (INF-15998).
    const stackedBehind = (change: BatchChange) =>
      goesBehind(change, owners) ??
      (change.base === undefined ? undefined : this.host.options.branchTask?.(repo, change.base));
    const openMembers = (open?.members ?? []).map(({ taskId, head, title }) => ({
      taskId,
      head,
      title,
    }));
    // The changes still to be rebuilt ahead of each one, in line order, and what each was built on.
    type Clashing = { change: BatchChange; carried: string | undefined };
    const clashing: Clashing[] = [];
    const ownVersions = new Map<BatchChange, OwnVersion>();
    const own = async ({ change, carried }: Clashing) => {
      const known = ownVersions.get(change);
      if (known) return known;
      const read = await ownVersion(repo.path, main, change.head, carried);
      ownVersions.set(change, read);
      return read;
    };
    const ownEdits = new OwnEdits(repo.path, regenerates);
    const ownEditsClash = async (one: Clashing, other: Clashing) => {
      const [first, second] = [await own(one), await own(other)];
      const key = JSON.stringify(["own-edits", repo.path, first, second, regenerates]);
      return this.kept(key, () => ownEdits.clash(first, second));
    };
    // Whether two changes edit the same lines themselves. Their whole versions clashing says less:
    // one that clashes with newer work on the default branch does so with every change built on
    // that newer work.
    const editsClash = async (one: Clashing, other: Clashing, from: string | undefined) =>
      (await this.clash(repo.path, one.change.head, other.change.head, from, regenerates)) &&
      (await ownEditsClash(one, other));
    const snapshotEntries: BatchPracticeSnapshot["entries"] = [...heldBack];
    const waitsBase = (change: BatchChange, ahead: string) =>
      snapshotEntries.push({
        taskId: change.taskId,
        head: change.head,
        state: "waiting-base",
        ahead,
      });
    for (const change of line) {
      if (!batchStands()) return;
      if (result.members.some((m) => m.taskId === change.taskId && m.head === change.head)) {
        snapshotEntries.push({ taskId: change.taskId, head: change.head, state: "fits" });
        continue;
      }
      if (result.waiting?.some((w) => w.taskId === change.taskId && w.head === change.head)) {
        if (change.after) waitsBase(change, change.after);
        continue;
      }
      const left = result.leftOut.find((entry) => entry.change.taskId === change.taskId);
      if (left?.stackMain && !trial && changesStand([change]))
        this.tellStackMain(repo, change, left.reason, left.stackMain);
      if (!left?.clash) {
        if (left?.reason === LEFT_OUT_WORDS.moved) {
          snapshotEntries.push({ taskId: change.taskId, head: change.head, state: "moved" });
          continue;
        }
        // The combine leaves an outside pull request out with the same reason when it clashes
        // with the open batch it was tried on, so the branch itself is asked.
        if (
          change.fork !== undefined &&
          left?.reason === LEFT_OUT_WORDS.conflict &&
          (await this.clash(repo.path, main, change.head, undefined, false))
        ) {
          snapshotEntries.push({
            taskId: change.taskId,
            head: change.head,
            state: "clashes-branch",
          });
          continue;
        }
        const behind = left?.stacked
          ? stackedBehind(change)
          : left?.behind
            ? goesBehind(change, owners)
            : undefined;
        if (behind !== undefined && !baseMerged(behind)) waitsBase(change, behind);
        continue;
      }
      // A stacked change and a part built on another's version keep their own place until
      // what they build on merged: then each is a change of its own (INF-6854), so a stacked
      // pull request is not left untried until a batch forms.
      if (
        !left.stackFrom &&
        (change.after ? !baseMerged(change.after) : change.base && !left.stackLanded)
      ) {
        const behind = goesBehind(change, owners);
        if (behind !== undefined) waitsBase(change, behind);
        continue;
      }
      // The rebuild owner alone can supply a usable target for an intervening clash.
      if (left.stackFrom) outcomes.set(change.taskId, "wait");
      // Tried as the combine carries it: a part whose base merged, as its own difference from it.
      const from =
        left.stackFrom ??
        (change.after
          ? await mergedBaseIn(repo.path, change.head, merged?.(change.after))
          : undefined);
      const entry = { change, carried: left.stackFrom ?? change.onBatch?.head ?? from };
      const earlier = [...clashing];
      clashing.push(entry);
      const rebuilding = () =>
        snapshotEntries.push({
          taskId: change.taskId,
          head: change.head,
          state: "rebuilding",
          ...(left.ahead ? { ahead: left.ahead } : {}),
        });
      const current = this.host.record(repo.id);
      if (rebuildTold(current, change) || rebuildStands(current, change)) {
        rebuilding();
        continue;
      }
      const mainClash =
        !left.stackFrom &&
        !open &&
        !change.onBatch &&
        (await this.clash(repo.path, main, change.head, from, regenerates));
      // A kept instruction stands while each change it settles a clash with is merged, in the open
      // batch or still fits in line: the batch ahead merging is no reason to tell the crewmate
      // again, nor is one of them waiting there for its approval to be read.
      const stillWaiting = mainClash
        ? coming
        : [...result.members, ...coming.filter((entry) => !line.includes(entry))];
      if (practiceTold(current, change, stillWaiting)) {
        if (left.stackFrom) outcomes.set(change.taskId, "rebuild");
        rebuilding();
        continue;
      }
      // The version told is a commit of the practice, so it carries the changes up to the first
      // that would wait for this one.
      const free = freeOf(line, change, closed);
      const bound = result.members.findIndex((m) => !free.some((one) => one.taskId === m.taskId));
      const fitting = bound < 0 ? result.members : result.members.slice(0, bound);
      const settles: string[] = [];
      for (const member of trial ? [] : [...(open?.members ?? []), ...fitting])
        if (await editsClash({ change: member, carried: member.onBatch?.head }, entry, from))
          settles.push(member.taskId);
      // A change that clashes with the default branch and with no change that fits, with no batch
      // to build on, is brought up to date with that branch: it needs no version carrying others.
      const mainOnly = mainClash && settles.length === 0;
      const ahead = mainOnly ? [] : fitting;
      const carries = [
        ...openMembers,
        ...ahead.map(({ taskId, head, title }) => ({ taskId, head, title })),
      ];
      const members = carries.map(({ taskId, head }) => ({ taskId, head }));
      // A change whose own edits also clash with those of an earlier one still to be rebuilt waits
      // for that rebuild, so its crewmate rebuilds once, on a version that carries both.
      let waitsOnEarlier: BatchChange | undefined;
      for (const before of mainOnly ? [] : earlier)
        if (await editsClash(before, entry, from)) {
          waitsOnEarlier = before.change;
          break;
        }
      if (waitsOnEarlier) {
        snapshotEntries.push({
          taskId: change.taskId,
          head: change.head,
          state: "waiting-repair",
          ahead: waitsOnEarlier.taskId,
        });
        continue;
      }
      if (trial) {
        snapshotEntries.push({
          taskId: change.taskId,
          head: change.head,
          state: "clashes",
          ...(left.ahead ? { ahead: left.ahead } : {}),
        });
        continue;
      }
      // Read again after every wait, before publishing or waking: this change and every change it
      // carries, each at its version and approved. One that moved holds back only the changes that
      // carry it, and the next pass reads those again.
      const carriedMembers = [...(open?.members ?? []), ...ahead];
      const stands = () =>
        this.reading(
          () =>
            batchStands() &&
            changesStand([change, ...carriedMembers]) &&
            carriedMembers.every(reads.approved) &&
            stacksStand(carriedMembers),
        );
      await nextTurn();
      // It clashes though it cannot be told yet, so it keeps its reading: the next pass, which
      // follows any such move, tells it on a version without what moved.
      if (!stands()) {
        rebuilding();
        continue;
      }
      const on = ahead.at(-1)?.commit ?? onto;
      if (open && !open.hold && on === open.head) {
        this.host.tellOpen(repo.id, change, LEFT_OUT_WORDS.clashesBatch);
        if (left.stackFrom) outcomes.set(change.taskId, "rebuild");
        rebuilding();
        continue;
      }
      let reason = mainOnly ? LEFT_OUT_WORDS.conflict : left.reason;
      if (!mainOnly && left.ahead)
        reason = LEFT_OUT_WORDS.aheadInLine(
          result.members.find((m) => m.taskId === left.ahead)?.title ?? "",
        );
      // A rebuilt version's batch reason names no change ahead, and asks for a rebuild on the
      // batch's version as it is now: told onto any other version, a crewmate that follows it
      // leaves out the changes ahead, which the next practice tells it back onto (INF-10344).
      // Name the first change ahead it clashes with, skipping each it carries at that change's
      // version, whose copy is already in it, so git would read the two as clashing over lines
      // the crewmate already resolved; with none, what it no longer combines with beneath them:
      // the open batch's changes, or the branch work goes into.
      else if (!mainOnly) {
        if (change.onBatch && on !== open?.head)
          reason = open ? LEFT_OUT_WORDS.clashesBatch : LEFT_OUT_WORDS.conflict;
        for (const member of ahead) {
          const inVersion = change.onBatch?.members.some(
            (built) => built.taskId === member.taskId && built.head === member.head,
          );
          if (!inVersion && settles.includes(member.taskId)) {
            reason = LEFT_OUT_WORDS.aheadInLine(member.title);
            break;
          }
        }
      }
      await nextTurn();
      if (!stands()) {
        rebuilding();
        continue;
      }
      let branch = defaultBranch;
      if (members.length) {
        branch = `${PRACTICE_REF_PREFIX}${randomBytes(4).toString("hex")}`;
        // Kept to delete before the push, so a push that never comes back is still deleted.
        const latest = this.host.record(repo.id);
        this.host.save(repo.id, {
          ...latest,
          practiced: [...(latest.practiced ?? []), branch],
        });
        // A host that refuses such a ref tells nothing: the change is left out as the batch forms.
        const pushed = await pushRef({ repoDir: repo.path, ref: branch, head: on, ...remote }).then(
          () => true,
          () => false,
        );
        if (!pushed) continue;
        if (!stands()) {
          rebuilding();
          continue;
        }
      }
      const told = toldPractice(
        this.host.record(repo.id),
        change,
        { on, branch, members, ...(settles.length ? { settles } : {}) },
        this.host.options.now(),
      );
      this.host.save(repo.id, told.record);
      if (left.stackFrom) outcomes.set(change.taskId, "rebuild");
      rebuilding();
      this.host.options.taskNote(
        change.taskId,
        members.length
          ? BATCH_WORDS.rebuildWaiting(reason, on)
          : BATCH_WORDS.rebuildMain(reason, on),
      );
      this.host.options.rebuild?.({
        change,
        reason,
        told: told.told,
        ...(open ? { open } : {}),
        carries: carries.map(({ taskId, title }) => ({ taskId, title })),
      });
    }
    await nextTurn();
    const settled = this.reading(() => {
      if (!batchStands() || !stacksStand(onMembers)) return undefined;
      // A change that moved meanwhile, and one carried from a stacked parent that did, has no
      // reading; the others' stands.
      const moved = new Set(onMembers.filter((c) => !changesStand([c])).map((c) => c.taskId));
      for (const c of line) {
        const stacked = result.members.some((m) => m.taskId === c.taskId && m.appliedParent);
        if (!changesStand([c]) || (stacked && c.after && moved.has(c.after))) moved.add(c.taskId);
      }
      // One that moved, or was approved only since this practice began, is read by the next pass,
      // which practices them all.
      const now = this.host.record(repo.id);
      const unmoved =
        practiceInputsKey(now, reads) === inputsRead &&
        stacksStand([...onMembers, ...result.members]);
      return { moved, stackKey: unmoved ? this.key(repo, now) : undefined };
    });
    if (!settled) return;
    const { moved } = settled;
    if (settled.stackKey !== undefined) {
      this.practiced.set(repo.id, practicedKey(settled.stackKey));
      // A stack's disposition waits while the batch is stale; a reading on the early run decides nothing.
      if (!trial) this.stacks.set(repo.id, { key: settled.stackKey, outcomes });
    }
    const entries = snapshotEntries.filter((entry) => !moved.has(entry.taskId));
    const checked = {
      ...snapshotOf(open, trial, entries),
      ...(entries.some((entry) => entry.state === "clashes-branch")
        ? { branch: defaultBranch }
        : {}),
    };
    this.keep(repo.id, checked);
    this.host.save(repo.id, {
      ...this.host.record(repo.id),
      checked: { at: this.host.options.now(), ...checked },
    });
  }

  private keep(repoId: string, next: BatchPracticeSnapshot): void {
    if (JSON.stringify(this.snapshots.get(repoId)) === JSON.stringify(next)) return;
    this.snapshots.set(repoId, next);
    this.host.onPracticed?.(repoId);
  }

  /** Delete each published practice version no told rebuild names any more. */
  private async deleteUnnamed(repo: RepoView): Promise<void> {
    const record = this.host.record(repo.id);
    const named = new Set((record.rebuilds ?? []).map((told) => told.branch));
    const unnamed = (record.practiced ?? []).filter((ref) => !named.has(ref));
    if (unnamed.length === 0) return;
    const remote = repo.origin ? { remote: repo.origin } : {};
    const deleted: string[] = [];
    for (const ref of unnamed)
      await deleteRef({ repoDir: repo.path, ref, ...remote }).then(
        () => deleted.push(ref),
        // The host cannot be reached now: the next pass tries again.
        () => {},
      );
    if (deleted.length === 0) return;
    const now = this.host.record(repo.id);
    const practiced = (now.practiced ?? []).filter((branch) => !deleted.includes(branch));
    const { practiced: _practiced, ...rest } = now;
    this.host.save(repo.id, practiced.length ? { ...rest, practiced } : rest);
  }
}

/**
 * The early run a stale held batch stands on (`trialStands`): the commit practice counts the
 * waiting line against until `promoted` makes it the batch's version.
 */
function earlyRunOf(record: BatchRecord) {
  return record.open?.stale && trialStands(record) ? repairTrialOf(record) : undefined;
}

/** Whether a practice's reading was made on what the line would be combined onto now. */
export function practicedOn(
  record: BatchRecord,
  kept: Pick<BatchPracticeSnapshot, "onto" | "held" | "trial">,
): boolean {
  const open = record.open?.members.length ? record.open : undefined;
  const trial = earlyRunOf(record);
  if (open?.stale && !trial) return false;
  return (
    (trial?.head ?? open?.head ?? null) === kept.onto &&
    Boolean(trial) === Boolean(kept.trial) &&
    (trial !== undefined || Boolean(open?.hold) === kept.held)
  );
}

function snapshotOf(
  open: BatchRecord["open"],
  trial: ReturnType<typeof earlyRunOf>,
  entries: BatchPracticeSnapshot["entries"],
): BatchPracticeSnapshot {
  return trial
    ? { onto: trial.head, held: false, trial: true, entries }
    : { onto: open?.head ?? null, held: Boolean(open?.hold), entries };
}
