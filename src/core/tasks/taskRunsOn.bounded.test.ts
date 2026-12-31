import { AUTOMATIC_COMPUTER } from "@shared/placement";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { expect, it } from "vitest";
import { type PlacedTask, placeOf } from "./taskRunsOn";

/**
 * Runs on's one order, which the start, the choice of model and the choice of
 * computer all read (the approved plan for a cloud sandbox there): "the
 * task's, its parent's, the project's; a review follows its builder", and
 * "the personal workspace, repairs in a project's own folder and tasks that
 * read unsafe outside text" never leave the computer. A bounded check: every
 * way to name a place for a task, its parent and its project, on each kind of
 * task, begun or not.
 */

const ASKS = [undefined, CLOUD, RUNS_ON_THIS_MAC, "mini", AUTOMATIC_COMPUTER] as const;
const PROJECTS = [null, CLOUD, "mini", AUTOMATIC_COMPUTER] as const;
/** Each kept on the computer whatever it would follow, but the plain one. */
const KINDS = {
  plain: {},
  repair: { in_place: {} },
  reader: { unsafe_data_reader: true },
  personal: {},
} as const;
const said = (ask: string) => (ask === RUNS_ON_THIS_MAC ? null : ask);

it("names a task's place by its own word, then its parent's, then its project's, and never the cloud for work that stays", () => {
  let tried = 0;
  for (const own of ASKS)
    for (const above of ASKS)
      for (const runsOn of PROJECTS)
        for (const [kind, shape] of Object.entries(KINDS)) {
          const parent: PlacedTask = { shape: { kind: "plan", runs_on_ask: above as string } };
          const task: PlacedTask = {
            repoId: "website",
            parentId: "above",
            shape: { kind: "fix", ...shape, runs_on_ask: own as string },
          };
          const reads = {
            task: (id: string) => (id === "above" ? parent : undefined),
            repo: () => ({ kind: kind === "personal" ? ("personal" as const) : "project", runsOn }),
          } as Parameters<typeof placeOf>[1];
          const named = own ? said(own) : above ? said(above) : runsOn;
          const expected = named === CLOUD && kind !== "plain" ? null : named;
          expect(placeOf(task, reads), JSON.stringify({ own, above, runsOn, kind })).toBe(expected);
          tried++;
        }
  expect(tried).toBe(400);
});

it("sends a review where its builder is, whatever the project says by then, unless the person took it off the cloud", () => {
  const review = (runs_on_ask?: string): PlacedTask => ({
    repoId: "website",
    parentId: "builder",
    shape: { kind: "review", ...(runs_on_ask ? { runs_on_ask } : {}) },
  });
  for (const began of [CLOUD, null])
    for (const runsOn of PROJECTS) {
      const builder = { repoId: "website", startedAt: "2026-06-10T09:00:00Z", runsIn: began };
      const reads = {
        task: () => builder,
        repo: () => ({ kind: "project", runsOn }),
      } as unknown as Parameters<typeof placeOf>[1];
      const about = JSON.stringify({ began, runsOn });
      expect(placeOf(review(), reads), about).toBe(began);
      expect(placeOf(review(RUNS_ON_THIS_MAC), reads), about).toBe(null);
    }
});

it("sends a review whose builder still waits for the cloud there too, and to no other place", () => {
  for (const own of ASKS)
    for (const runsOn of PROJECTS) {
      const builder: PlacedTask = {
        repoId: "website",
        shape: { kind: "fix", runs_on_ask: own as string },
      };
      const review: PlacedTask = {
        repoId: "website",
        parentId: "builder",
        shape: { kind: "review" },
      };
      const reads = {
        task: (id: string) => (id === "builder" ? builder : undefined),
        repo: () => ({ kind: "project", runsOn }),
      } as unknown as Parameters<typeof placeOf>[1];
      const cloud = (own ?? runsOn) === CLOUD;
      expect(placeOf(review, reads), JSON.stringify({ own, runsOn })).toBe(cloud ? CLOUD : null);
    }
});
