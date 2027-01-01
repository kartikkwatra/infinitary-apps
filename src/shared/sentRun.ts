import { formatNumber } from "./i18n/format.ts";
import * as m from "./i18n/messages.generated.ts";

/** Where a waiting run was sent, and for how long: GitHub, or one of the person's own computers. */
export function sentRunWords(
  computer: string | undefined,
  sinceMs: number,
): { word: string; minutes: string } {
  const minutes = formatNumber(Math.max(0, Math.floor(sinceMs / 60_000)));
  if (computer === undefined)
    return {
      word: m.taskStatusRunningOnGithub(),
      minutes: m.taskStatusGithubMinutes({ minutes }),
    };
  const isolated = `\u2068${computer}\u2069`;
  return {
    word: m.uiTaskResourceRunRunning({ computer: isolated }),
    minutes: m.taskStatusComputerMinutes({ minutes, computer: isolated }),
  };
}
