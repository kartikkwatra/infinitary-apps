import {
  CARD_LINK_ALLOWANCE,
  CARD_LINK_FIRST_WEEK,
  type CardLinkAllowance,
  type CardLinkEndResult,
  type CardLinkRefusal,
  type CardLinkResult,
  type CardLinksView,
  type CardLinkView,
  type CardShareState,
  cardShareable,
  type ShareChoices,
  type ShareLook,
  type SharePreviewResult,
} from "@shared/cardLinks";
import type { Card } from "@shared/cards";
import { PrivateDetailFinder } from "@shared/privateDetails";
import {
  base64url,
  fromBase64url,
  newShareKey,
  seal,
  sealJson,
  shareKeys,
} from "@shared/share/sealing";
import { SHARED_CARD_MAX_BYTES, type SharedCard, sharedCardSchema } from "@shared/share/sharedCard";
import type { UpdateChannel } from "@shared/updateChannel";
import { type CardFileReader, cardCopy, cardDigest } from "./cardCopy";
import type { CardLinkRow, CardLinkStore } from "./cardLinkStore";
import { shareFingerprint } from "./fingerprint";
import { hideIn } from "./privateDetails";
import type { ShareServiceClient } from "./shareService";

/**
 * Cards shared as links (docs/card-links.md, "Sharing from the app"): the one place a card's copy is built, sealed
 * and sent, on the first mate's computer, whichever window asked. A copy leaves only on `create` and `update`, the
 * Share panel's Create link and Update link; every other door reads, ends a link or closes its voting, and sends no
 * part of a card.
 */

/** How long the service's answer to whether sharing is open holds before a card's menu asks again. */
const STATUS_HOLDS_MS = 10 * 60_000;

export type CardLinksDeps = {
  store: CardLinkStore;
  client: ShareServiceClient;
  /** The running build's channel: an alpha build shows Share once the service opens; a stable build waits for its own open. */
  channel: UpdateChannel;
  /** A card, open or answered, by its id. */
  card: (cardId: string) => Card | undefined;
  /** How an answered card was answered: the chosen label when the answer was one; undefined while it is open. */
  answeredWith: (cardId: string) => { said?: string } | undefined;
  /** Whether the card's task keeps a consent on it outside its buttons (`cardConsents`). */
  consentOn: (card: Card) => boolean;
  /** The administrator turned card sharing off (`disableCardSharing`). */
  disabled: () => boolean;
  /** The home's identity key, PKCS#8 PEM, made when there is none (`loadOrCreateHomeIdentity`). */
  homeKey: () => string;
  /** The names of the first mate's computers, which the panel finds as private details. */
  computerNames: () => string[];
  readFile: CardFileReader;
  now: () => number;
  emit: (view: CardLinksView) => void;
  /**
   * A copy left, by Create link or Update link: what it offers votes on, so votes and notes that come in can be read
   * against it (`CardLinkInput.shared`).
   */
  shared?: (row: CardLinkRow, copy: Pick<SharedCard, "html" | "buttons">) => Promise<void>;
  /**
   * Create link made a new link, whichever window or phone pressed it: Diagnostics' `card_link_created`, which carries
   * nothing of the card or the link (docs/card-links.md, "What is counted").
   */
  created?: () => void;
  /** Purge task data removed cards: what came in for them goes too (`CardLinkInput.forgetGoneCards`). */
  cardsGone?: () => void;
};

export class CardLinks {
  private status: { open: boolean; at: number } | undefined;
  /** One send at a time, so two windows pressing at once never make two links or race an update. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: CardLinksDeps) {}

  /**
   * Each press runs after the one before. A decision the service has not heard yet (`decidePending`) is told first, so
   * a page whose voting should have closed hears it on the next call that reaches the service.
   */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = async () => {
      await this.tellDecisions();
      return work();
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private allowance(): CardLinkAllowance {
    const now = this.deps.now();
    const inUse = this.deps.store.open(now).length;
    const saved = this.deps.store.fingerprint();
    const first = saved?.firstLinkAt ?? null;
    const grows = first === null ? undefined : first + CARD_LINK_FIRST_WEEK.lengthMs;
    if (saved?.unlimited) return { inUse, ...CARD_LINK_ALLOWANCE, unlimited: true };
    if (grows !== undefined && now >= grows) return { inUse, ...CARD_LINK_ALLOWANCE };
    return {
      inUse,
      links: CARD_LINK_FIRST_WEEK.links,
      days: CARD_LINK_FIRST_WEEK.days,
      ...(grows === undefined ? {} : { grows }),
    };
  }

  private viewOf(row: CardLinkRow): CardLinkView {
    const card = this.deps.card(row.cardId);
    return {
      id: row.id,
      cardId: row.cardId,
      title: row.title,
      url: this.deps.client.linkUrl(row.id, row.linkKey),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      expiresAt: row.expiresAt,
      version: row.version,
      changed: card ? cardDigest(card) !== row.sharedDigest : false,
      decided: row.decided !== null,
      showDecision: row.showDecision,
    };
  }

  view(): CardLinksView {
    return {
      disabled: this.deps.disabled(),
      links: this.deps.store.open(this.deps.now()).map((row) => this.viewOf(row)),
      allowance: this.allowance(),
    };
  }

  private changed(): void {
    this.deps.emit(this.view());
  }

  /** Whether the share service takes links, asked at most once in `STATUS_HOLDS_MS`; false while it cannot be reached. */
  private async open(): Promise<boolean> {
    const now = this.deps.now();
    if (this.status && now - this.status.at < STATUS_HOLDS_MS) return this.status.open;
    const answer = await this.deps.client.open(this.deps.channel);
    if (!answer.ok) return this.status?.open ?? false;
    this.status = { open: answer.value, at: now };
    return answer.value;
  }

  private shareable(card: Card | undefined): card is Card {
    return Boolean(card && cardShareable(card, this.deps.consentOn(card)));
  }

  /** What a card's menu reads as it opens: whether Share shows, and the card's open link. */
  async cardState(cardId: string): Promise<CardShareState> {
    const row = this.deps.store.forCard(cardId, this.deps.now());
    const link = row ? this.viewOf(row) : undefined;
    const card = this.deps.card(cardId);
    const allowed = !this.deps.disabled() && this.shareable(card);
    const open = allowed && (await this.open());
    return { shareable: open, closed: allowed && !open, ...(link ? { link } : {}) };
  }

  private refusalBefore(card: Card | undefined): CardLinkRefusal | undefined {
    if (this.deps.disabled()) return "disabled";
    if (!this.shareable(card)) return "not-shareable";
    return undefined;
  }

  private copyOf(card: Card, choices: ShareChoices, look: ShareLook) {
    return cardCopy({
      card,
      look,
      choices,
      finder: new PrivateDetailFinder(this.deps.computerNames()),
      readFile: this.deps.readFile,
    });
  }

  /** The finished page and what the panel decides from; builds the copy and sends nothing. */
  preview(cardId: string, choices: ShareChoices | null, look: ShareLook): SharePreviewResult {
    const card = this.deps.card(cardId);
    const refusal = this.refusalBefore(card);
    if (refusal || !card) return { ok: false, refusal: refusal ?? "not-shareable" };
    const row = this.deps.store.forCard(cardId, this.deps.now());
    const start = choices ??
      row?.choices ?? { show: [], hide: [], leaveOut: [], days: this.allowance().days };
    const copy = this.copyOf(card, start, look);
    return {
      ok: true,
      preview: {
        cardId,
        digest: cardDigest(card),
        title: copy.shared.title,
        html: copy.previewHtml,
        scripts: copy.scripts,
        details: copy.details,
        pictures: copy.pictures,
        files: copy.files,
        recordings: copy.recordings,
        choices: copy.choices,
        allowance: this.allowance(),
        ...(row ? { link: this.viewOf(row) } : {}),
      },
    };
  }

  /** The copy sealed under a link's key, or why it cannot leave. */
  private async sealed(
    card: Card,
    choices: ShareChoices,
    look: ShareLook,
    linkKey: Uint8Array,
  ): Promise<
    | {
        ok: true;
        bytes: Uint8Array<ArrayBuffer>;
        title: string;
        choices: ShareChoices;
        shared: SharedCard;
      }
    | { ok: false; refusal: CardLinkRefusal }
  > {
    const copy = this.copyOf(card, choices, look);
    const shared = sharedCardSchema.safeParse(copy.shared);
    if (!shared.success) return { ok: false, refusal: "too-big" };
    const keys = await shareKeys(linkKey);
    const bytes = await seal(keys.card, new TextEncoder().encode(JSON.stringify(shared.data)));
    if (bytes.length > SHARED_CARD_MAX_BYTES) return { ok: false, refusal: "too-big" };
    return {
      ok: true,
      bytes,
      title: shared.data.title,
      choices: copy.choices,
      shared: shared.data,
    };
  }

  /** Create link: the one press, beside Update link, that sends a card. */
  create(cardId: string, choices: ShareChoices, look: ShareLook): Promise<CardLinkResult> {
    return this.serial(async () => {
      const card = this.deps.card(cardId);
      const refusal = this.refusalBefore(card);
      if (refusal || !card) return { ok: false, refusal: refusal ?? "not-shareable" };
      const now = this.deps.now();
      const existing = this.deps.store.forCard(cardId, now);
      if (existing) return { ok: true, link: this.viewOf(existing) };
      if (look.seen !== cardDigest(card)) return { ok: false, refusal: "changed" };
      if (!(await this.open())) return { ok: false, refusal: "closed" };
      const allowance = this.allowance();
      // The first week's smaller number is the service's to refuse: a first mate it holds to no first week learns so only
      // from its answer to a new link, and would otherwise be stopped here before it could.
      if (!allowance.unlimited && allowance.inUse >= CARD_LINK_ALLOWANCE.links)
        return { ok: false, refusal: "open-links" };
      const linkKey = newShareKey();
      const sealed = await this.sealed(card, choices, look, linkKey);
      if (!sealed.ok) return sealed;
      const fingerprint = shareFingerprint(this.deps.store, this.deps.homeKey);
      const days = Math.min(choices.days, allowance.days);
      const made = await this.deps.client.create(sealed.bytes, fingerprint, days);
      if (!made.ok) {
        if (made.refusal === "closed") this.status = { open: false, at: now };
        if (made.refusal === "open-links") {
          // The service counts again, so the app's own count comes back with it.
          this.deps.store.countLifted(false);
          this.changed();
        }
        return made;
      }
      this.deps.store.countLifted(made.value.unlimited);
      const at = this.deps.now();
      const row: CardLinkRow = {
        id: made.value.id,
        cardId,
        owner: made.value.owner,
        linkKey: base64url(linkKey),
        title: sealed.title,
        choices: { ...sealed.choices, days },
        sharedDigest: cardDigest(card),
        createdAt: at,
        updatedAt: at,
        expiresAt: made.value.expires,
        version: 1,
        showDecision: false,
        decided: null,
        decidePending: false,
      };
      this.deps.store.add(row);
      this.deps.store.firstLinkMade(at);
      this.deps.created?.();
      await this.deps.shared?.(row, sealed.shared);
      // A past card shared after it was answered: its page closes voting from the start.
      const answered = this.deps.answeredWith(cardId);
      if (answered) {
        this.deps.store.decided(row.id, answered.said?.trim() ?? "");
        await this.tellDecisions();
      }
      this.changed();
      const kept = this.deps.store.get(row.id);
      return { ok: true, link: this.viewOf(kept ?? row) };
    });
  }

  /** Update link: the card's present version, with the author's choices, replaces the copy on the link. */
  update(linkId: string, choices: ShareChoices, look: ShareLook): Promise<CardLinkResult> {
    return this.serial(async () => {
      const row = this.deps.store.get(linkId);
      if (!row || row.expiresAt <= this.deps.now()) return { ok: false, refusal: "gone" };
      const card = this.deps.card(row.cardId);
      const refusal = this.refusalBefore(card);
      if (refusal || !card) return { ok: false, refusal: refusal ?? "not-shareable" };
      if (look.seen !== cardDigest(card)) return { ok: false, refusal: "changed" };
      const linkKey = fromBase64url(row.linkKey);
      if (!linkKey) return { ok: false, refusal: "gone" };
      const keptDays = { ...choices, days: row.choices.days };
      const sealed = await this.sealed(card, keptDays, look, linkKey);
      if (!sealed.ok) return sealed;
      const replaced = await this.deps.client.replace(row.id, row.owner, sealed.bytes);
      if (!replaced.ok) {
        if (replaced.refusal === "gone") this.forget(row.id);
        return replaced;
      }
      this.deps.store.updated(row.id, {
        title: sealed.title,
        choices: sealed.choices,
        sharedDigest: cardDigest(card),
        version: replaced.value.version,
        at: this.deps.now(),
      });
      const updated = this.deps.store.get(row.id);
      if (updated) await this.deps.shared?.(updated, sealed.shared);
      this.changed();
      const now = this.deps.store.get(row.id);
      return now ? { ok: true, link: this.viewOf(now) } : { ok: false, refusal: "gone" };
    });
  }

  private forget(linkId: string): void {
    this.deps.store.remove(linkId);
    this.changed();
  }

  /** End link: the service deletes the card, its votes and notes; the row goes once it has. */
  end(linkId: string): Promise<CardLinkEndResult> {
    return this.serial(async () => {
      const row = this.deps.store.get(linkId);
      if (!row) return { ok: true };
      const ended = await this.deps.client.end(row.id, row.owner);
      if (!ended.ok) return ended;
      this.forget(row.id);
      return { ok: true };
    });
  }

  /**
   * The decision a link's page shows when the author chose to show it: the chosen label with the link's hidden words
   * and private details hidden as in its copy, sealed under the link's decision key.
   */
  private async decisionFor(row: CardLinkRow): Promise<string | undefined> {
    if (!row.showDecision || !row.decided) return undefined;
    const linkKey = fromBase64url(row.linkKey);
    if (!linkKey) return undefined;
    const finder = new PrivateDetailFinder(this.deps.computerNames());
    const said = hideIn(finder, row.decided, new Set(row.choices.show), row.choices.hide);
    return sealJson((await shareKeys(linkKey)).decision, { said: said.slice(0, 500) });
  }

  /** Tells the service each decision it has not heard; one it refuses or cannot take stays owed for the next call. */
  private async tellDecisions(): Promise<void> {
    for (const row of this.deps.store.open(this.deps.now())) {
      if (!row.decidePending) continue;
      const decision = row.decided ? await this.decisionFor(row) : undefined;
      const told = await this.deps.client.decide(row.id, row.owner, decision);
      if (told.ok) this.deps.store.decisionTold(row.id);
      else if (told.refusal === "gone") this.deps.store.remove(row.id);
    }
  }

  /**
   * The switch that shows what the author decided, not only that they did. Turned on after the card was answered, it
   * tells the page at once; the service keeps a shown decision, so it cannot be taken back from the page after that.
   */
  showDecision(linkId: string, on: boolean): Promise<CardLinkResult> {
    return this.serial(async () => {
      const row = this.deps.store.get(linkId);
      if (!row) return { ok: false, refusal: "gone" };
      this.deps.store.showDecision(row.id, on);
      const shown = { ...row, showDecision: on };
      if (on && shown.decided) {
        const decision = await this.decisionFor(shown);
        const told = await this.deps.client.decide(row.id, row.owner, decision);
        if (!told.ok) {
          this.deps.store.showDecision(row.id, row.showDecision);
          return told;
        }
      }
      this.changed();
      return { ok: true, link: this.viewOf(shown) };
    });
  }

  /**
   * The author answered the card: voting closes on each of its links, and the page hears only that they decided, or
   * what they chose when the switch is on. `said` is the label of the choice, when the answer was one.
   */
  answered(cardId: string, said: string | undefined): Promise<void> {
    if (!this.deps.store.forCard(cardId, this.deps.now())) return Promise.resolve();
    return this.serial(async () => {
      for (const row of this.deps.store.open(this.deps.now()))
        if (row.cardId === cardId) this.deps.store.decided(row.id, said?.trim() ?? "");
      await this.tellDecisions();
      this.changed();
    });
  }

  /** Ends every open link, as Reset Infinitary does first; returns how many the service could not end. */
  endAll(): Promise<{ ended: number; failed: number }> {
    return this.serial(async () => {
      let ended = 0;
      let failed = 0;
      for (const row of this.deps.store.open(this.deps.now())) {
        const answer = await this.deps.client.end(row.id, row.owner);
        if (answer.ok) {
          this.deps.store.remove(row.id);
          ended += 1;
        } else failed += 1;
      }
      this.changed();
      return { ended, failed };
    });
  }

  /** Ends the links of cards no longer kept, as Purge task data does for the cards it removed. */
  endWhereCardGone(): Promise<void> {
    return this.serial(async () => {
      for (const row of this.deps.store.open(this.deps.now())) {
        if (this.deps.card(row.cardId)) continue;
        const answer = await this.deps.client.end(row.id, row.owner);
        if (answer.ok) this.deps.store.remove(row.id);
      }
      this.deps.cardsGone?.();
      this.changed();
    });
  }

  /** How many links are open, for Reset Infinitary's question. */
  openCount(): number {
    return this.deps.store.open(this.deps.now()).length;
  }
}
