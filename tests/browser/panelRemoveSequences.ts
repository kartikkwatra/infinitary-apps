import { expect } from "vitest";

/**
 * The bounded enumeration both panel removal doors share
 * (./panelRemoveWindow.ts, ./panelRemoveRow.ts): every sequence of up to
 * three of a door's inputs, cut into slices by their first input so each
 * slice is a test file of its own. Each step waits for a real frame, so a
 * door's whole enumeration took several minutes even on a quiet machine,
 * and one test holding all of it outlasted its 10 minute wall cap on a
 * loaded Mac; a slice keeps every sequence starting with its first inputs.
 */

const LONGEST = 3;

/** Lets the window draw and run its effects, as a person's next input always does. */
export async function settle(): Promise<void> {
  await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
}

function* every<T>(inputs: readonly T[], length: number): Generator<T[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const head of every(inputs, length - 1)) for (const input of inputs) yield [...head, input];
}

/**
 * Every sequence of up to `LONGEST` of `inputs` that starts with one of
 * `firsts`, shortest first, in the order the whole enumeration gives them.
 */
export function* sequencesFrom<T>(inputs: readonly T[], firsts: readonly T[]): Generator<T[]> {
  for (let length = 1; length <= LONGEST; length += 1) {
    for (const first of firsts)
      for (const rest of every(inputs, length - 1)) yield [first, ...rest];
  }
}

/** Fails unless the door's slices start with each of its inputs exactly once, so no sequence is left out. */
export function expectSlicesCover<T>(
  inputs: readonly T[],
  slices: Readonly<Record<string, readonly T[]>>,
): void {
  expect(Object.values(slices).flat().toSorted()).toEqual([...inputs].toSorted());
}
