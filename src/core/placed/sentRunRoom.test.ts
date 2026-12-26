import { describe, expect, it } from "vitest";
import { type RunThere, stillToTake } from "./sentRunRoom";

// INA-121: the person's other computer holds "as many as its measured free memory and
// processor room allow". Its reading and the looks at each run are taken at different
// moments, so what a run may still take is counted on the safe side of both.
// Failure: memory counted twice keeps runs waiting; memory credited before the reading
// lacks it sends one run too many.

const MIB = 1024 ** 2;
const READ_AT = Date.UTC(2027, 0, 5, 9);
/** A build that needs 3,000 MiB by its measured peaks and declared 6,000. */
const build = (given: Partial<RunThere>): RunThere => ({
  reserve: { cpu: 3, memoryBytes: 3000 * MIB },
  ceilingBytes: 6000 * MIB,
  startedAt: READ_AT - 60_000,
  uses: [],
  ...given,
});
const seen = (...looks: [seconds: number, mib: number][]) =>
  looks.map(([seconds, mib]) => ({ at: READ_AT + seconds * 1000, bytes: mib * MIB }));

describe("what runs sent to another computer may still take", () => {
  it.each<[string, Partial<RunThere>, number, number]>([
    ["is all of it while a run is set up", { startedAt: undefined }, 3, 3000],
    [
      "keeps the processors of a run started since the reading",
      { startedAt: READ_AT + 1 },
      3,
      3000,
    ],
    ["leaves out what the run held before the reading", { uses: seen([-5, 1000]) }, 0, 2000],
    ["does not credit growth since the reading", { uses: seen([-5, 1000], [5, 2500]) }, 0, 2000],
    ["does not credit memory given back since", { uses: seen([-5, 2500], [5, 400]) }, 0, 2600],
    ["credits nothing with no look before the reading", { uses: seen([5, 2500]) }, 0, 3000],
    ["reaches the ceiling once past its need", { uses: seen([-5, 3500]) }, 0, 2500],
  ])("%s", (_what, given, cpu, mib) => {
    expect(stillToTake([build(given)], READ_AT)).toEqual({ cpu, memoryBytes: mib * MIB });
  });

  it("adds every run there together", () => {
    const runs = [build({ startedAt: undefined }), build({ uses: seen([-5, 1000]) })];
    expect(stillToTake(runs, READ_AT)).toEqual({ cpu: 3, memoryBytes: 5000 * MIB });
  });
});
