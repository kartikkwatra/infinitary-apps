import type { IntegrationKeys } from "../../secrets";
import { type McpRuns, parseRuns, runsWithKeys, STAYS_ON_LINE } from "./runs";
import type { McpSavedServer } from "./store";

type KeyCustody = {
  keysOf: () => IntegrationKeys | undefined;
  servers: () => readonly McpSavedServer[];
  serversReadWhole: boolean;
  adding: ReadonlyMap<string, Pick<McpSavedServer, "runs">>;
  update: (id: string, patch: Pick<McpSavedServer, "runs">) => void;
  runsLength: number;
};

export function mcpProgramKeys({
  keysOf,
  servers,
  serversReadWhole,
  adding,
  update,
  runsLength,
}: KeyCustody) {
  /**
   * Keep a line's values in Secrets, each under a fresh reference labelled
   * with the server and its variable, and answer the line naming them; a
   * line with no values, or only those that stay on it such as PATH, is
   * answered as it is. Undefined when Secrets cannot keep them now, with
   * none of them kept.
   */
  const keepValues = async (
    keys: IntegrationKeys,
    name: string,
    line: string,
  ): Promise<{ runs: string; kept: string[] } | undefined> => {
    const runs = parseRuns(line);
    const values =
      runs.kind === "program"
        ? Object.entries(runs.env).filter(([variable]) => !STAYS_ON_LINE.has(variable))
        : [];
    if (values.length === 0) return { runs: line, kept: [] };
    const refs: Record<string, string> = {};
    for (const [variable, value] of values) {
      const ref = await keys.keepHidden({
        label: `${name}: ${variable}`,
        value: Buffer.from(value, "utf8"),
        forProgram: true,
      });
      if (!ref) {
        await forgetKept(keys, Object.values(refs));
        return undefined;
      }
      refs[variable] = ref;
    }
    return { runs: runsWithKeys(line, refs), kept: Object.values(refs) };
  };

  /** Forget keys kept for a program that no saved or adding line still names; none while a line cannot be read. */
  const forgetKept = async (keys: IntegrationKeys, refs: readonly string[]) => {
    const named = namedRefs([...servers(), ...adding.values()]);
    if (!named) return;
    for (const ref of refs) if (!named.has(ref)) await keys.forgetHidden(ref).catch(() => false);
  };

  let moving: Promise<void> | undefined;
  /**
   * An earlier version kept a server's values on its line: each moves into
   * Secrets, then the line is saved naming them, so an interruption leaves
   * the line as it was. A key kept for a program that no line names - one
   * an interrupted move or addition kept - is forgotten first, but only when
   * the file was read whole and every line in it understood: a damaged file,
   * or one a newer build wrote, never makes a key look unused. Nothing
   * moves while Secrets cannot keep a key.
   */
  const moveKeys = (): Promise<void> => {
    const keys = keysOf();
    if (!keys?.shown()) return Promise.resolve();
    moving ??= (async () => {
      const kept = await keys.programKeys();
      if (!kept) return;
      const named = serversReadWhole ? namedRefs(servers()) : undefined;
      if (named)
        for (const ref of kept) {
          // An addition keeps its keys before its line is saved.
          if (adding.size > 0) break;
          if (!named.has(ref)) await keys.forgetHidden(ref).catch(() => false);
        }
      for (const server of [...servers()]) {
        let moved: { runs: string; kept: string[] } | undefined;
        try {
          moved = await keepValues(keys, server.name, server.runs);
        } catch {
          continue;
        }
        if (!moved || moved.kept.length === 0) continue;
        const current = servers().find((entry) => entry.id === server.id);
        if (!current || current.runs !== server.runs || moved.runs.length > runsLength) {
          for (const ref of moved.kept) await keys.forgetHidden(ref).catch(() => false);
          continue;
        }
        update(server.id, { runs: moved.runs });
      }
    })()
      // Tried again at the next launch; a line saved as it was still starts as before.
      .catch(() => undefined)
      .finally(() => {
        moving = undefined;
      });
    return moving;
  };

  return { keepValues, forgetKept, moveKeys };
}

/** Every kept key's reference the lines name; undefined when a line cannot be read, since it might name any. */
export function namedRefs(
  servers: readonly Pick<McpSavedServer, "runs">[],
): Set<string> | undefined {
  const named = new Set<string>();
  for (const server of servers) {
    let runs: McpRuns;
    try {
      runs = parseRuns(server.runs);
    } catch {
      return undefined;
    }
    if (runs.kind === "program") for (const ref of Object.values(runs.keys)) named.add(ref);
  }
  return named;
}
