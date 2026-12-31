import { type Card, cardPresentation } from "@shared/cards";
import type { ShareItem } from "@shared/listingShare";
import type { TaskService } from "../tasks/taskService";
import type { TaskChange } from "../tasks/taskWriter";
import { openShareOf } from "./madeItems";
import { SHARE_MARKER_PREFIX, shareMarker } from "./shareFromApp";

/**
 * Share new version on the card that shows a finished change
 * (docs/listing-share.md, "Offered when a change is finished"): which of the
 * person's shared items changed since the last share, and which card's own
 * task made that change. A card reads the held answer, so drawing one never
 * waits on git, and everything it rests on is saved, so a restart offers the
 * same again.
 */

/** A shared item whose own copy changed since the last share, and the workspace commits that changed it. */
export type AheadItem = ShareItem & { name: string; version: string; commits: readonly string[] };

type Offers = NonNullable<Card["newVersions"]>;

export type NewVersionOffersParts = {
  ahead: () => Promise<readonly AheadItem[]>;
  tasks: Pick<TaskService, "get" | "listLive" | "markersFinding" | "markersOf" | "eventsOfKinds">;
  /** Reads the public list again: a share or a take back that just ended changed what it says. */
  relist: () => Promise<unknown>;
  redraw: () => void;
};

export class NewVersionOffers {
  private ahead: readonly AheadItem[] = [];
  /** Each task's own workspace commits, read once and again after its next one. */
  private readonly commits = new Map<string, ReadonlySet<string>>();
  /**
   * What each task's cards said when a redraw last went out, so a change that
   * moves none of it redraws nothing. A later reading never replaces it: most
   * readers of the cards send them to nobody.
   */
  private readonly told = new Map<string, string>();
  /**
   * The marker of each item whose share task is open, changed or not, or
   * closed with the public list not asked for since: until then an item just
   * taken back still reads as shared. A failed ask leaves the last list
   * standing, as Community does.
   */
  private readonly open = new Set<string>();
  private relisting = false;
  private reading: Promise<void> | undefined;
  private stale = false;
  private looking = false;

  constructor(private readonly parts: NewVersionOffersParts) {}

  /** The new versions a card offers, or undefined for none: a crewmate's note of finished work alone. */
  of(card: Pick<Card, "author" | "actions" | "taskId" | "ended">): Card["newVersions"] | undefined {
    if (card.author !== "crewmate" || !card.taskId || card.ended) return undefined;
    if (cardPresentation(card) !== "note") return undefined;
    const offers = this.offersOf(card.taskId);
    if (!this.told.has(card.taskId)) this.told.set(card.taskId, JSON.stringify(offers));
    return offers.length > 0 ? offers : undefined;
  }

  private offersOf(taskId: string): Offers {
    if (this.ahead.length === 0) return [];
    const activity = this.parts.tasks.get(taskId)?.activity;
    // A turn under way may still be changing the very files a version would take.
    if (activity === "running" || activity === "starting") return [];
    const own = this.commitsOf(taskId);
    const live = this.live();
    return this.ahead.flatMap(({ commits, ...item }) => {
      if (!commits.some((commit) => own.has(commit))) return [];
      const open = openShareOf(this.parts.tasks, live, item);
      if (open === "take-back" || (!open && this.open.has(shareMarker(item)))) return [];
      return [{ ...item, ...(open ? { preparing: true as const } : {}) }];
    });
  }

  private live(): string[] {
    return this.parts.tasks.listLive().map(({ id }) => id);
  }

  private commitsOf(taskId: string): ReadonlySet<string> {
    const held = this.commits.get(taskId);
    if (held) return held;
    const found = new Set<string>();
    for (const event of this.parts.tasks.eventsOfKinds(taskId, ["note"])) {
      const commit = event.data?.commit;
      if (typeof commit === "string") found.add(commit);
    }
    this.commits.set(taskId, found);
    return found;
  }

  /** Hears every task change, right after its commit; the writer waits, so it only marks what to read next. */
  heard({ taskIds, events, removed }: Pick<TaskChange, "taskIds" | "events" | "removed">): void {
    for (const id of removed) {
      this.commits.delete(id);
      this.told.delete(id);
    }
    let committed = false;
    for (const { kind, taskId, data } of events) {
      if (kind !== "note" || typeof data?.commit !== "string") continue;
      this.commits.delete(taskId);
      committed = true;
    }
    if (committed) void this.refresh();
    else if (removed.length > 0 || taskIds.some((id) => this.minds(id))) this.look();
  }

  /** Whether a task's change can move an offer: a card of its own was told one, or it is some item's share. */
  private minds(taskId: string): boolean {
    return this.told.has(taskId) || this.sharesOf([taskId]).size > 0;
  }

  /** Reads which items are ahead again; one asked for during a read runs once more after it. */
  refresh(): Promise<void> {
    this.stale = true;
    this.reading ??= this.read();
    return this.reading;
  }

  private async read(): Promise<void> {
    // A link's write is heard inside its transaction (`SharedCopyStore`), which must land first.
    await Promise.resolve();
    while (this.stale) {
      this.stale = false;
      try {
        this.ahead = await this.parts.ahead();
      } catch (error) {
        // The last answer stands: the next commit, share or hourly read asks again.
        console.warn("[listings] what a new version could take was not read:", error);
      }
    }
    // Cleared with no wait after the loop's last look, so no ask falls between the two.
    this.reading = undefined;
    this.settle();
  }

  private look(): void {
    if (this.looking) return;
    this.looking = true;
    setImmediate(() => {
      this.looking = false;
      this.settle();
    });
  }

  /** The share markers these tasks are found by. */
  private sharesOf(tasks: readonly string[]): Set<string> {
    const found = this.parts.tasks.markersFinding(tasks, { prefix: SHARE_MARKER_PREFIX });
    return new Set([...found.values()].flatMap((markers) => markers.map(({ marker }) => marker)));
  }

  private settle(): void {
    for (const marker of this.sharesOf(this.live())) this.open.add(marker);
    if (!this.relisting && this.closed().length > 0) void this.relist();
    this.redrawIfMoved();
  }

  /** The markers still held in `open` whose share task has closed. */
  private closed(): string[] {
    const now = this.sharesOf(this.live());
    return [...this.open].filter((marker) => !now.has(marker));
  }

  /** Reads the public list once for the shares that closed, and again for any that close meanwhile. */
  private async relist(): Promise<void> {
    this.relisting = true;
    for (let ended = this.closed(); ended.length > 0; ended = this.closed()) {
      try {
        await this.parts.relist();
      } catch (error) {
        console.warn("[listings] the shared list was not read after a share ended:", error);
      }
      await this.refresh();
      for (const marker of ended) this.open.delete(marker);
    }
    this.relisting = false;
    // Holds again an item shared anew meanwhile, and draws the ones let go of.
    this.settle();
  }

  private redrawIfMoved(): void {
    const moved = [...this.told].some(
      ([taskId, last]) => JSON.stringify(this.offersOf(taskId)) !== last,
    );
    if (!moved) return;
    // The redraw asks again for every card still up, so a closed one's task is let go of here.
    this.told.clear();
    this.parts.redraw();
  }
}
