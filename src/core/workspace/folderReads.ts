import type { HostChildProcess, HostChildSpawner } from "../host";
import {
  type FolderReadAnswer,
  type FolderReadArgs,
  type FolderReadKind,
  readHere,
  UNREAD,
} from "./folderReadsHere";

/**
 * Where the folder reads macOS may hold run (docs/macos-privacy.md, "A
 * folder the first mate asks about"). A read macOS holds keeps a thread of
 * the process that made it in the kernel until someone answers, and a
 * process ends only once its thread pool's threads have: a held read in the
 * app's own process kept the app from quitting. So the app reads in a
 * process of its own (./folderReadProcess.ts), ended with the app or after a
 * while with nothing to read. Without one, as in a test, reads run here.
 */

/** How long the read process waits with nothing to read before it ends. */
export const FOLDER_READS_IDLE_MS = 60_000;

export type FolderReadRequest = { id: number; kind: FolderReadKind; args: unknown[] };
export type FolderReadReply = { id: number; answer: unknown };

type Pending = { kind: FolderReadKind; settle: (answer: unknown) => void };

class ReadsApart {
  private child: HostChildProcess | undefined;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly spawner: HostChildSpawner,
    private readonly idleMs: number,
  ) {}

  read<K extends FolderReadKind>(kind: K, args: FolderReadArgs<K>): Promise<FolderReadAnswer<K>> {
    clearTimeout(this.idle);
    const child = this.child ?? this.start();
    if (!child) return readHere(kind, ...args);
    const id = this.nextId++;
    return new Promise((settle) => {
      this.pending.set(id, { kind, settle: settle as (answer: unknown) => void });
      child.postMessage({ id, kind, args } satisfies FolderReadRequest);
    });
  }

  /** Ends the process; each read it still had answers as unread. */
  stop(): void {
    clearTimeout(this.idle);
    const child = this.child;
    this.child = undefined;
    this.settleAll();
    child?.kill();
  }

  private start(): HostChildProcess | undefined {
    let child: HostChildProcess;
    try {
      child = this.spawner.spawn();
    } catch {
      return undefined;
    }
    this.child = child;
    child.onMessage((message) => {
      if (this.child !== child) return;
      const reply = message as Partial<FolderReadReply> | null;
      if (typeof reply?.id !== "number") return;
      const pending = this.pending.get(reply.id);
      if (!pending) return;
      this.pending.delete(reply.id);
      pending.settle(reply.answer);
      if (this.pending.size === 0) this.restAfterIdle();
    });
    child.onExit(() => {
      if (this.child !== child) return;
      this.child = undefined;
      clearTimeout(this.idle);
      this.settleAll();
    });
    return child;
  }

  private restAfterIdle(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), this.idleMs);
    this.idle.unref();
  }

  private settleAll(): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const { kind, settle } of pending) settle(UNREAD[kind]);
  }
}

let apart: ReadsApart | undefined;

/**
 * Folder reads run in processes `spawner` starts from now on. The one still
 * running is killed as this process exits, however it exits: `app.exit`
 * emits no `will-quit`. Answers the stop.
 */
export function readFoldersApart(
  spawner: HostChildSpawner,
  idleMs: number = FOLDER_READS_IDLE_MS,
): () => void {
  apart?.stop();
  const reads = new ReadsApart(spawner, idleMs);
  apart = reads;
  const stop = () => {
    process.off("exit", stop);
    reads.stop();
    if (apart === reads) apart = undefined;
  };
  process.once("exit", stop);
  return stop;
}

export function folderRead<K extends FolderReadKind>(
  kind: K,
  ...args: FolderReadArgs<K>
): Promise<FolderReadAnswer<K>> {
  return apart ? apart.read(kind, args) : readHere(kind, ...args);
}
