import { hostPlatform } from "../platform";
import { type Repeat, restClock } from "../restClock";
import { macMemory } from "../silence/macMemory";
import type { CrewChange } from "../silence/memoryGuard";
import type { CrewEntry } from "../silence/memoryRule";
import { loadGroupExists } from "./loadGroup";
import type { LoadLine } from "./loadLine";
import { type ProcessRoots, processRoots } from "./processRoots";
import type { ShellGroups } from "./shellGroups";

/** How often a shell's group with nothing left in it is dropped, well before its number comes round again. */
const EMPTIED_EVERY_MS = 30_000;

type Sources = {
  shellGroups: Pick<ShellGroups, "follow">;
  loadLine: Pick<LoadLine, "followRunning">;
};

/**
 * What this app started for its crew, as the hard memory limit's guard needs
 * it (docs/run.md, "The hard memory limit"): each entry under the birth the
 * system gives its process, told to the guard in the same turn the app learns
 * of it, so the guard still knows it once this app stalls. On a Mac only.
 */
export class CrewPrograms {
  private readonly entries = new Map<string, CrewEntry>();
  /** Each run told of, as it was told. */
  private readonly runs = new Map<string, string>();
  private readonly listeners = new Set<(change: CrewChange) => void>();
  private following = false;

  constructor(
    private readonly options: {
      roots?: Pick<ProcessRoots, "follow">;
      /** The birth of the program under a number now, ended or not. */
      birthOf?: (pid: number) => string | null;
      groupExists?: (group: number) => boolean;
      every?: Repeat;
    } = {},
  ) {}

  /** Hears everything there is now, and each change from then on. */
  follow(listener: (change: CrewChange) => void): () => void {
    this.followRoots();
    this.listeners.add(listener);
    listener({ put: [...this.entries] });
    return () => this.listeners.delete(listener);
  }

  /** The app's crew shells and its heavy-run line, once it has made them. */
  attach({ shellGroups, loadLine }: Sources): () => void {
    const stops = [
      shellGroups.follow((group, shell) => {
        const key = `shell:${group}`;
        if (!shell) return this.change({ drop: [key] });
        const birth = this.leaderBirth(group, shell.started);
        if (birth !== undefined)
          this.change({ put: [[key, { kind: "shell", owner: shell.owner, group, birth }]] });
      }),
      loadLine.followRunning((running) => {
        const now = new Set(running.map(({ id }) => id));
        const drop = [...this.runs.keys()].filter((id) => !now.has(id));
        const put: [string, CrewEntry][] = [];
        for (const { id, group, started, owner, declaredBytes } of running) {
          // A run's group is shown to be its task's only once its launch is known.
          const told = `${owner} ${declaredBytes}`;
          if (this.runs.get(id) === told) continue;
          this.runs.set(id, told);
          const birth = this.leaderBirth(group, started);
          const run = { kind: "run", group, id, declaredBytes } as const;
          // A start that does not read as this leader's, as after a change of time zone, ties the
          // group to no task. It stays a run, so the task's own programs in it are not taken for
          // ones outside the line.
          put.push([
            `run:${id}`,
            birth === undefined
              ? { ...run, owner: null, birth: this.birthOf(group) }
              : { ...run, owner, birth },
          ]);
        }
        for (const id of drop) this.runs.delete(id);
        this.change({ put, drop: drop.map((id) => `run:${id}`) });
      }),
      (this.options.every ?? restClock.every)(EMPTIED_EVERY_MS, () => this.dropEmptied()),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }

  private followRoots(): void {
    if (this.following) return;
    this.following = true;
    (this.options.roots ?? processRoots).follow(({ pid, root }) => {
      const key = `root:${pid}`;
      const birth = root && this.birthOf(pid);
      this.change(root && birth ? { put: [[key, { ...root, pid, birth }]] } : { drop: [key] });
    });
  }

  /**
   * The birth of the program leading `group`: null once it ended and left the group to others,
   * undefined where another program has its number, so the group is not the one meant.
   */
  private leaderBirth(group: number, started: string | undefined): string | null | undefined {
    const birth = this.birthOf(group);
    if (birth === null || started === undefined) return birth;
    return wallClock(Date.parse(started)) === wallClock(Number(birth) * 1_000) ? birth : undefined;
  }

  private dropEmptied(): void {
    const exists = this.options.groupExists ?? loadGroupExists;
    const drop = [...this.entries].flatMap(([key, entry]) =>
      entry.kind === "shell" && !exists(entry.group) ? [key] : [],
    );
    this.change({ drop });
  }

  private change({ put = [], drop = [] }: CrewChange): void {
    const gone = drop.filter((key) => this.entries.delete(key));
    for (const [key, entry] of put) this.entries.set(key, entry);
    if (put.length === 0 && gone.length === 0) return;
    for (const listener of [...this.listeners]) listener({ put, drop: gone });
  }

  private birthOf(pid: number): string | null {
    return (this.options.birthOf ?? macBirthOf)(pid);
  }
}

/**
 * The date and time to the second without its zone, as the process table writes a start: in the
 * hour that comes twice as daylight saving ends, one text is two moments. The zone starts at
 * character 24 of a `Date`'s text.
 */
const wallClock = (at: number) => new Date(at).toString().slice(0, 24);

let memory: ReturnType<typeof macMemory> | undefined;
function macBirthOf(pid: number): string | null {
  memory ??= macMemory();
  return memory.program(pid)?.birth ?? null;
}

/** One for each app process, as `processRoots` is. */
export const crewPrograms = new CrewPrograms();

/** Tells the guard of the crew's shells and runs, on a Mac, the one system the limit works on. */
export function guardsCrewPrograms(sources: Sources): () => void {
  return hostPlatform() === "darwin" ? crewPrograms.attach(sources) : () => {};
}
