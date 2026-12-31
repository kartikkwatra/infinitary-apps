import { atUtilityQos } from "./utilityQos";

/**
 * Whether the work this process does for its tasks - crewmates' commands and
 * the app's own git - stays below the UI (`atUtilityQos`), one answer both
 * read. It does wherever a window draws the character: in the app itself,
 * and for another user's work on the home's own Mac (captain on INF-255). A
 * separate Mac that runs work draws none, and there a busy processor starves
 * that work: crewmates' builds fail (INF-247), and a merge card, which runs
 * hundreds of gits one after another, waits minutes (#3172). Its run says so
 * at its start and at each welcome (`startHelper`, by `separateMac`).
 *
 * Dependency installs, unpacking, copies and folder deletes call
 * `atUtilityQos` themselves and stay below everywhere.
 */
let belowUi = true;

export function keepWorkBelowUi(below: boolean): void {
  belowUi = below;
}

export function workStaysBelowUi(): boolean {
  return belowUi;
}

export function atWorkPriority(
  file: string,
  args: readonly string[],
  below: boolean = belowUi,
): { file: string; args: string[] } {
  return below ? atUtilityQos(file, args) : { file, args: [...args] };
}
