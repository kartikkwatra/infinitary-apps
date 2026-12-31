import { randomUUID } from "node:crypto";
import { join, relative, sep } from "node:path";
import type {
  BringFacts,
  CopyState,
  MineItem,
  ShareAskFacts,
  ShareItem,
} from "@shared/listingShare";
import { type Listing, sameLogin } from "@shared/listings";
import { newestListed } from "@shared/newestListed";
import {
  COPY_CHANGES_SHOWN,
  COPY_FILES_SHOWN,
  type CopiesView,
  type CopyChange,
  type CopyChangeAnswer,
  type CopyChangeRequest,
  type CopyReadFailure,
  type CopySide,
  type LinkedItem,
  type SharedCopy,
  type UnmatchedListing,
} from "@shared/sharedCopies";
import type { ForgeWriteAsk } from "@shared/writeAsk";
import type { ListedFacts } from "../plugins/listingFacts";
import type { TaskService } from "../tasks/taskService";
import { BringChanged, broughtAt, writeBrought } from "./bringClick";
import { changedFiles, copyStands, type SideChange, sideChange } from "./copyStands";
import { commitsTold } from "./githubChanges";
import { type ItemLink, madeItems, ownListing } from "./madeItems";
import type { AheadItem } from "./newVersionOffers";
import {
  type ItemPlace,
  type OwnChange,
  ownAt,
  ownChanges,
  ownNow,
  ownSaved,
  stateName,
} from "./ownCopy";
import type { ShareHost } from "./shareCommand";
import {
  type CopyReading,
  keptId,
  type SharedCopyLink,
  type SharedCopyStore,
} from "./sharedCopyStore";
import { shareMarker } from "./shareFromApp";
import type { ShareGitHub } from "./shareGitHub";

/**
 * Each panel and runbook the person shared, linked to its shared copy
 * (docs/listing-share.md, "Linked copies"): who the link belongs to, which
 * copy changed since the last share and in what words, and what the person
 * keeps to themself. GitHub is only read here, through the person's own
 * sign-in, and an answer that does not come leaves the last one standing.
 */

const COPY_READ_EVERY_MS = 24 * 60 * 60 * 1000;
/** Proposed changes whose files are asked for, in a repository that holds more than this item. */
const PULLS_READ = 20;

type Tasks = Pick<
  TaskService,
  "listLive" | "markersFinding" | "markersOf" | "get" | "withShareAsks"
>;

export type SharedCopiesParts = {
  store: SharedCopyStore;
  workspaceDir: string;
  /** The app's own folder for a read's scratch files. */
  scratchDir: string;
  items: ShareHost["items"];
  login: ShareHost["login"];
  github: ShareHost["github"];
  /** The public list as last read, asking for nothing. */
  held: () => Promise<readonly Listing[] | null>;
  /** What the registry says of its items beside the list, as last read. */
  facts: () => Promise<ListedFacts>;
  tasks: Tasks;
  /**
   * Runs a write to one of the captain's own items beside no other git write
   * of the workspace, and has the app read the item again after
   * (`PersonalExtensions.changeOwn`); answers the task building it, when one is.
   */
  changeOwn: (item: ShareItem, write: () => Promise<void>) => Promise<{ building: string } | null>;
  now: () => number;
};

type Items = Awaited<ReturnType<ShareHost["items"]>>;

/** What a share of an item that already has a shared copy must know (`shareDraft.ts`, `shareFromApp.ts`). */
export type LinkedShare = Pick<
  SharedCopyLink,
  "listing" | "repository" | "repositoryId" | "folder" | "own" | "shared" | "kept" | "samples"
>;

export class SharedCopies {
  private readonly reading = new Map<string, Promise<void>>();

  constructor(private readonly parts: SharedCopiesParts) {}

  /** Which listing each item is linked to, for whoever asks whose a listing is (`ownListing`). */
  links(): ItemLink[] {
    return this.parts.store.list();
  }

  /** At a start: every share the app sent before it kept links, and any whose click the app never finished noting. */
  async fill(): Promise<void> {
    const items = await this.parts.items();
    const sent = this.parts.tasks
      .withShareAsks()
      .flatMap(({ id, delivery }) =>
        (delivery?.writeAsks ?? [])
          .filter((ask): ask is ForgeWriteAsk => "share" in ask && ask.share?.change === "list")
          .filter((ask) => ask.outcome?.kind === "answered")
          .map((ask) => ({ taskId: id, at: ask.at, share: ask.share as ShareAskFacts })),
      )
      .sort((a, b) => b.at - a.at);
    // Newest first, and one for an item: an older share may be of a listing the item has since left.
    const settled = new Set<string>();
    for (const { taskId, at, share } of sent) {
      const item = share.own?.item ?? this.askedFor(taskId, share, items);
      const place = item && this.placeOf(items, item);
      if (!item || !place || settled.has(place.path)) continue;
      settled.add(place.path);
      const known = [this.parts.store.get(share.listing.id), this.linkOf(item)];
      if (known.some((link) => link && link.at >= at)) continue;
      this.link(item, share, at, share.own?.state ?? (await ownAt(place, at)));
    }
    await this.matchNames(items);
  }

  /** The click published a share, so both copies are level now. */
  sent(share: ShareAskFacts, at: number): void {
    if (share.change !== "list" || !share.own) return;
    try {
      this.link(share.own.item, share, at, share.own.state, this.parts.now());
    } catch (error) {
      // The share is out all the same, and the next start links it from its kept ask.
      console.warn(`[listings] ${share.listing.id} could not be linked:`, error);
    }
  }

  private link(
    item: ShareItem,
    share: ShareAskFacts,
    at: number,
    own: CopyState | null,
    /** When GitHub took the files, where that was just now. */
    landed?: number,
  ): void {
    const { listing, login, repository, files } = share;
    const commit = listing.versions.at(-1)?.commit;
    if (!repository || !files || !commit) return;
    const known = this.parts.store.get(listing.id);
    const same = known?.item === item.id && known.kind === item.kind ? known : undefined;
    // What they keep to themself stays with the item, whichever listing it goes out under.
    const older = this.linkOf(item);
    const kept = older?.kept ?? [];
    // What the same click brought in first is in their copy now, and the draft could not know that commit.
    const level =
      share.bring && own && older?.own
        ? {
            ...own,
            commit: older.own.commit,
            ...(own.behind && older.own.brought ? { brought: older.own.brought } : {}),
          }
        : own;
    const samples = share.samples ?? older?.samples;
    const shared = Object.fromEntries(files.map(({ path, blob }) => [path, blob]));
    this.parts.store.put({
      listing: listing.id,
      kind: item.kind,
      item: item.id,
      by: "share",
      at,
      author: login,
      repositoryId: listing.repositoryId ?? same?.repositoryId ?? null,
      repository: `${login}/${repository.name}`,
      ...(listing.folder ? { folder: listing.folder } : {}),
      own: level,
      shared: { commit, files: shared },
      kept: kept.filter((change) => !share.sharesKept?.includes(keptId(change))),
      ...(samples === undefined ? {} : { samples }),
      ...(landed === undefined
        ? {}
        : {
            reading: {
              at: landed,
              commit,
              files: shared,
              since: commit,
              changes: [],
              ...(same?.reading?.proposed ? { proposed: same.reading.proposed } : {}),
            },
          }),
    });
  }

  /** The item a share from before links named only on its task: by its marker, else by its listing's id. */
  private askedFor(taskId: string, { listing }: ShareAskFacts, items: Items) {
    const markers = new Set(this.parts.tasks.markersOf(taskId));
    return (
      items.find((item) => markers.has(shareMarker(item))) ??
      items.find(({ kind, id }) => kind === listing.kind && id === listing.id)
    );
  }

  /** Links each item with no link to the listing of theirs that carries its own id. */
  private async matchNames(items: Items): Promise<void> {
    const listings = await this.parts.held();
    const login = this.parts.login();
    if (!listings || !login) return;
    const links = this.links();
    for (const item of items) {
      if (links.some((link) => link.kind === item.kind && link.item === item.id)) continue;
      const listing = ownListing(listings, item, login, links);
      if (listing) this.linkListed(item, listing, "name");
    }
  }

  /** The app sent no share for this one, so what both copies held is read from GitHub and the workspace later. */
  private linkListed(item: ShareItem | null, listing: Listing, by: "name" | "choice"): void {
    const { id, kind, author, repositoryId, repository, folder } = listing;
    this.parts.store.put({
      listing: id,
      kind,
      item: item?.id ?? null,
      by,
      at: this.parts.now(),
      author,
      repositoryId,
      repository: repository.replace("https://github.com/", ""),
      ...(folder ? { folder } : {}),
      own: null,
      shared: { commit: newestListed(listing).commit, files: null },
      kept: [],
    });
  }

  private placeOf(items: Items, { kind, id }: ShareItem): ItemPlace | undefined {
    const { workspaceDir } = this.parts;
    const folder = items.find((item) => item.kind === kind && item.id === id)?.folder;
    if (folder === undefined) return undefined;
    return { workspaceDir, kind, path: relative(workspaceDir, folder).split(sep).join("/") };
  }

  private scratch(): string {
    return join(this.parts.scratchDir, `shared-copy-${randomUUID()}`);
  }

  /** The person's items with how each stands in the public list. */
  made(): Promise<MineItem[]> {
    return madeItems({ ...this.parts, links: () => this.links() });
  }

  /** Mine as it stands, asking GitHub again first when `fresh`. */
  async view(fresh: boolean): Promise<CopiesView> {
    const { parts } = this;
    const items = await parts.items();
    await this.matchNames(items);
    if (fresh) await this.read(() => true);
    const listings = await parts.held();
    const login = parts.login();
    const links = parts.store.list();
    const made = await this.made();
    return {
      items: await Promise.all(
        made.map(async (item): Promise<LinkedItem> => {
          const link = links.find((one) => one.listing === item.listing);
          const place = link && item.stands === "shared" && this.placeOf(items, item);
          return place ? { ...item, copy: await this.copyOf(link, place) } : item;
        }),
      ),
      unmatched: unmatchedOf(listings ?? [], login, items, links),
    };
  }

  /**
   * Each shared item whose own copy changed since the last share, with the
   * commits that changed it, read from what is saved here alone.
   */
  async ahead(): Promise<AheadItem[]> {
    const { parts } = this;
    const links = parts.store.list();
    if (links.length === 0) return [];
    const items = await parts.items();
    const found = await Promise.all(
      (await this.made()).map(async ({ kind, id, name, stands, version, listing }) => {
        const own = links.find((link) => link.listing === listing)?.own;
        const place = this.placeOf(items, { kind, id });
        if (stands !== "shared" || !version || !own || !place) return [];
        const now = await ownNow(place, this.scratch());
        const files = now ? changedFiles(own.files, now.files) : [];
        if (files.length === 0) return [];
        const commits = (await ownChanges(place, own, files)).map(({ commit }) => commit);
        return [{ kind, id, name, version, commits }];
      }),
    );
    return found.flat();
  }

  private async copyOf(link: SharedCopyLink, place: ItemPlace): Promise<SharedCopy> {
    const { own, shared, reading, asked } = link;
    const now = own && (await ownNow(place, this.scratch()));
    const yours = sideChange(own?.files ?? null, now?.files ?? null);
    const theirs = sideChange(shared.files, reading?.files ?? null);
    return {
      stands: copyStands(yours, theirs),
      ...(own && now && yours?.length
        ? {
            yours: {
              ...sideOf(yours, (await ownChanges(place, own, yours)).map(this.told)),
              seen: stateName(now.files),
            },
          }
        : {}),
      ...(theirs?.length ? { theirs: theirSide(link, theirs) } : {}),
      ...(reading ? { readAt: reading.at } : {}),
      ...(asked?.failed ? { failed: asked.failed } : {}),
      ...(reading?.proposed ? { proposed: reading.proposed } : {}),
      ...(link.by === "choice" ? { chosen: true as const } : {}),
    };
  }

  private readonly told = ({ words, at, taskId }: OwnChange): CopyChange => {
    const task = taskId === undefined ? undefined : this.parts.tasks.get(taskId);
    return {
      words,
      at,
      ...(task ? { task: { id: task.id, key: task.key, title: task.title } } : {}),
    };
  };

  /** The daily read: each shared repository not asked about for a day. */
  async refreshDaily(): Promise<void> {
    const now = this.parts.now();
    await this.matchNames(await this.parts.items());
    await this.read(({ asked, reading }) => {
      const last = asked?.at ?? reading?.at;
      // A clock set back leaves a time from the future, whose age says nothing.
      return last === undefined || now < last || now - last >= COPY_READ_EVERY_MS;
    });
  }

  private async read(due: (link: SharedCopyLink) => boolean): Promise<void> {
    const items = await this.parts.items();
    await Promise.all(
      this.parts.store.list().map((link) => {
        const { listing, kind, item } = link;
        if (item === null || !due(link)) return undefined;
        const place = this.placeOf(items, { kind, id: item });
        if (!place) return undefined;
        const going =
          this.reading.get(listing) ??
          this.readOne(link, place).finally(() => this.reading.delete(listing));
        this.reading.set(listing, going);
        return going;
      }),
    );
  }

  private async readOne(link: SharedCopyLink, place: ItemPlace): Promise<void> {
    const { store, now } = this.parts;
    const at = now();
    // A share or another choice that lands during this read makes its answer an old one.
    const unmoved = (newest: SharedCopyLink) =>
      newest.item === link.item && newest.shared.commit === link.shared.commit;
    const failed = (why: CopyReadFailure) =>
      store.change(link.listing, (newest) =>
        unmoved(newest) ? { ...newest, asked: { at, failed: why } } : undefined,
      );
    const github = this.parts.github();
    if (!github) return failed("signed-out");
    try {
      const said = await this.ask(github, link, place, at);
      if (!said) return failed("gone");
      store.change(link.listing, (newest) =>
        unmoved(newest)
          ? { ...newest, ...said, own: newest.own ?? said.own, asked: { at } }
          : undefined,
      );
    } catch (error) {
      console.warn(`[listings] the shared copy ${link.listing} could not be read:`, error);
      failed("unreachable");
    }
  }

  /** What GitHub says of one shared copy, or undefined where its repository or saved commit is gone. */
  private async ask(github: ShareGitHub, link: SharedCopyLink, place: ItemPlace, at: number) {
    const repository =
      link.repositoryId === null
        ? await github.repository(link.repository)
        : await github.repositoryById(link.repositoryId);
    if (!repository) return undefined;
    const { id } = repository;
    const head = await github.commitAt(id, repository.defaultBranch);
    if (!head) return undefined;
    const { commit } = link.shared;
    const was = link.shared.files ?? (await github.filesAt(id, commit, link.folder));
    if (!was) return undefined;
    const files =
      head.sha === commit ? was : ((await github.filesAt(id, head.sha, link.folder)) ?? {});
    const moved = changedFiles(was, files).length > 0;
    const proposed = await proposedIn(github, id, repository, link.folder);
    const reading: CopyReading = {
      at,
      commit: head.sha,
      files,
      since: commit,
      changes: moved ? await commitsTold(github, id, commit, head.sha, link.folder) : [],
      ...(proposed ? { proposed } : {}),
    };
    return {
      repositoryId: id,
      repository: repository.fullName,
      shared: { commit, files: was },
      reading,
      own: link.own ?? (await this.ownWhenShared(github, id, commit, place)),
    };
  }

  /** The person's own files when a commit the app did not make went up, else as they are today. */
  private async ownWhenShared(
    github: ShareGitHub,
    id: number,
    commit: string,
    place: ItemPlace,
  ): Promise<CopyState | null> {
    const made = await github.commitAt(id, commit);
    return (made && (await ownAt(place, made.at))) ?? ownSaved(place, this.scratch());
  }

  async change(request: CopyChangeRequest): Promise<CopyChangeAnswer> {
    return request.act === "keep"
      ? this.keep(request.item, request.seen)
      : this.match(request.listing, request.item);
  }

  /** Moves only the person's own saved state forward, and remembers what later versions leave out. */
  private async keep(item: ShareItem, seen: string): Promise<CopyChangeAnswer> {
    const link = this.linkOf(item);
    const place = this.placeOf(await this.parts.items(), item);
    if (!link?.own || !place) return { done: false, why: "unavailable" };
    const { own } = link;
    const now = await ownSaved(place, this.scratch());
    // Only the change its line described may be kept, never one that came after.
    if (!now || stateName(now.files) !== seen) return { done: false, why: "changed" };
    const files = sideChange(own.files, now.files) ?? [];
    if (files.length === 0) return { done: false, why: "changed" };
    const changes = (await ownChanges(place, own, files)).map(this.told);
    let done = false;
    this.parts.store.change(link.listing, (newest) => {
      if (newest.own?.tree !== own.tree) return undefined;
      done = true;
      const kept = { at: this.parts.now(), from: own.tree, to: now.tree, files: [...files] };
      return { ...newest, own: now, kept: [...newest.kept, { ...kept, changes }] };
    });
    return done ? { done } : { done: false, why: "changed" };
  }

  /**
   * The captain's yes to bring GitHub's changes in: their copy becomes the
   * files the card held, and both saved states move with it. Run again after
   * a stop it goes on from where that was; a copy that moved since is refused
   * untouched. `published` is the commit a share on the same card put out.
   */
  async bringIn(bring: BringFacts, published?: string): Promise<void> {
    const place = this.placeOf(await this.parts.items(), bring.item);
    const held = await this.parts.changeOwn(bring.item, async () => {
      const link = this.linkOf(bring.item);
      if (!link?.own || !place)
        // i18n-exempt: served to the crewmate as why nothing was brought in
        throw new BringChanged("the captain's own copy is not there any more");
      const { own, shared } = link;
      if (published !== undefined && shared.commit === published) return;
      if (shared.commit === bring.shared.commit)
        if (own.tree === bring.saved.tree || (await broughtAt(place, bring))) return;
      if (own.tree !== bring.level.own || shared.commit !== bring.level.shared)
        // i18n-exempt: served to the crewmate as why nothing was brought in
        throw new BringChanged(
          "the shared copy was shared or brought in again since the card was shown",
        );
      const commit = await writeBrought(place, bring, this.scratch());
      this.parts.store.change(link.listing, (newest) => broughtLink(newest, bring, commit));
    });
    if (held)
      // i18n-exempt: served to the crewmate as why nothing was brought in
      throw new BringChanged("another task is changing the captain's own copy right now");
  }

  private async match(listingId: string, itemId: string | null): Promise<CopyChangeAnswer> {
    const unavailable = { done: false, why: "unavailable" } as const;
    const { store } = this.parts;
    const login = this.parts.login();
    const listing = (await this.parts.held())?.find((one) => one.id === listingId);
    if (!listing || !login || !sameLogin(listing.author, login)) return unavailable;
    const items = await this.parts.items();
    // A link a share made is a fact, not a choice.
    if (store.get(listingId)?.by === "share" && this.linked(items, listingId)) return unavailable;
    if (itemId === null) {
      this.linkListed(null, listing, "choice");
      return { done: true };
    }
    const item = items.find((one) => one.kind === listing.kind && one.id === itemId);
    const held = item && this.linkOf(item);
    if (!item || (held && held.listing !== listingId)) return unavailable;
    if (!held) this.linkListed(item, listing, "choice");
    await this.read((link) => link.listing === listingId);
    return { done: true };
  }

  private linkOf({ kind, id }: ShareItem): SharedCopyLink | undefined {
    return this.parts.store.list().find((link) => link.kind === kind && link.item === id);
  }

  private linked(items: Items, listing: string): boolean {
    const link = this.parts.store.get(listing);
    return items.some((item) => item.kind === link?.kind && item.id === link.item);
  }

  /** What a new share of `item` must know of the copy already shared, or undefined for a first one. */
  linkedShare(item: ShareItem): LinkedShare | undefined {
    const link = this.linkOf(item);
    if (!link) return undefined;
    const { listing, repository, repositoryId, folder, own, shared, kept, samples } = link;
    return {
      listing,
      repository,
      repositoryId,
      ...(folder ? { folder } : {}),
      own,
      shared,
      kept,
      ...(samples === undefined ? {} : { samples }),
    };
  }

  /** `linkedShare`, with GitHub asked first for how both copies stood where no share of the app's says it. */
  async leveled(item: ShareItem): Promise<LinkedShare | undefined> {
    const link = this.linkOf(item);
    if (link && (!link.own || !link.shared.files))
      await this.read(({ listing }) => listing === link.listing);
    return this.linkedShare(item);
  }

  /** What changed in the person's own copy since both were level, or null where that is unknown. */
  async ownSince(
    place: ItemPlace,
    own: CopyState | null,
    now: CopyState | null,
  ): Promise<{ files: string[]; changes: CopyChange[] } | null> {
    if (!own || !now) return null;
    const files = changedFiles(own.files, now.files);
    return { files, changes: (await ownChanges(place, own, files)).map(this.told) };
  }

  /**
   * Whose item a task's draft is, with that item's files as they are now:
   * the one the crewmate named, else the one its press named, the one its
   * listing is linked to, or the one that carries the draft's own id.
   * Before there is a draft, only the first two can say.
   */
  async drafting(
    taskId: string,
    draft: ShareItem | undefined,
    named: string | undefined,
  ): Promise<{ item: ShareItem; place: ItemPlace; state: CopyState | null } | undefined> {
    const items = await this.parts.items();
    const markers = new Set(this.parts.tasks.markersOf(taskId));
    const linked = draft && this.parts.store.get(draft.id);
    const fits = (one: Pick<ShareItem, "kind">) => !draft || one.kind === draft.kind;
    const same = (id: string | null | undefined) => items.find((one) => fits(one) && one.id === id);
    const found =
      named === undefined
        ? (items.find((one) => fits(one) && markers.has(shareMarker(one))) ??
          same(linked && fits(linked) ? linked.item : undefined) ??
          same(draft?.id))
        : same(named);
    const place = found && this.placeOf(items, found);
    if (!found || !place) return undefined;
    const { kind, id } = found;
    return { item: { kind, id }, place, state: await ownSaved(place, this.scratch()) };
  }
}

/** A link once both states hold what was brought; GitHub's newer answer, and what waits there, stay. */
function broughtLink(link: SharedCopyLink, bring: BringFacts, commit: string): SharedCopyLink {
  const { at, shared, saved } = bring;
  const { reading, own } = link;
  const newer = reading !== undefined && reading.at > at && reading.commit !== shared.commit;
  return {
    ...link,
    own: {
      commit,
      ...saved,
      ...(saved.behind ? { brought: [...(own?.brought ?? []), commit] } : {}),
    },
    shared,
    kept: [...link.kept, ...(bring.kept ?? [])],
    reading: newer
      ? reading
      : {
          at: Math.max(at, reading?.at ?? at),
          ...shared,
          since: shared.commit,
          changes: [],
          ...(reading?.proposed ? { proposed: reading.proposed } : {}),
        },
  };
}

function sideOf(files: readonly string[], changes: readonly CopyChange[]): CopySide {
  return {
    files: files.slice(0, COPY_FILES_SHOWN),
    moreFiles: Math.max(0, files.length - COPY_FILES_SHOWN),
    changes: changes.slice(0, COPY_CHANGES_SHOWN),
    moreChanges: Math.max(0, changes.length - COPY_CHANGES_SHOWN),
  };
}

const theirSide = ({ shared, reading }: SharedCopyLink, files: NonNullable<SideChange>) =>
  // Words read against another saved commit would tell of changes already shared.
  sideOf(files, reading?.since === shared.commit ? reading.changes : []);

function unmatchedOf(
  listings: readonly Listing[],
  login: string | undefined,
  items: Items,
  links: readonly SharedCopyLink[],
): UnmatchedListing[] {
  if (!login) return [];
  return listings
    .filter((one) => sameLogin(one.author, login) && !one.withdrawn)
    .filter((one) => !items.some((item) => ownListing([one], item, login, links)))
    .map((one) => ({
      listing: one.id,
      kind: one.kind,
      name: one.name,
      version: newestListed(one).version,
      ...(links.some((link) => link.listing === one.id && link.item === null)
        ? { none: true as const }
        : {}),
    }));
}

/** The proposed changes that wait on the shared folder. */
async function proposedIn(
  github: ShareGitHub,
  id: number,
  { fullName, defaultBranch }: { fullName: string; defaultBranch: string },
  folder: string | undefined,
): Promise<CopyReading["proposed"]> {
  let pulls = await github.openPulls(id, defaultBranch);
  if (folder) {
    const touching = await Promise.all(
      pulls
        .slice(0, PULLS_READ)
        .map(async ({ number }) =>
          (await github.pullFiles(id, number)).some((file) => file.startsWith(`${folder}/`)),
        ),
    );
    pulls = pulls.filter((_, at) => touching[at]);
  }
  const [first] = pulls;
  if (!first) return undefined;
  return {
    count: pulls.length,
    url: pulls.length === 1 ? first.url : `https://github.com/${fullName}/pulls`,
  };
}
