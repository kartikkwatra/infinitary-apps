export type ProcessGroupOwner = { owner: string; started: string };

/** Explicit ownership of processes and declared groups; no command-line guessing (folders: `workingFolders`). */
export class ProcessRoots {
  private readonly roots = new Map<number, string>();
  private readonly groups = new Map<number, ProcessGroupOwner>();
  private readonly protectedRoots = new Set<number>();
  private readonly ownBrowsers = new Set<number>();

  add(pid: number, owner: string, protect = false): () => void {
    this.roots.set(pid, owner);
    if (protect) this.protectedRoots.add(pid);
    return () => {
      if (this.roots.get(pid) !== owner) return;
      this.roots.delete(pid);
      this.protectedRoots.delete(pid);
    };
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
    return () => this.ownBrowsers.delete(pid);
  }

  readOwnBrowsers(): ReadonlySet<number> {
    return new Set(this.ownBrowsers);
  }

  readGroups(): ReadonlyMap<number, ProcessGroupOwner> {
    return new Map(this.groups);
  }
}

/** One registry in each app process, shared by its shell jobs and Claude clients. */
export const processRoots = new ProcessRoots();
