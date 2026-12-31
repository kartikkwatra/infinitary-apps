import * as m from "./i18n/messages.generated";
import { CLOUD, environmentKindSchema, isGuest, RUNTIME_NAMES, type RuntimeFact } from "./runsIn";

/**
 * A project's Runs in, as its row and its change card name it. A saved name
 * this build does not know is shown as it stands, since the start that reads
 * it refuses and the person has to find what to change.
 */
export function runsInLabel(value: string | null | undefined): string {
  if (value == null) return m.settingsProjectsRunsInWorkingCopy();
  const known = environmentKindSchema.safeParse(value);
  if (!known.success) return value;
  return known.data === CLOUD ? m.settingsProjectsRunsInCloud() : RUNTIME_NAMES[known.data];
}

/** Why an app holds no task on the computer that said this, in a few words; nothing where it is ready. */
export function containerAppMark({ runtime, state }: RuntimeFact): string {
  switch (state) {
    case "ready":
      return "";
    case "missing":
      return m.settingsProjectsRunsInMissing();
    case "stopped":
      return m.settingsProjectsRunsInStopped();
    case "unsupported":
      return isGuest(runtime)
        ? m.settingsProjectsRunsInNeedsMac()
        : m.settingsProjectsRunsInUnsupported();
  }
}
