import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import type { FmEvent } from "@shared/events";
import { saidLine } from "@shared/i18n/said";
import type { AddedListing } from "@shared/listings";
import type { ManagedPolicy } from "@shared/managedPolicy";
import { type OffPanel, sameOffPanel } from "@shared/personal/panelRemoval";
import { canonicalCapabilities, type PluginCapabilities } from "@shared/plugins/manifest";
import { runbookPanelSlice } from "@shared/runbooks";
import { errorText } from "../personal/errorText";
import { panelAddedLine, panelUpdatedLine } from "../personal/panelLines";
import type { PersonalStore } from "../personal/personalStore";
import { checkRunbookFiles } from "../runbooks/runbookFiles";
import type { Runbooks } from "../runbooks/runbooks";
import { runbookAddedLine, runbookConsentTitle, runbookRemovedLine } from "../runbooks/words";
import {
  type ConsentSource,
  panelConsentBody,
  panelConsentTitle,
  runbookConsentBody,
} from "./consentWords";
import {
  gitSourceOf,
  judgeSource,
  limitsSources,
  refusedAtClick,
  type SourcePlace,
  type SourceVerdict,
  sourcePlaceOf,
} from "./installSources";
import { checkInstallTree, type InstallableRunbook, type InstallItem } from "./installTree";
import { goneAtClick, type ListedAdd, listedAdd, notAsListed, notListedWords } from "./listedAdd";
import type { ListingIndex } from "./listingIndex";
import type {
  PluginInstallSource,
  PluginRecord,
  PluginRecords,
  StagedPlugin,
} from "./pluginRecords";
import {
  type FetchedPlugin,
  fetchPluginSource,
  gitFetchAddress,
  type PluginFetcher,
  PluginSourceError,
  sourceIdentity,
} from "./pluginSource";

/**
 * Install by talking (one plugin vehicle, Phase A item 3; captain's A2a):
 * the Firstmate's `install_plugin` call names npm, a git address or a
 * folder, and the installer
 *
 * 1. fetches it as plain files and pins it (./pluginSource.ts);
 * 2. checks it is a panel this version can hold - one manifest with a
 *    name and a version, a `panel.tsx` whose imports the compiler admits,
 *    a lint with no refusal, capabilities the host serves, and NO server
 *    code: an installed plugin runs nothing of its own in the core in v1
 *    (A1a) - and refuses with one sentence otherwise;
 * 3. stages it and puts ONE consent card in front of the captain, built
 *    from `consentSummary`: what it can read, in his words. Only his click
 *    on "Add it" - a host effect, which the app never lets a card body or
 *    an agent run - puts it in (`add`); only "Don't add" turns it down
 *    (`decline`). The minus keeps the staged offer pending;
 * 4. on "Add it" moves the files into `userData/plugins/<id>`, records the
 *    consented capabilities, says so in one feed line, and rescans - the
 *    plugin host then registers it beside the captain's own panels.
 *
 * A tree with runbook.json takes guidance admission instead: its own consent
 * every time, and a declared built-in replacement. Its add card names each
 * panel the runbook lists and what it can read, and one click agrees to the
 * guidance and the panels together; the record keeps each panel's grants,
 * and the panels show while the runbook is on (docs/runbooks.md, "Panels").
 *
 * A listed one (docs/personal-panels.md, "Adding a listed one") is named by
 * its listing's id: the public index says which repository, folder and commit
 * that is, and from there it is the git add above, held to that one commit at
 * the fetch and to the index again at the click. Its card shows what the
 * files reach, as any other's does; the index words nothing on it.
 *
 * An update of a panel already added asks again only when its
 * capabilities differ from what he agreed to; otherwise it goes straight
 * in with one feed line. `uninstall` is `personalize remove`'s for a panel
 * he added.
 */
export type PluginInstallRequest = {
  /** `listed`: `spec` is a public listing's id. */
  source: PluginInstallSource | "listed";
  spec: string;
  action?: "add" | "remove";
};

/** An add whose place is known: a listed one's is its repository at the listed commit. */
type PlacedRequest = { source: PluginInstallSource; spec: string; listed?: ListedAdd };

export type PluginCards = {
  raise: (card: Omit<Card, "author" | "priority" | "status" | "createdAt">) => void;
  withdraw: (id: string, reason: string) => void;
  has: (id: string) => boolean;
};

export type PluginInstallerOptions = {
  records: PluginRecords;
  runbooks?: Runbooks;
  pluginsDir: string;
  stagingDir: string;
  /** Where a staged panel is compiled to prove its imports; never served. */
  checkCacheDir: string;
  store: PersonalStore;
  cards: PluginCards;
  broadcast: (event: FmEvent) => void;
  /** The plugin host's rescan; the snapshot it pushes is what registers a panel. */
  refresh: () => Promise<void>;
  /** Ids an added plugin may not take: the app's own panels and the captain's own. */
  reservedIds: () => Promise<string[]>;
  hasOwnPanel?: (id: string) => Promise<boolean>;
  offPanel?: (id: string) => Promise<OffPanel | null>;
  /** Forgets the captain's press in the panels whose slices `which` names (`PersonalExtensions.forgetSlicePresses`). */
  forgetPresses?: (which: (slice: string) => boolean) => void;
  /** Whether the one switch has the panels on (A3a); an add while off says so. */
  panelsOn: () => boolean;
  fetch?: PluginFetcher;
  /** The public list a listed add is resolved by; absent, none is. */
  listings?: Pick<ListingIndex, "newest" | "still">;
  /**
   * The home's administrator policy, whose `allowedInstallSources` says
   * where an add may come from (docs/managed-policy.md, "Install sources").
   */
  policy?: () => ManagedPolicy;
  /** The address git fetches once the person's git settings rewrite it (`gitFetchAddress`). */
  gitAddress?: (address: string, cwd: string) => Promise<string>;
  log?: (message: string) => void;
};

export function consentCardId(pluginId: string): string {
  return `card-plugin-${pluginId}`;
}

/** An install `commit` moved aside while its update goes in: `.old-<id>-<uuid>`. */
const OLD_INSTALL = /^\.old-(.+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class PluginInstaller {
  private readonly fetch: PluginFetcher;
  private readonly gitAddress: (address: string, cwd: string) => Promise<string>;
  private readonly log: (message: string) => void;
  /** One operation per plugin at a time: an add racing an uninstall would leave half of each. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: PluginInstallerOptions) {
    this.fetch = options.fetch ?? fetchPluginSource;
    this.gitAddress = options.gitAddress ?? gitFetchAddress;
    this.log = options.log ?? (() => {});
  }

  /** The Firstmate's install: fetch, check, and either ask or (an unchanged-grant update) apply. */
  install(request: PluginInstallRequest): Promise<string> {
    return this.serial(() => this.runInstall(request));
  }

  /** The captain's "Add it" on the consent card. */
  add(id: string): Promise<void> {
    return this.serial(() => this.runAdd(id));
  }

  /** The captain's explicit "Don't add"; the minus never declines the offer. */
  decline(id: string): Promise<void> {
    return this.serial(() => this.runDecline(id));
  }

  /** Remove an installed item and its records, with the same queue as add. */
  uninstall(id: string): Promise<{ removed: boolean; title?: string; keptSharedState?: boolean }> {
    return this.serial(() => this.runUninstall(id));
  }

  /** A panel row cannot remove a runbook that has since taken the same id. */
  uninstallPanel(
    id: string,
    confirmed?: OffPanel,
  ): Promise<{ removed: boolean; title?: string; keptSharedState?: boolean }> {
    return this.serial(() => this.runUninstall(id, "panel", confirmed));
  }

  /**
   * At boot: a staged plugin whose card is no longer on the stack was
   * answered or lost while the app was down, and nothing adds it now; a
   * staging directory no record explains goes too.
   */
  reconcile(): Promise<void> {
    // In the chain, so no install of this run is ever mid-way while it sweeps.
    return this.serial(() => this.runReconcile());
  }

  private async runReconcile(): Promise<void> {
    for (const record of this.options.records.pending()) {
      if (this.options.cards.has(consentCardId(record.id))) continue;
      this.options.records.dropPending(record.id);
      await rm(join(this.options.stagingDir, record.id), { recursive: true, force: true });
    }
    // What a quit mid-install left (INF-3307 audit): a fetch, a check, a
    // staged copy no pending record names, or an install moved aside for an
    // update that never landed - which goes back in place if nothing took it.
    const pending = new Set(this.options.records.pending().map((record) => record.id));
    for (const name of await readdir(this.options.stagingDir).catch(() => [])) {
      if (pending.has(name)) continue;
      const path = join(this.options.stagingDir, name);
      const id = OLD_INSTALL.exec(name)?.[1];
      const target = id ? join(this.options.pluginsDir, id) : null;
      const installed = id ? this.options.records.get(id)?.installedAt : null;
      if (target && installed && !(await isDirectory(target))) {
        await rename(path, target).catch((error: unknown) => {
          this.log(`plugins: could not put ${name} back: ${errorText(error)}`);
        });
        continue;
      }
      await rm(path, { recursive: true, force: true });
    }
  }

  /** Settles once every install, add, turn-down and removal asked for so far has. */
  whenIdle(): Promise<void> {
    return this.chain.then(() => undefined);
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => {});
    return next;
  }

  private async runInstall(request: PluginInstallRequest): Promise<string> {
    if (request.action === "remove") {
      const record = this.options.records.get(request.spec);
      if (record?.kind !== "runbook") return "That added runbook is not available.";
      const restores = this.blockedReplacement(record.id);
      const result = await this.runUninstall(record.id);
      if (result.removed && restores) this.restoreBuiltin(restores);
      if (result.removed)
        this.options.broadcast({
          type: "personalized",
          text: runbookRemovedLine(result.title ?? record.id, record.name ?? "its author"),
        });
      return result.removed
        ? "The runbook was removed; the feed line is the answer."
        : "That runbook is not added.";
    }
    const { source, spec } = request;
    if (source !== "listed") return this.runPlaced({ source, spec });
    const listings = this.options.listings;
    // i18n-exempt: a tool answer the first mate words for the person.
    if (!listings) return "Not added: this app cannot add a listed panel or runbook.";
    const listed = await listings.newest(spec.trim());
    // i18n-exempt: a tool answer the first mate words for the person.
    if ("why" in listed) return `Not added: ${notListedWords(listed.why, spec.trim())}`;
    return this.runPlaced(listedAdd(listed));
  }

  private async runPlaced(request: PlacedRequest): Promise<string> {
    const { listed } = request;
    // Before anything is fetched: a place the policy does not allow is never reached.
    const judged = await this.judge(request.source, request.spec);
    // i18n-exempt: a tool answer the first mate words for the person.
    if (!judged.allowed) return `Not added: ${judged.refusal}`;
    const registry = judged.registry;
    const workDir = join(this.options.stagingDir, `.fetch-${randomUUID()}`);
    try {
      let fetched: Awaited<ReturnType<PluginFetcher>>;
      try {
        fetched = await this.fetch({
          source: request.source,
          spec: request.spec,
          workDir,
          ...(listed ? { asCommitted: true } : {}),
          ...(listed?.added.folder === undefined ? {} : { folder: listed.added.folder }),
          ...(registry ? { registry } : {}),
        });
      } catch (error) {
        if (error instanceof PluginSourceError) return `Not added: ${error.message}`;
        return `Not added: could not fetch it (${errorText(error)}).`;
      }
      if (listed && fetched.pinned !== listed.commit)
        // i18n-exempt: a tool answer the first mate words for the person.
        return `Not added: its repository answered with other files than "${listed.added.id}" lists.`;
      const verdict = await checkInstallTree(fetched.dir, fetched.suggestedId, {
        cacheRoot: this.options.checkCacheDir,
        reservedIds: this.options.reservedIds,
        builtins: () => this.options.runbooks?.builtins() ?? [],
        settled: (item) => this.settledByRecord(item, request, fetched, registry),
      });
      if ("answer" in verdict) return verdict.answer;
      if ("refusal" in verdict) return `Not added: ${verdict.refusal}`;
      const { version } = verdict.kind === "panel" ? verdict.checked.manifest : verdict.manifest;
      const other = listed && notAsListed(listed, { id: verdict.id, kind: verdict.kind, version });
      // i18n-exempt: a tool answer the first mate words for the person.
      if (other) return `Not added: ${other}`;
      if (verdict.kind === "runbook")
        return await this.stageRunbook(request, fetched, verdict, registry);
      const { id, checked } = verdict;
      const existing = this.options.records.get(id);
      const staged: StagedPlugin = {
        source: request.source,
        spec: request.spec.trim(),
        pinned: fetched.pinned,
        name: listed?.added.author ?? checked.manifest.name,
        version: checked.manifest.version,
        title: checked.manifest.title ?? id,
        capabilities: checked.capabilities,
        ...(registry ? { registry } : {}),
        ...(listed ? { listing: listed.added } : {}),
        stagedAt: Date.now(),
      };
      const stagedDir = join(this.options.stagingDir, id);
      await rm(stagedDir, { recursive: true, force: true });
      await rename(fetched.dir, stagedDir);
      const agreed = existing?.installedAt ? existing.capabilities : null;
      if (agreed && canonicalCapabilities(agreed) === canonicalCapabilities(staged.capabilities)) {
        // An update asking for nothing he did not already agree to (A2a).
        await this.commit(id, staged, existing);
        return `Updated "${staged.title}" by ${staged.name} to ${staged.version}. It asks for nothing new, so it went in without asking the captain again.`;
      }
      this.options.records.stage(id, staged);
      this.options.cards.raise(consentCard(id, staged, agreed));
      return `"${staged.title}" by ${staged.name} ${staged.version} is fetched and checked. The captain is asked on a card what it can read; it goes in only if they say yes there. Say nothing more about it.`;
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  /**
   * What the home's policy says about an add from `spec`: the place it
   * names, and for git also where the person's git settings send it, must
   * each be allowed. `registry` is an npm item's, once packed: null when
   * npm's own settings chose it.
   */
  private async judge(
    source: PluginInstallSource,
    spec: string,
    registry?: string | null,
  ): Promise<SourceVerdict> {
    const policy = this.options.policy?.();
    if (!policy || !limitsSources(policy)) return { allowed: true };
    const places: SourcePlace[] = [sourcePlaceOf(source, spec)];
    if (source === "git" && places[0]?.kind !== "none") {
      const hash = spec.lastIndexOf("#");
      const address = (hash > 0 ? spec.slice(0, hash) : spec).trim();
      await mkdir(this.options.stagingDir, { recursive: true });
      places.push(
        await this.gitAddress(address, this.options.stagingDir).then(
          (rewritten) => gitSourceOf(rewritten),
          (): SourcePlace => ({ kind: "none" }),
        ),
      );
    }
    return judgeSource(policy, places, source === "npm" ? registry : undefined);
  }

  /**
   * What the record already settles about an item before its files are judged
   * further: a name another source or kind holds, or the version already added.
   */
  private settledByRecord(
    { kind, id }: InstallItem,
    request: PlacedRequest,
    fetched: FetchedPlugin,
    registry?: string,
  ): string | undefined {
    const existing = this.options.records.get(id);
    const { listed } = request;
    // i18n-exempt: a tool answer the first mate words for the person.
    if (listed && listedElsewhere(existing, listed))
      return `Not added: ${notListedWords("moved", id)}`;
    const identity = `${request.source}:${fetched.identity}`;
    // Two listings are told apart by their repository's number alone: an address can change hands.
    const sameSource = (record: PluginRecord) =>
      listed && record.listing
        ? isOfListing(record.listing, listed)
        : identityOf(record) === identity;
    if (kind === "runbook") {
      return (existing?.installedAt && (existing.kind !== "runbook" || !sameSource(existing))) ||
        (existing?.pending && existing.pending.kind !== "runbook")
        ? "Not added: that name was already added from somewhere else; remove it first."
        : undefined;
    }
    if (existing?.kind === "runbook" || existing?.pending?.kind === "runbook")
      return "Not added: that name belongs to a runbook.";
    if (existing?.installedAt && identityOf(existing) && !sameSource(existing)) {
      return `Not added: a panel called "${id}" was already added from ${existing.spec}; remove it first.`;
    }
    // The same version packed from another registry goes on, so the registry
    // the policy names is saved and a panel added before it serves again. So
    // does one added by its address and now by its listing, which is saved.
    if (
      existing?.installedAt &&
      existing.pinned === fetched.pinned &&
      existing.registry === (registry ?? null) &&
      (!listed || existing.listing)
    ) {
      return `"${id}" is already added at that version (${existing.version}); nothing changed.`;
    }
    return undefined;
  }

  private async stageRunbook(
    request: PlacedRequest,
    fetched: FetchedPlugin,
    { id, manifest, panels: panelGrants }: InstallableRunbook,
    registry?: string,
  ): Promise<string> {
    const { listed } = request;
    const books = this.options.runbooks;
    if (!books) return "Not added: this app cannot add runbooks.";
    try {
      const panels = Object.fromEntries(
        panelGrants.map(({ folder, capabilities }) => [folder, capabilities]),
      );
      const staged: StagedPlugin = {
        kind: "runbook",
        source: request.source,
        spec: request.spec.trim(),
        pinned: fetched.pinned,
        name: listed?.added.author ?? manifest.author,
        version: manifest.version,
        title: manifest.name,
        capabilities: {},
        ...(panelGrants.length ? { panels } : {}),
        ...(registry ? { registry } : {}),
        ...(listed ? { listing: listed.added } : {}),
        stagedAt: Date.now(),
      };
      const dir = join(this.options.stagingDir, id);
      await rm(dir, { recursive: true, force: true });
      await rename(fetched.dir, dir);
      this.options.records.stage(id, staged);
      const replacement = books.addingTurnsOff(id, manifest.replaces)
        ? books.builtins().find((book) => book.id === manifest.replaces)?.name
        : undefined;
      this.options.cards.raise({
        id: consentCardId(id),
        title: runbookConsentTitle(manifest.name),
        meta: `${staged.name} ${manifest.version}`,
        body: runbookConsentBody({
          description: manifest.description,
          source: consentSource(staged),
          projects: Boolean(manifest.projects),
          ...(replacement ? { replacement } : {}),
          panels: panelGrants,
        }),
        actions: [
          {
            id: "add",
            label: "Add it",
            variant: "primary",
            default: true,
            effect: { kind: "host", op: "add-plugin", arg: id },
          },
          {
            id: "decline",
            label: "Don't add",
            variant: "secondary",
            effect: { kind: "host", op: "decline-plugin", arg: id },
          },
        ],
      });
      return "The runbook is fetched and pinned. Only the captain's consent card adds it, with the panels it names. Say nothing more about it.";
    } catch (error) {
      return `Not added: ${errorText(error)}`;
    }
  }

  private async runAdd(id: string): Promise<void> {
    const record = this.options.records.get(id);
    const staged = record?.pending;
    if (!record || !staged) return;
    const stagedDir = join(this.options.stagingDir, id);
    if (!(await isDirectory(stagedDir))) {
      this.options.records.dropPending(id);
      this.options.broadcast({
        type: "firstmate_note",
        text: `Could not add "${staged.title}": its files are gone - ask again to add it`,
      });
      return;
    }
    // The policy may have changed since it was fetched: the click is judged again.
    const judged = await this.judge(staged.source, staged.spec, staged.registry ?? null);
    if (!judged.allowed) {
      await this.runDecline(id);
      this.options.broadcast({
        type: "firstmate_note",
        ...saidLine(refusedAtClick(staged.title, judged)),
      });
      return;
    }
    const { listing } = staged;
    if (listing) {
      // So may the index: what the card showed goes in only while it is still what is listed.
      const now = await this.options.listings?.still(listing.id, listing.version, staged.pinned);
      if (!now || "why" in now) {
        await this.runDecline(id);
        this.options.broadcast({
          type: "firstmate_note",
          ...saidLine(goneAtClick(staged.title, now?.why ?? "unlisted")),
        });
        return;
      }
    }
    if (staged.kind === "runbook") {
      try {
        checkRunbookFiles(stagedDir);
      } catch (error) {
        await this.runDecline(id);
        this.options.broadcast({
          type: "firstmate_note",
          text: `Could not add the runbook: ${errorText(error)}`,
        });
        return;
      }
    }
    await this.commit(id, staged, record);
  }

  private async commit(id: string, staged: StagedPlugin, previous?: PluginRecord): Promise<void> {
    const target = join(this.options.pluginsDir, id);
    const old = join(this.options.stagingDir, `.old-${id}-${randomUUID()}`);
    await mkdir(this.options.pluginsDir, { recursive: true });
    if (await isDirectory(target)) await rename(target, old);
    await rename(join(this.options.stagingDir, id), target).catch(async (error) => {
      if (await isDirectory(old)) await rename(old, target);
      throw error;
    });
    await rm(old, { recursive: true, force: true });
    this.options.records.commit(id, staged);
    this.options.cards.withdraw(consentCardId(id), "superseded");
    if (staged.kind === "runbook") {
      // An update keeps the same folder, so the kept scan would serve the replaced files.
      this.options.runbooks?.reread();
      // A runbook the policy locks serves as locked, so its switch is left alone.
      if (!this.options.runbooks?.locked(id)) this.options.runbooks?.set(id, true);
      const manifest = checkRunbookFiles(target);
      const replacement = this.options.runbooks?.addingTurnsOff(id, manifest.replaces)
        ? this.options.runbooks.builtins().find((book) => book.id === manifest.replaces)?.name
        : undefined;
      this.options.broadcast({
        type: "personalized",
        text: runbookAddedLine(staged.title, staged.name, replacement),
      });
      // Its panels show once the click is through, the agreement recorded.
      await this.options.refresh();
      return;
    }
    const panelsOn = this.options.panelsOn();
    this.options.broadcast({
      type: "personalized",
      text: previous?.installedAt
        ? panelUpdatedLine(staged.title, staged.name, staged.version, panelsOn)
        : panelAddedLine(staged.title, staged.name, panelsOn),
    });
    await this.options.refresh();
  }

  private async runDecline(id: string): Promise<void> {
    const record = this.options.records.get(id);
    if (!record?.pending) return;
    this.options.records.dropPending(id);
    await rm(join(this.options.stagingDir, id), { recursive: true, force: true });
    this.log(`plugins: the captain did not add ${id}`);
  }

  /**
   * The built-in a blocked runbook replaced, when it serves in that runbook's
   * place now (docs/runbooks.md, "Adding and removing"): its own switch is
   * still the off one adding the runbook left. One the person switched the
   * runbook off over, or one the policy locks or keeps off, is not serving.
   */
  private blockedReplacement(id: string): string | undefined {
    const books = this.options.runbooks;
    if (!books || !this.options.records.blocked().has(id)) return undefined;
    let replaces: string | undefined;
    try {
      replaces = checkRunbookFiles(join(this.options.pluginsDir, id)).replaces;
    } catch {
      // Unreadable files served nothing, so no built-in stood in for them.
      return undefined;
    }
    // A locked built-in serves as the policy sets it, and its switch refuses a change.
    if (!replaces || books.locked(replaces) || !books.isOn(replaces)) return undefined;
    return replaces;
  }

  /** Removing a blocked runbook leaves the crew served what it was served while blocked. */
  private restoreBuiltin(id: string): void {
    this.options.runbooks?.set(id, true);
  }

  private async runUninstall(
    id: string,
    kind?: "panel",
    confirmed?: OffPanel,
  ): Promise<{ removed: boolean; title?: string; keptSharedState?: boolean }> {
    const record = this.options.records.get(id);
    if (!record?.installedAt || (kind && record.kind !== kind)) return { removed: false };
    const title = await readTitle(join(this.options.pluginsDir, id), id, record.kind);
    // A runbook's panels keep their data under the runbook's own name; every
    // slice it owns goes with it, whatever its files list now.
    const owned = runbookPanelSlice(id, "");
    const slices =
      record.kind === "runbook"
        ? this.options.store.slices().filter((slice) => slice.startsWith(owned))
        : [];
    let keptSharedState: boolean | undefined;
    if (confirmed) {
      const current = await this.options.offPanel?.(id);
      if (!current || !sameOffPanel(current, confirmed)) return { removed: false };
      keptSharedState = current.sharedData === true;
    }
    await rm(join(this.options.pluginsDir, id), { recursive: true, force: true });
    await rm(join(this.options.stagingDir, id), { recursive: true, force: true });
    this.options.cards.withdraw(consentCardId(id), "removed");
    this.options.records.delete(id);
    keptSharedState ??= record.kind === "panel" && (await this.options.hasOwnPanel?.(id));
    if (!keptSharedState) this.options.store.clearExtension(id);
    for (const slice of slices) this.options.store.clearExtension(slice);
    // A press is kept whether or not the panel saved data, so it goes by the runbook's name.
    if (record.kind === "runbook") this.options.forgetPresses?.((slice) => slice.startsWith(owned));
    await this.options.refresh();
    return { removed: true, title, ...(keptSharedState ? { keptSharedState } : {}) };
  }
}

function identityOf(record: PluginRecord): string | null {
  if (!record.source || !record.spec || !record.pinned) return null;
  return `${record.source}:${sourceIdentity(record.source, record.spec, record.pinned)}`;
}

/**
 * Whether an item was added by this listing: the same id over the same
 * repository, by GitHub's number for it, since its address may change.
 */
function isOfListing(kept: AddedListing, { added }: ListedAdd): boolean {
  return kept.id === added.id && kept.repositoryId === added.repositoryId;
}

/**
 * Whether an item added by this listing holds other files under the version
 * the index lists now: a listed version never changes, so the index is wrong.
 */
function listedElsewhere(
  existing: PluginRecord | undefined,
  { added, commit }: ListedAdd,
): boolean {
  return (
    existing?.listing?.id === added.id &&
    existing.listing.version === added.version &&
    existing.pinned !== commit
  );
}

function consentSource(staged: StagedPlugin): ConsentSource {
  const { listing } = staged;
  if (!listing) return { author: staged.name, spec: staged.spec, folder: staged.source === "path" };
  const address = staged.spec.slice(0, staged.spec.lastIndexOf("#"));
  // Its author names the folder, so "%2e%2e" in one is a name, never a way to another page.
  const folder = listing.folder?.split("/") ?? [];
  return {
    author: staged.name,
    spec: listing.folder ? `${address}/${listing.folder}` : address,
    folder: false,
    page: [`${address}/tree/${staged.pinned}`, ...folder.map(encodeURIComponent)].join("/"),
    listing: { id: listing.id, version: listing.version },
  };
}

/** The consent card (A2a): what the panel can do, in the rows a runbook's card uses too. */
function consentCard(
  id: string,
  staged: StagedPlugin,
  agreed: PluginCapabilities | null,
): Omit<Card, "author" | "priority" | "status" | "createdAt"> {
  const update = agreed !== null;
  const body = panelConsentBody({
    source: consentSource(staged),
    capabilities: staged.capabilities,
    ...(update ? { update: { title: staged.title, version: staged.version } } : {}),
  });
  return {
    id: consentCardId(id),
    title: panelConsentTitle(staged.title, staged.name, update),
    meta: `${staged.name} ${staged.version}`,
    body,
    actions: [
      {
        id: "add",
        label: update ? "Update it" : "Add it",
        variant: "primary",
        default: true,
        effect: { kind: "host", op: "add-plugin", arg: id },
      },
      {
        id: "decline",
        label: update ? "Keep the old one" : "Don't add",
        variant: "secondary",
        effect: { kind: "host", op: "decline-plugin", arg: id },
      },
    ],
  };
}

async function readTitle(dir: string, id: string, kind = "panel"): Promise<string> {
  try {
    const raw = JSON.parse(
      await readFile(join(dir, kind === "runbook" ? "runbook.json" : "manifest.json"), "utf8"),
    ) as {
      name?: unknown;
      title?: unknown;
    };
    return kind === "runbook" && typeof raw.name === "string"
      ? raw.name
      : typeof raw.title === "string"
        ? raw.title
        : id;
  } catch {
    return id;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isDirectory() ?? false;
}
