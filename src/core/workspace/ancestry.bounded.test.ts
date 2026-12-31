import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { nearestAncestor } from "./ancestry";

// This file chains real git and is not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/**
 * Formal verification, bounded check (INF-24244's approved plan: one read
 * for every recorded batch version, while what is counted stays exactly as
 * it was): the version a change is measured from is the one that taking the
 * recorded versions in turn gives, moving on to a version only when the
 * change is built on it and it is built on the one held so far.
 *
 * Every history of `BOUND` commits, each with up to two parents among the
 * commits before it and the last one the change, is written into one folder
 * as its own unconnected history. Each is asked with every order of every
 * choice of its other commits, beside the change itself, a commit that is
 * not there and a version named twice, and the answer is compared with the
 * one worked out from the parents this file chose.
 */
const BOUND = 4;
const CHANGE = BOUND - 1;
const NOT_HERE = "9".repeat(40);

/** Every way to give commit `index` no parent, one, or two among the commits before it. */
function parentChoices(index: number): number[][] {
  const choices: number[][] = [[]];
  for (let a = 0; a < index; a++) {
    choices.push([a]);
    for (let b = a + 1; b < index; b++) choices.push([a, b]);
  }
  return choices;
}

function histories(): number[][][] {
  let shapes: number[][][] = [[]];
  for (let index = 0; index < BOUND; index++)
    shapes = shapes.flatMap((shape) => parentChoices(index).map((parents) => [...shape, parents]));
  return shapes;
}

/** Every order of every choice of `items`, the empty one left out. */
function orders(items: number[]): number[][] {
  return items.flatMap((item) => [
    [item],
    ...orders(items.filter((other) => other !== item)).map((rest) => [item, ...rest]),
  ]);
}

function holds(shape: number[][], commit: number, older: number): boolean {
  return commit === older || (shape[commit] ?? []).some((parent) => holds(shape, parent, older));
}

function takenInTurn(shape: number[][], versions: number[]): number | undefined {
  let nearest: number | undefined;
  for (const version of versions)
    if (holds(shape, CHANGE, version) && (nearest === undefined || holds(shape, version, nearest)))
      nearest = version;
  return nearest;
}

it(`measures a change from the version taking each in turn gives, in every history of ${BOUND} commits`, {
  timeout: 60_000,
}, async () => {
  const shapes = histories();
  const folder = scratchDir("infinitary-nearest-version-");
  execFileSync("git", ["-C", folder, "init", "--quiet"]);
  const mark = (shape: number, index: number) => shape * BOUND + index + 1;
  // Each commit's own message keeps two roots from being one commit.
  const stream = shapes.flatMap((shape, s) =>
    shape.flatMap((parents, index) => {
      const message = `history ${s} commit ${index}\n`;
      return [
        `commit refs/heads/h${s}c${index}`,
        `mark :${mark(s, index)}`,
        "committer Test <test@localhost> 1700000000 +0000",
        `data ${Buffer.byteLength(message)}`,
        message,
        ...parents.map((parent, place) => `${place ? "merge" : "from"} :${mark(s, parent)}`),
      ];
    }),
  );
  const marks = join(folder, ".git", "marks");
  execFileSync("git", ["-C", folder, "fast-import", "--quiet", `--export-marks=${marks}`], {
    input: `${stream.join("\n")}\n`,
  });
  const commits = new Map(
    readFileSync(marks, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.slice(1).split(" ") as [string, string])
      .map(([at, commit]) => [Number(at), commit]),
  );
  const sha = (shape: number, index: number) => commits.get(mark(shape, index)) as string;

  const cases = shapes.flatMap((shape, s) =>
    orders([...Array(CHANGE).keys()]).map((versions) => ({ shape, s, versions })),
  );
  expect(cases).toHaveLength(56 * 15);
  const wrong: string[] = [];
  const lane = async () => {
    for (let each = cases.pop(); each; each = cases.pop()) {
      const { shape, s, versions } = each;
      const named = [...versions, versions[0] as number].map((version) => sha(s, version));
      const found = await nearestAncestor(folder, sha(s, CHANGE), [
        sha(s, CHANGE),
        NOT_HERE,
        ...named,
      ]);
      const expected = takenInTurn(shape, versions);
      if (found !== (expected === undefined ? undefined : sha(s, expected)))
        wrong.push(`history ${JSON.stringify(shape)}, versions ${JSON.stringify(versions)}`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, lane));
  expect(wrong).toEqual([]);
});
