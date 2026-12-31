import { git } from "../workspace/git";
import { BASE_REF, type Combined, type CombineInput, type CombineSoFar, readable } from "./combine";
import { whileAt } from "./failedRead";
import { noteRef, readRemote } from "./stackReplay";

/** Where a combine that failed goes on from (docs/forge.md, "A combine that goes on"). */
type CombinePoint = CombineSoFar & {
  /** `combineKey` of the combine that failed: the same changes, versions and answers. */
  key: string;
  /** The first try's date, which every commit of this combine carries. */
  at: number;
  /** The listing below failed since the last change was carried. */
  unlisted?: true;
};

/** A held batch's own combine and its early run can fail in turn, and each goes on. */
const POINTS_KEPT = 4;

/** What only a try with a place or an end of its own is given. */
const OWN_PLACE = new Set<string>([
  "onto",
  "tip",
  "probe",
  "scratch",
  "keep",
  "enough",
] satisfies (keyof CombineInput)[]);

const refOf = (change: CombineInput["changes"][number]) =>
  change.fork === undefined ? `refs/heads/${change.branch}` : `refs/pull/${change.number}/head`;

const decided = (so: Pick<CombineSoFar, "members" | "leftOut" | "waiting">) =>
  so.members.length + so.leftOut.length + so.waiting.length;

/**
 * `combineNow`, where a combine a failed read ended goes on after the last change it carried
 * instead of from the first. It goes on only while its answer would be the commit one combine
 * makes in one go: for an equal `combineKey`, and once one listing shows the default branch,
 * every branch the first try read and every branch still to read where they were. Anything else
 * starts at the first change. Points are kept in memory alone, so a restart starts there too.
 */
export function resumed(
  combineNow: (input: CombineInput) => Promise<Combined>,
  keyOf: (input: CombineInput) => string,
): (input: CombineInput) => Promise<Combined> {
  /** Oldest first. */
  const points = new Map<string, CombinePoint>();
  const keep = (point: CombinePoint) => {
    points.delete(point.key);
    points.set(point.key, point);
    for (const key of points.keys()) {
      if (points.size <= POINTS_KEPT) break;
      points.delete(key);
    }
  };

  return async (input) => {
    // A practice or a try on a tip keeps its own place (`WaitingTip`), in refs of its own.
    const own = !Object.keys(input).some((name) => OWN_PLACE.has(name));
    const key = own ? keyOf(input) : "";
    const kept = points.get(key);
    const found = kept && (await look(kept, input, points));
    if (found === "moved") points.delete(key);
    const from = found === "stands" ? kept : undefined;
    // Its place waits out the outage while this try starts at the first change.
    const unread = found === "unread" ? kept : undefined;
    let last: CombineSoFar | undefined;
    let point: CombinePoint | undefined = from;
    const before = from ?? { leftOut: [], waiting: [], refs: new Map<string, string | null>() };
    const reached = (now: CombineSoFar) => {
      last = {
        base: now.base,
        members: now.members,
        leftOut: [...before.leftOut, ...now.leftOut],
        waiting: [...before.waiting, ...now.waiting],
        refs: joined(before.refs, now.refs),
      };
      // Changes left out since the last carried one are read again: only what was carried is kept.
      if (own && now.members.length > (point?.members.length ?? 0))
        point = { ...last, key, at: from?.at ?? input.at };
    };
    try {
      // What reads the default branch as this combine took it reads it here (`BASE_REF`).
      if (from) await git(input.repoDir, ["update-ref", BASE_REF, from.base]);
      const result = await combineNow({
        ...input,
        ...(from
          ? {
              at: from.at,
              onto: from.base,
              defaultTip: from.base,
              tip: from.members,
              changes: input.changes.slice(decided(from)),
            }
          : {}),
        reached,
      });
      points.delete(key);
      const waiting = [...before.waiting, ...(result.waiting ?? [])];
      return from
        ? {
            ...result,
            leftOut: [...from.leftOut, ...result.leftOut],
            ...(waiting.length ? { waiting } : {}),
          }
        : result;
    } catch (caught) {
      // The record or a task may have answered otherwise while the combine ran.
      const further = (point?.members.length ?? 0) > (unread?.members.length ?? 0);
      const next = further ? point : (unread ?? point);
      if (next && keyOf(input) === key) keep(next);
      else points.delete(key);
      const change = last && input.changes[decided(last) - (input.tip?.length ?? 0)];
      throw whileAt(caught, combining(input, change, last, from));
    }
  };
}

/** What a combine that failed was at, for the app's log. */
function combining(
  input: CombineInput,
  change: CombineInput["changes"][number] | undefined,
  last: CombineSoFar | undefined,
  from: CombinePoint | undefined,
): string {
  // i18n-exempt: for the app's log, never shown to a person
  if (change) return `combining ${change.taskId}'s branch ${change.branch}`;
  // i18n-exempt: for the app's log, never shown to a person
  if (last) return "ending a combine";
  // i18n-exempt: for the app's log, never shown to a person
  if (from) return "going on with a combine";
  // i18n-exempt: for the app's log, never shown to a person
  return `combining onto ${input.defaultBranch}`;
}

function joined(
  before: ReadonlyMap<string, string | null>,
  now: ReadonlyMap<string, string | null>,
): Map<string, string | null> {
  const refs = new Map(before);
  for (const [ref, head] of now) noteRef(refs, ref, head);
  return refs;
}

/**
 * Whether everything the point was read from is where it was. A listing that fails says nothing
 * moved, so the point stays: the first such try ends there, and later ones combine from the first
 * change beside it, or a host that lists no refs would keep the combine from ever ending.
 */
async function look(
  point: CombinePoint,
  input: CombineInput,
  points: Map<string, CombinePoint>,
): Promise<"stands" | "moved" | "unread"> {
  const head = point.members.at(-1)?.commit;
  if (!head || !(await readable(input.repoDir, head))) return "moved";
  const refs = new Map(point.refs);
  for (const change of input.changes.slice(decided(point)))
    if (!refs.has(refOf(change))) refs.set(refOf(change), change.head);
  const names = [...refs.keys()];
  const listed = await readRemote(
    input.repoDir,
    ["ls-remote", "--refs", "--", input.remote ?? "origin", ...names],
    input.timeoutMs,
  ).catch((caught: unknown) => {
    if (point.unlisted) return undefined;
    points.set(point.key, { ...point, unlisted: true });
    // i18n-exempt: for the app's log, never shown to a person
    throw whileAt(caught, "reading whether a branch moved, to go on with a combine");
  });
  if (listed === undefined) return "unread";
  const now = new Map(
    listed.split("\n").map((line): [string, string] => {
      const [sha = "", ref = ""] = line.split("\t");
      return [ref, sha];
    }),
  );
  return names.every((ref) => (now.get(ref) ?? null) === refs.get(ref)) ? "stands" : "moved";
}
