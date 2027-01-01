export type ProcessGroupOwner = { owner: string; started: string };

/** A root or browser the app started, or null once it ended. */
export type RootChange = {
  pid: number;
  root:
    | { kind: "command"; owner: string }
    | { kind: "session"; owner: string; commandsSince?: number }
    | { kind: "browser" }
    | null;
};

/** Explicit ownership of processes and declared groups; no command-line guessing (folders: `workingFolders`). */
export class ProcessRoots {
  private readonly roots = new Map<number, string>();
  private readonly groups = new Map<number, ProcessGroupOwner>();
  private readonly protectedRoots = new Set<number>();
  private readonly sessionRoots = new Set<number>();
  private readonly ownBrowsers = new Set<number>();
  private readonly ownWork = new Set<number>();
  /** When each session that runs its commands inside its own process group ran its first, in seconds. */
  private readonly commandsSince = new Map<number, number>();
  private readonly listeners = new Set<(change: RootChange) => void>();

  /** A `session` is a crewmate's own model client, protected as well: its end cuts the session short. */
  add(pid: number, owner: string, protect: boolean | "session" = false): () => void {
    this.roots.set(pid, owner);
    if (protect) this.protectedRoots.add(pid);
    if (protect === "session") this.sessionRoots.add(pid);
    this.say(pid);
    return () => {
      if (this.roots.get(pid) !== owner) return;
      this.roots.delete(pid);
      this.protectedRoots.delete(pid);
      this.sessionRoots.delete(pid);
      this.commandsSince.delete(pid);
      this.say(pid);
    };
  }

  /**
   * The session `pid` is about to run a command inside its own process group: whatever it starts
   * itself from then on is a command, and what it started before is a helper it keeps.
   */
  runsCommand(pid: number, now = Date.now()): void {
    if (!this.sessionRoots.has(pid) || this.commandsSince.has(pid)) return;
    this.commandsSince.set(pid, Math.floor(now / 1_000));
    this.say(pid);
  }

  /** Hears every root and own browser there is, and each one that starts or ends from then on. */
  follow(listener: (change: RootChange) => void): () => void {
    this.listeners.add(listener);
    for (const pid of [...this.roots.keys(), ...this.ownBrowsers]) listener(this.changeOf(pid));
    return () => this.listeners.delete(listener);
  }

  private say(pid: number): void {
    if (this.listeners.size === 0) return;
    const change = this.changeOf(pid);
    for (const listener of [...this.listeners]) listener(change);
  }

  private changeOf(pid: number): RootChange {
    if (this.ownBrowsers.has(pid)) return { pid, root: { kind: "browser" } };
    const owner = this.roots.get(pid);
    if (owner === undefined) return { pid, root: null };
    if (!this.sessionRoots.has(pid)) return { pid, root: { kind: "command", owner } };
    const commandsSince = this.commandsSince.get(pid);
    return {
      pid,
      root: { kind: "session", owner, ...(commandsSince === undefined ? {} : { commandsSince }) },
    };
  }

  sessions(): ReadonlySet<number> {
    return new Set(this.sessionRoots);
  }

  protected(): ReadonlySet<number> {
    return new Set(this.protectedRoots);
  }

  read(): ReadonlyMap<number, string> {
    return new Map(this.roots);
  }

  /** A group outlives its leader; a reused leader PID in another group is not this owner. */
  addGroup(group: number, owner: string, started: string): () => void {
    const claim = { owner, started };
    this.groups.set(group, claim);
    return () => {
      if (this.groups.get(group) === claim) this.groups.delete(group);
    };
  }

  /**
   * A browser the app runs itself and gives a site a device in only on a
   * person's yes (the task browser's Chrome), which no task's program is under.
   */
  addOwnBrowser(pid: number): () => void {
    this.ownBrowsers.add(pid);
    this.say(pid);
    return () => {
      if (this.ownBrowsers.delete(pid)) this.say(pid);
    };
  }

  readOwnBrowsers(): ReadonlySet<number> {
    return new Set(this.ownBrowsers);
  }

  /**
   * A program the app runs for itself in a task's working copy, such as its
   * git: only that folder names the task, as it does a crewmate's own command.
   */
  addOwnWork(pid: number): () => void {
    this.ownWork.add(pid);
    return () => this.ownWork.delete(pid);
  }

  readOwnWork(): ReadonlySet<number> {
    return new Set(this.ownWork);
  }

  readGroups(): ReadonlyMap<number, ProcessGroupOwner> {
    return new Map(this.groups);
  }
}

/** One registry in each app process, shared by its shell jobs and Claude clients. */
export const processRoots = new ProcessRoots();
