import type { z } from "zod";
import { readSaved, saveWhile } from "./savedFile";
import type { IntegrationKeys } from "./secrets";

/**
 * Forget the keys of a sign-in that ended, but those `named` says another
 * still names, then `drop` its record: only when none of its keys is left, so
 * one Secrets cannot forget now stays recorded for the next start.
 * The last key has no wait between reading that another names it and `drop`:
 * of two sign-ins that share it and end at once, the later one forgets it.
 */
export async function forgetEnded(
  keys: IntegrationKeys | undefined,
  refs: readonly (string | undefined)[],
  named: (ref: string) => boolean,
  drop: () => void,
): Promise<void> {
  let gone = true;
  for (const ref of refs)
    if (ref && !named(ref))
      gone = ((await keys?.forgetHidden(ref).catch(() => false)) ?? false) && gone;
  if (!gone) return;
  try {
    drop();
  } catch (error) {
    // The sign-in ended all the same; the next start drops its record.
    console.warn("[integrations] an ended sign-in is still in its file:", error);
  }
}

/**
 * The sign-ins one binding is ending, in a file of its own, 0600 beside its
 * records, so a build that does not know it still reads those
 * (docs/saved-data/sign-in-ending.md). A sign-in is `begin`-ed before the
 * record that names its keys goes, and is in the file until `end` forgot them,
 * whenever the app closes. A web MCP server's needs none: its record itself
 * stays until then (`mcpSignIns.ts`).
 */
export class EndingKeys<Ending extends object> {
  // Undefined when the file is there but not read whole: it is left as it is,
  // and what ends this run is kept in memory alone.
  private readonly launched: Ending[] | undefined;
  private endings: Ending[];
  /** What an earlier run of the app was ending as it closed. */
  private readonly left: Ending[];

  constructor(
    private readonly options: {
      root: string;
      file: string;
      /** The whole file: its sign-ins still to be ended. */
      schema: z.ZodType<{ endings: Ending[] }>;
      keys: IntegrationKeys;
      refsOf: (ending: Ending) => readonly (string | undefined)[];
      /** Whether a saved record names this key; undefined while one cannot be read, since it might. */
      named: (ref: string) => boolean | undefined;
      /** Ask the service to forget it, as far as it can be reached. */
      revoke?: (ending: Ending, token?: string) => Promise<void>;
    },
  ) {
    this.launched = this.read();
    this.endings = [...(this.launched ?? [])];
    this.left = [...this.endings];
  }

  /** Record a sign-in about to end, before the record naming its keys goes; one with no key needs no record. */
  begin(ending: Ending): Ending {
    if (!this.options.refsOf(ending).some(Boolean)) return ending;
    this.endings = [...this.endings, ending];
    try {
      this.save();
    } catch (error) {
      // It still ends in this run.
      console.warn("[integrations] a sign-in being ended could not be saved:", error);
    }
    return ending;
  }

  /** End one: the service is asked first, with the access key in hand if there is one, since asking can take its keys. */
  async end(ending: Ending, token?: string): Promise<void> {
    const { keys, refsOf, named, revoke } = this.options;
    await revoke?.(ending, token).catch(() => undefined);
    const refs = refsOf(ending);
    if (refs.some((ref) => ref && named(ref) === undefined)) return;
    await forgetEnded(
      keys,
      refs,
      (ref) =>
        named(ref) === true ||
        this.endings.some((other) => other !== ending && refsOf(other).includes(ref)),
      () => {
        this.endings = this.endings.filter((other) => other !== ending);
        this.save();
      },
    );
  }

  /** End what an earlier run of the app was still ending as it closed. */
  async endLeft(): Promise<void> {
    await Promise.all(this.left.splice(0).map((ending) => this.end(ending)));
  }

  private read(): Ending[] | undefined {
    const { root, file, schema } = this.options;
    try {
      return schema.parse(JSON.parse(readSaved(root, file))).endings;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      console.warn(`[integrations] ${file} could not be read; leaving it as it is`);
      return undefined;
    }
  }

  private save(): void {
    if (!this.launched) return;
    const { root, file } = this.options;
    saveWhile(this.endings.length > 0, root, file, { endings: this.endings });
  }
}
