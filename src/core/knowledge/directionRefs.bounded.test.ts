/**
 * What a card body's direction ids name, and what each one's summary says
 * (docs/knowledge.md, "Directions a card names"), checked on the real
 * `StandingDirections.refs` over every case up to the bound below.
 *
 * The rules, from the approved design of the direction links and docs/
 * knowledge.md, "Carrying the active directions", never from the code:
 * 1. A cited id names a direction when it is that direction's whole id, or a
 *    start of it of 8 or more characters that only one direction has; a
 *    start one current direction has beside retired ones names the current
 *    one. It names only a direction its reader may see, and what they may
 *    not see changes nothing for them.
 * 2. A direction cited at a revision shows that revision's words, and says it
 *    was revised since exactly when a later revision gave it new words. Cited
 *    at no revision, or at one its history does not hold, it shows its
 *    current words and says nothing of a revision.
 *
 * Bound: every start, and the whole, of three ids that share a start, with
 * each direction current or retired and kept for Everywhere, one of two
 * projects or the first mate only, read by the window and by a crewmate of
 * each project; and directions of one to four revisions, retired or not,
 * cited at each revision, at none and at one never written.
 */
import { describe, expect, it } from "vitest";
import { EVERYWHERE_SCOPE, type KnowledgeActor, PRIVATE_SCOPE } from "./access";
import { type KnowledgeProject, KnowledgeService } from "./knowledgeService";

const HARBOR: KnowledgeProject = { id: "3f9a0c12", name: "harbor", path: "/projects/harbor" };
const DOCK: KnowledgeProject = { id: "b84e77d0", name: "dock", path: "/projects/dock" };
const PROJECTS = [HARBOR, DOCK];

/** "release-review" begins "release-review-dock", and all three share "release-". */
const IDS = ["release-review", "release-review-dock", "release-notes"] as const;
const SCOPES = [EVERYWHERE_SCOPE, HARBOR.id, PRIVATE_SCOPE] as const;
const START_MIN = 8;

const READERS: { name: string; actor?: KnowledgeActor; project?: string }[] = [
  { name: "the window" },
  ...PROJECTS.map(({ id, name }) => ({
    name: `a crewmate in ${name}`,
    project: id,
    actor: { kind: "crewmate", taskId: `t-${name}`, repoId: id } as const,
  })),
];

function service() {
  return new KnowledgeService({
    projects: {
      get: (id) => PROJECTS.find((project) => project.id === id),
      list: () => PROJECTS,
    },
  });
}

type Kept = { id: string; scope: string; retired: boolean };

/** Rule 1, as the design words it. */
function names(cited: string, kept: readonly Kept[], project: string | undefined) {
  const seen = kept.filter(
    ({ scope }) => project === undefined || scope === EVERYWHERE_SCOPE || scope === project,
  );
  const whole = seen.find(({ id }) => id === cited);
  if (whole) return whole.id;
  if (cited.length < START_MIN) return undefined;
  const begun = seen.filter(({ id }) => id.startsWith(cited));
  const current = begun.filter(({ retired }) => !retired);
  const [only, another] = current.length > 0 ? current : begun;
  return another ? undefined : only?.id;
}

const words = (id: string, revision = 1) => `Rule ${id}, as revision ${revision} words it.`;

describe("the directions a card body names", () => {
  it("names a direction by its whole id or a start only it has, among those its reader may see", () => {
    const cited = [
      ...new Set(IDS.flatMap((id) => Array.from(id, (_, at) => id.slice(0, at + 1)))),
      "release-reviewer",
      "nothing-kept",
    ].filter((id) => !id.endsWith("-"));
    let cases = 0;
    for (let scopes = 0; scopes < SCOPES.length ** IDS.length; scopes += 1)
      for (let retired = 0; retired < 2 ** IDS.length; retired += 1) {
        const kept: Kept[] = IDS.map((id, at) => ({
          id,
          scope: SCOPES[Math.floor(scopes / SCOPES.length ** at) % SCOPES.length] as string,
          retired: Boolean(retired & (1 << at)),
        }));
        const { directions } = service();
        for (const { id, scope } of kept)
          directions.change({
            op: "add",
            id,
            scope,
            text: words(id),
            reason: "The captain set it.",
          });
        for (const { id } of kept.filter((direction) => direction.retired))
          directions.change({ op: "retire", id, reason: "It no longer holds." });
        for (const { name, actor, project } of READERS) {
          const found = directions.refs(
            cited.map((id) => ({ id: `d:${id}` })),
            actor,
          );
          if (!Array.isArray(found)) throw new Error(found.reason);
          const named = new Map(found.map((ref) => [ref.asked.id, ref]));
          for (const id of cited) {
            const label = `d:${id} for ${name} of ${JSON.stringify(kept)}`;
            const expected = names(id, kept, project);
            const ref = named.get(`d:${id}`);
            expect(ref?.id, label).toBe(expected);
            if (!expected) continue;
            expect(ref?.text, label).toBe(words(expected));
            expect(ref?.retired, label).toBe(
              kept.some((direction) => direction.id === expected && direction.retired),
            );
            cases += 1;
          }
        }
      }
    expect(cases).toBeGreaterThan(1_000);
  });

  it("shows the revision a line read, and says it was revised since exactly when it was", () => {
    for (let revisions = 1; revisions <= 4; revisions += 1)
      for (const retired of [false, true]) {
        const { directions } = service();
        const id = "release-review";
        const heard = { from: "turn" as const };
        directions.change({
          op: "add",
          id,
          scope: HARBOR.id,
          text: words(id),
          reason: "The captain set it.",
          heard,
        });
        for (let revision = 2; revision <= revisions; revision += 1)
          directions.change({
            op: "revise",
            id,
            text: words(id, revision),
            reason: "The captain reworded it.",
            heard,
          });
        if (retired) directions.change({ op: "retire", id, reason: "It no longer holds." });
        const never = revisions + 9;
        for (const cited of [
          undefined,
          never,
          ...Array.from({ length: revisions }, (_, n) => n + 1),
        ]) {
          const label = `${revisions} revisions, ${retired ? "retired" : "current"}, cited at ${cited}`;
          const found = directions.refs([{ id: `d:${id}`, ...(cited ? { revision: cited } : {}) }]);
          if (!Array.isArray(found)) throw new Error(found.reason);
          const read = cited && cited !== never ? cited : revisions;
          expect(found, label).toMatchObject([
            { id, text: words(id, read), revised: read < revisions, retired },
          ]);
        }
      }
  });
});
