import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { moveDecision } from "@core/secrets/moveApproval";
import { type AllowYes, allowYesSchema } from "@shared/allowMenu";
import type { MoveChallenge } from "@shared/homeMove";
import * as m from "@shared/i18n/messages.generated";
import { said } from "@shared/i18n/said";
import type { CoreInvokeChannel } from "@shared/ipc";
import { ReadDrain } from "@shared/readOrder";
import type { SecretBringAnswer, SecretBringInput } from "@shared/secretBring";
import { SECRET_GIVE_WORDS } from "@shared/secretGive";
import {
  pairedCopyAnswerSchema,
  SECRET_APPROVAL_CARD_WORDS,
  SECRET_COPY_WORDS,
  SECRET_DEVICE_WORDS,
  SECRET_MAC_WORDS,
  SECRET_PC_WORDS,
  SECRET_ROWS_WORDS,
  SECRET_USE_CARD,
  type SecretAction,
  type SecretApprovals,
  type SecretDecision,
  type SecretEnrollConfirm,
  type SecretsView,
  type SecretUseAnswer,
  secretRowReading,
  secretUseAnswerOf,
} from "@shared/secrets";
import { escapeCardText } from "../../core/orchestrator/cardText";
import { secretAllowLinesHidden } from "../../core/secrets/approvalCard";
import {
  approvalCode,
  type DecisionFields,
  decisionMessage,
  type FreshAuthentication,
  type RemoteDecision,
  ROWS_DECISION_ALWAYS,
  ROWS_DECISION_FORMAT,
  ROWS_DECISION_PROJECT,
  ROWS_DECISION_SHORT,
  ROWS_DECISION_TASK,
  type RowsDecisionKind,
  rowsDecisionMessage,
} from "../../core/secrets/approvals";
import {
  type ApproverKey,
  type ApproverSigner,
  type HeldApproverKey,
  type MacApproverHost,
  makeApproverKey,
  readApproverKey,
  replaceUnreadKey,
  type SealedApproverKey,
} from "../../core/secrets/approverKey";
import type { SecretCustody } from "../../core/secrets/custody";

/** The kind each longer yes is signed as, and the format its home lists to read it. */
const SIGNED_KINDS = {
  "allow-task": ["task", ROWS_DECISION_TASK],
  "allow-project": ["project", ROWS_DECISION_PROJECT],
  "allow-short": ["short", ROWS_DECISION_SHORT],
  "allow-always": ["always", ROWS_DECISION_ALWAYS],
} as const satisfies Partial<Record<SecretUseAnswer, readonly [RowsDecisionKind, string]>>;

/**
 * A Mac's signer: its P-256 key read once from its custody, made and kept
 * there when asked, and a signature only after `authentication` confirmed
 * the person for that one signature.
 */
export function softwareSigner(
  custody: SecretCustody,
  authentication: FreshAuthentication,
  unlock?: ApproverSigner["unlock"],
  sealing?: { key: SealedApproverKey; touchIdOnly: boolean },
): ApproverSigner {
  let held: ApproverKey | null | undefined;
  const seal = async (key: ApproverKey) => {
    const sealed = await sealing?.key.read();
    if (sealed?.device === key.device && sealed.publicKey === key.publicKey) return;
    await sealing?.key.keep(key).catch(() => undefined);
  };
  /** The key custody hands over, which a home move may have made anew, before the sealed copy of it. */
  const read = async (): Promise<ApproverKey | HeldApproverKey | null | undefined> => {
    if (held) return held;
    const kept = await readApproverKey(custody);
    if (kept) {
      held = kept;
      await seal(kept);
      return kept;
    }
    return (await sealing?.key.read()) ?? kept;
  };
  const shown = (key: HeldApproverKey | null | undefined) =>
    key ? { device: key.device, publicKey: key.publicKey } : key;
  return {
    kind: "mac",
    read: async () => shown(await read()),
    make: async () => {
      const made = await makeApproverKey(custody);
      if (made) {
        held = made;
        await seal(made);
      }
      return shown(made) ?? undefined;
    },
    ...(unlock ? { unlock } : {}),
    replace: async (device) => {
      const made = await replaceUnreadKey(custody, device);
      if (made) {
        held = made;
        await seal(made);
      }
      return shown(made) ?? undefined;
    },
    available: () => authentication.available(),
    sign: async (message, reason) => {
      const key = await read();
      if (!key) return undefined;
      if (!("privateKey" in key)) {
        const opened = await sealing?.key.open(reason, sealing.touchIdOnly);
        // Forgotten, so the window offers to unlock the Keychain's own copy again.
        if (opened === "unreadable") await sealing?.key.forget();
        return typeof opened === "object" ? signed(opened, message) : undefined;
      }
      let confirmed = false;
      try {
        confirmed = (await authentication.confirm(reason)) === true;
      } catch {
        // A failed or cancelled confirmation signs nothing.
      }
      if (!confirmed) return undefined;
      return signed(key, message);
    },
  };
}

function signed(key: ApproverKey, message: string): string {
  return sign("sha256", Buffer.from(message), {
    key: createPrivateKey({
      key: Buffer.from(key.privateKey, "base64"),
      format: "der",
      type: "pkcs8",
    }),
    dsaEncoding: "der",
  }).toString("base64");
}

export type MacApproverOptions = {
  /** Made on first use; undefined where this Mac cannot approve. */
  host: () => MacApproverHost | undefined;
  /** This Mac's own name, as it joined the home and as the home's enrollment card shows it. */
  label: () => string | Promise<string>;
  /** The other Mac's name, for the words this Mac says. */
  home: () => string;
  invoke: (channel: CoreInvokeChannel, args: unknown[]) => Promise<unknown>;
  /** Whether this Mac approves, or which waiting brings hand kept keys, changed, so the window's cards are shown again. */
  changed?: () => void;
  /** This window's paired device on the home, whose approval a new key takes over. */
  paired?: () => string;
  /** A controller can confirm setup before it holds a key. */
  authentication?: () => FreshAuthentication | undefined;
};

type ShownCard = { id?: unknown; body?: unknown; actions?: unknown };
type ShownAction = {
  id?: unknown;
  label?: unknown;
  default?: unknown;
  variant?: unknown;
  yes?: unknown;
};

const ENROLL_CARD = "card-secrets-enroll-";
/** The Confirm this window adds to a setup card the home hands to it; never an action of the home's own. */
const CONFIRM_HERE = "secret-enroll-confirm-here";
/** This window's own presses on a use card while macOS keeps its key from it; the home never hears them. */
const UNLOCK_HERE = "secret-key-unlock-here";
const REPLACE_HERE = "secret-key-replace-here";

/**
 * A Mac or Windows PC that approves Secrets uses for the first mate's
 * computer, as a phone does (docs/secrets.md, "Remote decisions"). A Mac's
 * P-256 key is made and kept here, in this Mac's own custody; a Windows PC's
 * RSA-2048 key is held by Windows Hello. The home learns only its public
 * half, once the captain compares the code on both screens and confirms it
 * on the home or in this window (`confirmSetUp`). Each Allow on a use
 * card in this window asks for this Mac's
 * Touch ID or password, or for Windows Hello on a PC, then signs that one
 * use's challenge. A Deny needs no key; a saved decision is the home's to make.
 */
export class MacApprover {
  private held: HeldApproverKey | null | undefined;
  private readonly reads = new ReadDrain();
  private native: MacApproverHost | null | undefined;
  private signing: ApproverSigner | undefined;
  private touchIdSigning: ApproverSigner | undefined;
  /**
   * This Mac keeps a key macOS will not hand over silently, as after a new
   * build is installed: `still` once the person's Unlock left it so, which is
   * when a new key is offered. Undefined while the key reads, or there is none.
   */
  private unread: "refused" | "still" | undefined;
  /** What this computer said it lacks before it can keep a key, as its last read found. */
  private lacks: "windows-hello" | undefined;
  /**
   * The person declined making a key, or it failed: no push asks again until
   * the home asks anew, or the window leaves the front (`left`) and comes back.
   * Windows Hello's own dialog takes the focus and gives it back on Cancel,
   * so a return to the front without a leave after the decline asks nothing.
   */
  private declined: false | "declined" | "left" = false;
  /** Whether the home holds this Mac's key now, as its last read answered. */
  private approves = false;
  /** Whether the home reads Allow for this task signed here (`ROWS_DECISION_TASK`), as its last read answered. */
  private signsTask = false;
  private signsSettings = false;
  /** Whether the home reads For this project signed here (`ROWS_DECISION_PROJECT`), as its last read answered. */
  private signsProject = false;
  /** The use cards this window last drew with Allow for this task, so a lasting press there names it as this window's other answer. */
  private taskCards = new Set<string>();
  /** The cards of the home's waiting brings that hand kept keys to their program, as its last read answered. */
  private keyCards = new Set<string>();
  /**
   * While the home cannot confirm the person, the phones, Macs and Windows PCs enrolled to
   * allow there, as its last read answered; undefined while it can.
   */
  private approvers: readonly string[] | undefined;
  /** The home's setup cards this computer confirms, with their passes, as its last read answered. */
  private confirmCards = new Map<
    string,
    NonNullable<SecretApprovals["confirmHere"]>[number] & { action: string }
  >();

  constructor(private readonly options: MacApproverOptions) {}

  private approver(): MacApproverHost | undefined {
    if (this.native === undefined) this.native = this.options.host() ?? null;
    return this.native ?? undefined;
  }

  private signer(): ApproverSigner | undefined {
    const host = this.approver();
    if (!host) return undefined;
    this.signing ??=
      "signer" in host
        ? host.signer
        : softwareSigner(
            host.custody,
            host.authentication,
            host.unlock,
            host.sealed && { key: host.sealed, touchIdOnly: false },
          );
    return this.signing;
  }

  /** Never fall back to a password for Copy value. */
  private copySigner(): ApproverSigner | undefined {
    const host = this.approver();
    if (!host) return undefined;
    if ("signer" in host) return host.signer.kind === "windows-hello" ? host.signer : undefined;
    if (!host.touchId) return undefined;
    this.touchIdSigning ??= softwareSigner(
      host.custody,
      host.touchId,
      undefined,
      host.sealed && { key: host.sealed, touchIdOnly: true },
    );
    return this.touchIdSigning;
  }

  /** This computer's own words: a Windows PC's name Windows Hello, a Mac's say this Mac. */
  private words(): typeof SECRET_MAC_WORDS {
    return this.signer()?.kind === "windows-hello" ? SECRET_PC_WORDS : SECRET_MAC_WORDS;
  }

  /**
   * Read this Mac's standing on the home and offer its key once the captain
   * asked for it, and read which waiting brings hand kept keys to their
   * program, in a window with no approver too. Settles once a read that
   * started after this call has ended.
   */
  refresh(): Promise<void> {
    return this.reads.run("approver", () => this.read());
  }

  /**
   * The window came to the front or left it: back after leaving since a
   * decline, a key is asked for again, and a PC that lacked Windows Hello
   * reads again whether it is set up now. A key macOS refused is read again
   * too, since a locked keychain may be open by now.
   */
  front(inFront: boolean): void {
    if (!inFront) {
      if (this.declined) this.declined = "left";
      return;
    }
    if (this.declined === "declined" || (!this.declined && !this.lacks && !this.unread)) return;
    this.declined = false;
    void this.refresh();
  }

  private async read(): Promise<void> {
    try {
      if (!this.approver()) {
        // No approver here, but a key bring's card still says where to approve it.
        this.bringing(
          (await this.options.invoke("inf:secrets:approvals", [
            { device: "unenrolled" },
          ])) as SecretApprovals,
        );
        return;
      }
      const existing = await this.key(false);
      const device = existing?.device ?? randomUUID();
      const approvals = (await this.options.invoke("inf:secrets:approvals", [
        { device },
      ])) as SecretApprovals;
      this.bringing(approvals);
      this.standing(
        !!existing && approvals.device?.key === existing.publicKey,
        approvals.formats?.includes(ROWS_DECISION_TASK) === true,
        approvals.formats?.includes(ROWS_DECISION_ALWAYS) === true &&
          approvals.formats.includes(ROWS_DECISION_SHORT),
        approvals.formats?.includes(ROWS_DECISION_PROJECT) === true,
      );
      const lacks = existing ? undefined : await this.signer()?.needs?.();
      if (lacks !== this.lacks) {
        this.lacks = lacks;
        this.options.changed?.();
      }
      if (!approvals.asked) this.declined = false;
      if (!approvals.asked || approvals.offered) return;
      if (approvals.device && approvals.device.key === existing?.publicKey) return;
      const label = (await this.options.label()).slice(0, 64);
      // A PC without Windows Hello keeps no key and never falls back to a password; its row says so.
      if (lacks) {
        await this.options.invoke("inf:secrets:enroll", [{ device, label, cannot: lacks }]);
        return;
      }
      if (this.declined) return;
      // The captain turned the switch on anew, so a key macOS keeps from this build gives way to a new one.
      const held = existing ?? (this.unread ? await this.replace() : await this.key(true));
      if (!held) {
        this.declined = this.held === null ? "declined" : false;
        return;
      }
      await this.options.invoke("inf:secrets:enroll", [
        { device: held.device, label, key: held.publicKey },
      ]);
    } catch {
      // Out of reach or no custody: the next push asks again.
    }
  }

  private bringing(approvals: SecretApprovals): void {
    this.confirming(approvals);
    const cards = new Set((approvals.brings ?? []).map((bring) => bring.card));
    const approvers = approvals.approvers;
    if (
      cards.size === this.keyCards.size &&
      [...cards].every((card) => this.keyCards.has(card)) &&
      approvers?.join("\n") === this.approvers?.join("\n")
    )
      return;
    this.keyCards = cards;
    this.approvers = approvers;
    this.options.changed?.();
  }

  private confirming(approvals: SecretApprovals): void {
    const next = new Map(
      (approvals.confirmHere ?? []).map((offer) => {
        // A replacement key can reuse the card id. A press on the old code
        // must not authorize its replacement or expose the pass to the page.
        const prior = this.confirmCards.get(offer.card);
        const action =
          prior?.pass === offer.pass ? prior.action : `${CONFIRM_HERE}:${randomUUID()}`;
        return [offer.card, { ...offer, action }] as const;
      }),
    );
    if (
      next.size === this.confirmCards.size &&
      [...next].every(([card, { pass }]) => this.confirmCards.get(card)?.pass === pass)
    )
      return;
    this.confirmCards = next;
    this.options.changed?.();
  }

  private standing(
    approves: boolean,
    signsTask: boolean,
    signsSettings: boolean,
    signsProject: boolean,
  ): void {
    if (
      approves === this.approves &&
      signsTask === this.signsTask &&
      signsSettings === this.signsSettings &&
      signsProject === this.signsProject
    )
      return;
    this.approves = approves;
    this.signsTask = signsTask;
    this.signsSettings = signsSettings;
    this.signsProject = signsProject;
    this.options.changed?.();
  }

  /**
   * The home's own cards as this Mac's window shows them, as a phone shows
   * them: a use card offers Only this time, Allow for this task and For
   * this project where the card and the home offer them, a give's one Allow, and Not now while this Mac approves, and
   * only Not now with where to set it up while it does not, or where to
   * answer where no approver can exist here. Only a home listing both lasting
   * formats can take a signed setting or short read. A bring that hands kept keys to its
   * program says, while this Mac does not approve, where to set it up or
   * where to answer. Its enrollment card for this Mac carries the code this
   * Mac computes from its own key.
   */
  shown(cards: unknown): unknown {
    if (!Array.isArray(cards)) return cards;
    const held = this.held;
    return cards.map((card: unknown) => {
      if (!card || typeof card !== "object") return card;
      const shown = card as ShownCard;
      if (typeof shown.id !== "string" || typeof shown.body !== "string") return card;
      if (shown.id.startsWith(ENROLL_CARD)) {
        const own = held && shown.id === `${ENROLL_CARD}${held.device}`;
        const confirm = Array.isArray(shown.actions) && this.confirmCards.get(shown.id);
        if (!own && !confirm) return card;
        return {
          ...shown,
          ...(own
            ? { body: `${shown.body}<p>${this.words().code(approvalCode(held.publicKey))}</p>` }
            : {}),
          ...(confirm
            ? {
                actions: [
                  {
                    id: confirm.action,
                    label: SECRET_DEVICE_WORDS.confirm,
                    default: true,
                    variant: "primary",
                  },
                  ...(shown.actions as ShownAction[]).map((action) => ({
                    ...action,
                    default: false,
                    variant: "ghost",
                  })),
                ],
              }
            : {}),
        };
      }
      // A key bring's Bring signs here as Only this time does, so while this Mac does not approve its card says where to.
      if (this.keyCards.has(shown.id))
        return this.approves
          ? card
          : {
              ...shown,
              body:
                this.noApprover() && !this.unread
                  ? shown.body
                  : `${shown.body}<p>${escapeCardText(this.notApproving(this.options.home(), false))}</p>`,
            };
      if (!shown.id.startsWith(SECRET_USE_CARD) || !Array.isArray(shown.actions)) return card;
      const offered = (shown.actions as ShownAction[]).filter((action) => {
        const answer = typeof action.id === "string" ? secretUseAnswerOf(action.id) : undefined;
        return (
          answer === "deny" ||
          ((answer === "allow-once" || answer === "allow-give") && this.approves) ||
          (answer === "allow-task" && this.approves && this.signsTask) ||
          (answer === "allow-project" && this.approves && this.signsProject) ||
          ((answer === "allow-short" || answer === "allow-always") &&
            this.approves &&
            this.signsSettings)
        );
      });
      const task = offered.some(
        (action) => typeof action.id === "string" && secretUseAnswerOf(action.id) === "allow-task",
      );
      if (task) this.taskCards.add(shown.id);
      else this.taskCards.delete(shown.id);
      const start = this.startOf(shown.actions as ShownAction[], offered);
      const unlocks = this.unlockActions();
      return {
        ...shown,
        body: `${shown.body}${this.noteUnderUse(task, start?.dim === true)}`,
        actions: [...unlocks, ...offered].map((action, i) =>
          i === 0
            ? {
                ...action,
                default: true,
                variant: "primary",
                ...(start ? { yes: start.yes } : {}),
              }
            : { ...action, default: false, variant: "ghost" },
        ),
      };
    });
  }

  /** What a use card offers first while macOS keeps this Mac's key from it. */
  private unlockActions(): ShownAction[] {
    if (!this.unread || !this.signer()?.unlock) return [];
    return [
      { id: UNLOCK_HERE, label: m.secretsMacKeyUnlock() },
      ...(this.unread === "still" ? [{ id: REPLACE_HERE, label: m.secretsMacKeyReplace() }] : []),
    ];
  }

  /**
   * The yes this window's Allow button starts on (docs/secrets.md, "The Allow
   * menu"): the card's own start where this computer can sign it, else the
   * narrowest it can. Each yes only the first mate's computer can give stays
   * in the menu, dim, naming that computer. Undefined for a card whose
   * actions carry no menu words.
   */
  private startOf(
    all: readonly ShownAction[],
    offered: readonly ShownAction[],
  ): { yes: AllowYes; dim: boolean } | undefined {
    const read = (action: ShownAction | undefined) => {
      const yes = allowYesSchema.safeParse(action?.yes);
      return yes.success ? yes.data : undefined;
    };
    const first = read(offered[0]);
    if (!first) return undefined;
    const held = all.flatMap((action) => (offered.includes(action) ? [] : (read(action) ?? [])));
    const why = said("allowOffElsewhere", { computer: this.options.home() });
    // Only the card's own start names its secrets and what a policy leaves out.
    const start = all.map(read).find((yes) => yes?.named ?? yes?.without);
    const without = [
      ...held.map(({ kind, row }) => ({ kind, row, why })),
      ...(start?.without ?? []),
    ];
    return {
      yes: {
        ...first,
        ...(start?.named ? { named: start.named } : {}),
        ...(without.length ? { without } : {}),
      },
      dim: held.length > 0,
    };
  }

  /**
   * What this window adds under a use card: the card's lines for allows it
   * does not offer are left out (`task`: it offers Allow for this task), and
   * one line in the card's own fine print says where the rest is answered -
   * Always allow and Allow for 10 minutes on an older home while this Mac
   * approves, and otherwise where to set it up or where to answer. A menu
   * whose dim rows say it (`dim`) needs no such line.
   */
  private noteUnderUse(task: boolean, dim: boolean): string {
    const home = this.options.home();
    if (this.approves && this.signsSettings) return "";
    const hidden = secretAllowLinesHidden(this.approves ? (task ? "task" : "once") : "none");
    const words = this.approves
      ? this.approvers || dim
        ? ""
        : task
          ? this.words().saveOnHomeTask(home)
          : this.words().saveOnHome(home)
      : this.noApprover() && !this.unread
        ? ""
        : this.notApproving(home);
    const note = words
      ? `<p class="inf-muted secret-request-window">${escapeCardText(words)}</p>`
      : "";
    return `<style>${hidden} .secret-request-window { max-width:44rem; }</style>${note}`;
  }

  /**
   * Why this window offers no Allow: where to set it up, or, with no approver
   * here at all, where to answer. An enrolled device may already be able
   * to sign this request when the first mate cannot confirm locally.
   */
  private notApproving(home: string, buttons = true): string {
    if (this.unread)
      return buttons && this.signer()?.unlock
        ? this.unreadWords()
        : m.secretsMacKeyRefusedSettings();
    if (this.approvers?.length) return SECRET_MAC_WORDS.homeCannotConfirm(home, this.approvers);
    if (!this.approver()) return SECRET_MAC_WORDS.cannotApprove(home);
    return this.lacks === "windows-hello"
      ? SECRET_PC_WORDS.noHello(home)
      : this.words().notSetUp(home);
  }

  /** Beside this window's Unlock approvals button. */
  private unreadWords(): string {
    return this.unread === "still" ? m.secretsMacKeyStillRefused() : m.secretsMacKeyRefused();
  }

  /**
   * What this Mac's own row in Settings -> Devices says and offers while macOS
   * keeps its key from it; undefined while the key reads, there is none, or
   * this window cannot ask for it.
   */
  async keyHere(paired: string): Promise<SecretsView["approverKeyHere"]> {
    if (!this.signer()?.unlock) return undefined;
    await this.key(false).catch(() => undefined);
    return this.unread
      ? { paired, line: this.unreadWords(), replace: this.unread === "still" }
      : undefined;
  }

  /**
   * Unlock approvals: macOS asks the person for the one item that keeps this
   * Mac's key. Its Always Allow lets this build read the key from then on, so
   * the same key signs again.
   */
  async unlockKey(): Promise<string> {
    const unlock = this.signer()?.unlock;
    if (!unlock) return this.notApproving(this.options.home(), false);
    // A card drawn before the key read again may still offer this press.
    await this.key(false).catch(() => undefined);
    const outcome = this.unread ? await unlock().catch(() => undefined) : "opened";
    await this.key(false).catch(() => undefined);
    if (this.unread || outcome === undefined) {
      if (this.unread) this.refused("still");
      return this.unreadWords();
    }
    await this.refresh();
    return this.approves ? m.secretsMacKeyRead() : this.notApproving(this.options.home());
  }

  /**
   * Make a new key, offered only once Unlock approvals left the key unread.
   * It keeps the id the home lists this Mac under, so the home's code card
   * replaces that approval instead of adding a second one. The home answers
   * before the old key goes, so an unreachable home changes nothing.
   */
  async replaceKey(): Promise<string> {
    const home = this.options.home();
    if (this.unread !== "still") return this.notApproving(home);
    try {
      const view = (await this.options.invoke("inf:secrets:view", [])) as SecretsView;
      const paired = this.options.paired?.();
      const listed = paired && view.devices.find((device) => device.paired === paired)?.device;
      const held = await this.replace(listed || undefined);
      if (!held) return this.unreadWords();
      const label = (await this.options.label()).slice(0, 64);
      await this.options.invoke("inf:secrets:enroll", [
        { device: held.device, label, key: held.publicKey },
      ]);
      const { offered } = (await this.options.invoke("inf:secrets:approvals", [
        { device: held.device },
      ])) as SecretApprovals;
      await this.refresh();
      // The old key read after all, so nothing was replaced.
      if (this.approves) return m.secretsMacKeyRead();
      return offered ? m.secretsMacKeyReplaced() : m.secretsMacKeyNotReplaced({ home });
    } catch {
      return m.secretsMacKeyNotReplaced({ home });
    }
  }

  private async replace(device?: string): Promise<HeldApproverKey | undefined> {
    const made = await this.signer()?.replace?.(device);
    if (!made) return undefined;
    this.held = made;
    this.touchIdSigning = undefined;
    this.refused(undefined);
    return made;
  }

  private refused(unread: "refused" | "still" | undefined): void {
    if (unread === this.unread) return;
    this.unread = unread;
    this.options.changed?.();
  }

  /**
   * The home cannot confirm the person and no device can allow there. A use
   * card says so itself and this window adds nothing; a key bring card does
   * not say so, and this window still adds nothing, while a Bring press is
   * refused with `notApproving`'s words.
   */
  private noApprover(): boolean {
    return this.approvers?.length === 0;
  }

  /**
   * A press on a use card's Allow, answered here with this Mac's signature;
   * undefined for every other press, which goes to the home as it is.
   */
  async act(
    card: string,
    action: string,
    value?: unknown,
  ): Promise<{ refusal?: string; reason?: "older" } | undefined> {
    if (action.startsWith(`${CONFIRM_HERE}:`)) return this.confirmSetUp(card, action);
    if (action === UNLOCK_HERE) return { refusal: await this.unlockKey() };
    if (action === REPLACE_HERE) return { refusal: await this.replaceKey() };
    if (!card.startsWith(SECRET_USE_CARD)) return undefined;
    const answer = secretUseAnswerOf(action);
    if (!answer || answer === "deny") return undefined;
    const home = this.options.home();
    const lasting =
      answer === "allow-short" || answer === "allow-always" || answer === "allow-project";
    if (lasting && !(answer === "allow-project" ? this.signsProject : this.signsSettings))
      return {
        reason: "older",
        refusal: this.taskCards.has(card)
          ? this.words().saveOnHomeTask(home)
          : this.words().saveOnHome(home),
      };
    if (!this.approver()) return { refusal: this.notApproving(home) };
    const held = await this.key(false).catch(() => undefined);
    if (!held) return { refusal: this.notApproving(home) };
    const approvals = (await this.options.invoke("inf:secrets:approvals", [
      { device: held.device },
    ])) as SecretApprovals;
    if (!approvals.device || approvals.device.key !== held.publicKey || !approvals.home)
      return { refusal: this.notApproving(home) };
    const answers = rowAnswers(value);
    const rows = approvals.waiting.filter((use) => use.card === card);
    // Allow for this task is signed here only for a home that reads it, over
    // every ticked row of the card, one or several (INF-10968's plan, part 3).
    if (lasting || answer === "allow-task") {
      const [kind, format] = SIGNED_KINDS[answer];
      if (!approvals.formats?.includes(format))
        return { reason: "older", refusal: this.words().saveOnHome(home) };
      return this.allowRows(
        held,
        { home: approvals.home, generation: approvals.device.generation },
        { card, pass: action },
        rows,
        answers,
        kind,
      );
    }
    // A home that checks one signature over several uses gets one for every
    // ticked row of a shared card (docs/secrets.md, "Uses that wait together").
    if (rows.length > 1 && approvals.formats?.includes(ROWS_DECISION_FORMAT))
      return this.allowRows(
        held,
        { home: approvals.home, generation: approvals.device.generation },
        { card, pass: action },
        rows,
        answers,
        "once",
      );
    // A card a later ask revised in place names that ask's use, never the card's
    // first. An older home's card listing several uses signs its oldest row
    // still ticked, one per press.
    const waiting =
      approvals.waiting.find(
        (use) =>
          use.card === card &&
          !["unticked", "unreadable"].includes(secretRowReading(answers, use.request)),
      ) ??
      approvals.waiting.find(
        (use) =>
          use.request === card.slice(SECRET_USE_CARD.length) &&
          secretRowReading(answers, use.request) !== "unticked",
      );
    if (!waiting?.nonce) return { refusal: SECRET_MAC_WORDS.gone };
    const request = waiting.request;
    const signature = await this.sign(
      held,
      {
        home: approvals.home,
        generation: approvals.device.generation,
        request,
        digest: waiting.digest,
        nonce: waiting.nonce,
        expires: waiting.expires,
      },
      // A give's one Allow is for good, so its confirmation says so.
      answer === "allow-give" ? SECRET_GIVE_WORDS.confirm : SECRET_MAC_WORDS.confirm(home),
    );
    if (!signature) return { refusal: this.words().notConfirmed };
    const decision = (await this.options.invoke("inf:secrets:decide", [
      {
        kind: "allow",
        request,
        device: held.device,
        generation: approvals.device.generation,
        nonce: waiting.nonce,
        signature,
      },
    ])) as SecretDecision;
    return decision.state === "waiting" || decision.state === "unavailable"
      ? { refusal: SECRET_MAC_WORDS.refused(home) }
      : {};
  }

  /**
   * One press on a shared card's Only this time: every row the press did not
   * read unticked, signed together under one confirmation here
   * (`infinitary-secrets-decision/2`), with the rows read unticked named
   * beside them so the home refuses those. The card's rows and tally, on
   * screen before the press, are what is signed; the confirmation names
   * the count. A box read as no answer it offers signs nothing. The pressed
   * pass goes with it, so a row that joined after the drawing pressed, which
   * no box of the press read, makes the home allow nothing. `task` signs it
   * as Allow for this task, which the home grants each row's task.
   */
  private async allowRows(
    held: HeldApproverKey,
    signed: { home: string; generation: number },
    { card, pass }: { card: string; pass: string },
    rows: SecretApprovals["waiting"],
    answers: ReturnType<typeof rowAnswers>,
    kind: RowsDecisionKind,
  ): Promise<{ refusal?: string }> {
    const home = this.options.home();
    const read = rows.map((use) => ({ use, reading: secretRowReading(answers, use.request) }));
    if (read.some(({ reading }) => reading === "unreadable"))
      return { refusal: SECRET_MAC_WORDS.gone };
    const ticked = read.filter(({ reading }) => reading !== "unticked").map(({ use }) => use);
    const refused = read
      .filter(({ reading }) => reading === "unticked")
      .map(({ use }) => use.request);
    if (ticked.length === 0)
      return { refusal: rows.length ? SECRET_ROWS_WORDS.noneTicked : SECRET_MAC_WORDS.gone };
    const uses: { request: string; digest: string; nonce: string; expires: number }[] = [];
    for (const use of ticked) {
      if (!use.nonce) return { refusal: SECRET_MAC_WORDS.gone };
      uses.push({
        request: use.request,
        digest: use.digest,
        nonce: use.nonce,
        expires: use.expires,
      });
    }
    const { generation } = signed;
    const signature = await this.signMessage(
      rowsDecisionMessage({
        home: signed.home,
        device: held.device,
        generation,
        uses,
        kind,
      }),
      kind === "always"
        ? SECRET_MAC_WORDS.confirmAlways(home, uses.length)
        : kind === "short"
          ? SECRET_MAC_WORDS.confirmShort(home)
          : kind === "task"
            ? SECRET_MAC_WORDS.confirmTask(home, uses.length)
            : kind === "project"
              ? SECRET_MAC_WORDS.confirmProject(home, uses.length)
              : SECRET_MAC_WORDS.confirmRows(home, uses.length),
    );
    if (!signature) return { refusal: this.words().notConfirmed };
    const decision = (await this.options.invoke("inf:secrets:decide", [
      {
        kind: "allow-rows",
        card,
        pass,
        device: held.device,
        generation,
        uses: uses.map(({ request, nonce }) => ({ request, nonce })),
        refused,
        signature,
        ...(kind !== "once" ? { allows: kind } : {}),
      },
    ])) as SecretDecision;
    if (decision.notKept) return { refusal: SECRET_APPROVAL_CARD_WORDS.notKept(decision.notKept) };
    return decision.state === "executing" || decision.state === "completed"
      ? {}
      : { refusal: SECRET_MAC_WORDS.refused(home) };
  }

  private async confirmSetUp(card: string, action: string): Promise<{ refusal?: string }> {
    const offered = this.confirmCards.get(card);
    const refused = { refusal: SECRET_DEVICE_WORDS.unchanged };
    if (!offered || offered.action !== action) return refused;
    const reason = m.secretsEnrollConfirmReason({
      device: offered.label,
      home: this.options.home(),
    });
    let proof: RemoteDecision | undefined;
    if (offered.challenge) {
      if (!offered.challenge.request.startsWith("enroll:")) return refused;
      proof = await this.signUpkeep(offered.challenge, reason);
      if (!proof) return refused;
    } else {
      const authentication = this.options.authentication?.();
      try {
        if (
          !authentication ||
          !(await authentication.available()) ||
          !(await authentication.confirm(reason))
        )
          return refused;
      } catch {
        return refused;
      }
    }
    const answer = (await this.options.invoke("inf:secrets:enroll-confirm", [
      { pass: offered.pass, ...(proof ? { proof } : {}) },
    ])) as SecretEnrollConfirm;
    return answer.saved ? {} : refused;
  }

  async signUpkeep(
    challenge: Omit<DecisionFields, "generation" | "device">,
    reason: string,
    view?: SecretsView,
  ) {
    const held = this.signer() && (await this.key(false).catch(() => undefined));
    if (!held || Date.now() >= challenge.expires) return undefined;
    let generation: number;
    if (view) {
      // A recovery holds the protected writer while it waits for this answer.
      const signer = view.devices.find((device) => device.device === held.device);
      if (!signer || signer.code !== approvalCode(held.publicKey) || view.home !== challenge.home)
        return undefined;
      generation = signer.generation;
    } else {
      const approvals = (await this.options.invoke("inf:secrets:approvals", [
        { device: held.device },
      ])) as SecretApprovals;
      if (approvals.home !== challenge.home || approvals.device?.key !== held.publicKey)
        return undefined;
      generation = approvals.device.generation;
    }
    const signature = await this.sign(held, { ...challenge, generation }, reason);
    if (!signature || Date.now() >= challenge.expires) return undefined;
    return {
      kind: "remote" as const,
      device: held.device,
      generation,
      nonce: challenge.nonce,
      signature,
    };
  }

  /** An older home delegates setup only when it cannot confirm locally. */
  async upkeepHere(
    view: SecretsView,
    paired: string,
    firstSetup: boolean,
    signed: boolean,
    files: boolean,
  ) {
    const enrolled = signed && (await this.canRecover(view, paired));
    const canSetUp =
      firstSetup &&
      view.availability === "available" &&
      (signed && view.setupConfirmation === "signed"
        ? enrolled
        : (signed ? view.setupConfirmation === "local" : !!view.allows && view.allows !== "here") &&
          (await this.canSetUp()));
    return {
      ...(canSetUp ? { setUpHere: true } : {}),
      ...(signed && view.recoveryAvailable ? { signedRecoveryHere: files && enrolled } : {}),
    };
  }

  async canSetUp(): Promise<boolean> {
    const authentication = this.options.authentication?.();
    return !!authentication && (await authentication.available().catch(() => false));
  }

  /**
   * Bring into Secrets in this Mac's window. A bring that hands kept keys to
   * its program (the home's `brings`) goes with this Mac's signed Allow,
   * after this Mac's own Touch ID or password, so the home asks nothing of
   * its own; `answer` is what the window hears instead when this Mac cannot
   * sign. Every other bring goes to the home as it is.
   */
  async bring(
    input: SecretBringInput,
  ): Promise<{ input: SecretBringInput } | { answer: SecretBringAnswer }> {
    const home = this.options.home();
    const refused = (words: string) => ({ answer: { brought: false, words } });
    const held = this.approver() ? await this.key(false).catch(() => undefined) : undefined;
    const approvals = (await this.options.invoke("inf:secrets:approvals", [
      { device: held?.device ?? "unenrolled" },
    ])) as SecretApprovals;
    const waiting = approvals.brings?.find((bring) => bring.pass === input.pass);
    if (!waiting) return { input };
    if (!this.approver()) return refused(this.notApproving(home));
    if (
      !held ||
      !approvals.device ||
      approvals.device.key !== held.publicKey ||
      !approvals.home ||
      !waiting.nonce
    )
      return refused(this.notApproving(home, false));
    const signature = await this.sign(
      held,
      {
        home: approvals.home,
        generation: approvals.device.generation,
        request: waiting.request,
        digest: waiting.digest,
        nonce: waiting.nonce,
        expires: waiting.expires,
      },
      SECRET_MAC_WORDS.confirmBring(home),
    );
    if (!signature) return refused(this.words().notConfirmed);
    return {
      input: {
        pass: input.pass,
        picked: input.picked,
        decision: {
          device: held.device,
          generation: approvals.device.generation,
          nonce: waiting.nonce,
          signature,
        },
      },
    };
  }

  private move: { destination: string; asked: boolean } | undefined;

  /** A live ask on its own must never raise a prompt. Only a foreground Move now arms one answer. */
  async startingMove<T>(destination: string, send: () => Promise<T>): Promise<T> {
    if (this.move) throw new Error(m.settingsDevicesMoveSecretsNotSigned());
    this.move = { destination, asked: false };
    try {
      return await send();
    } finally {
      this.move = undefined;
    }
  }

  async confirmMove(challenge: MoveChallenge, paired: string) {
    const move = this.move;
    if (!move || move.asked || move.destination !== challenge.to || Date.now() >= challenge.expires)
      return null;
    move.asked = true;
    const held = await this.key(false).catch(() => undefined);
    if (!held || held.device !== challenge.device || this.move !== move) return null;
    const signature = await this.sign(
      held,
      moveDecision(challenge, paired),
      m.secretsMoveReasonApprovers({ device: challenge.name }),
    );
    if (!signature || this.move !== move) return null;
    const { device, generation, nonce } = challenge;
    return { kind: "remote" as const, device, generation, nonce, signature };
  }

  async canSignRemoval(view: SecretsView, paired: string): Promise<boolean> {
    return view.availability === "available" && this.canRecover(view, paired);
  }

  async canRecover(view: SecretsView, paired: string): Promise<boolean> {
    const signer = this.signer();
    if (!signer || !["available", "lost", "tampered"].includes(view.availability)) return false;
    const held = await this.key(false).catch(() => undefined);
    if (
      !held ||
      !view.devices.some(({ device, paired: from }) => device === held.device && from === paired)
    )
      return false;
    return this.approves && (await signer.available().catch(() => false));
  }

  async answerRemoval(
    input: Extract<SecretAction, { kind: "answer" }>,
  ): Promise<SecretsView | undefined> {
    const view = (await this.options.invoke("inf:secrets:view", [])) as SecretsView;
    const question = view.question;
    if (!question?.removal || question.confirm.pass !== input.pass) return undefined;
    const held = this.signer() ? await this.key(false).catch(() => undefined) : undefined;
    const device = view.devices.find(({ device }) => device === held?.device);
    const { home, digest, nonce, expires, request } = question.removal;
    if (!held || !device || view.home !== home)
      return { ...view, message: this.notApproving(this.options.home(), false) };
    const reason =
      question.about.kind === "rule"
        ? [question.title, question.lines[0]].filter(Boolean).join("\n")
        : question.title;
    const fields = { home, digest, nonce, expires, request, generation: device.generation };
    const signature = await this.sign(held, fields, reason).catch(() => undefined);
    // An unsigned answer closes this removal question without saving. The home
    // owns the resulting status so a simultaneous refresh cannot erase it.
    if (!signature) return undefined;
    return (await this.options.invoke("inf:secrets:action", [
      {
        kind: "answer",
        pass: input.pass,
        proof: {
          kind: "remote",
          device: held.device,
          generation: device.generation,
          nonce,
          signature,
        },
      },
    ])) as SecretsView;
  }

  async canCopy(view: SecretsView, paired: string): Promise<boolean> {
    const signer = this.copySigner();
    if (!signer || view.availability !== "available" || !this.approves) return false;
    const held = await this.key(false).catch(() => undefined);
    return (
      !!held &&
      view.devices.some(({ device, paired: from }) => device === held.device && from === paired) &&
      (await signer.available().catch(() => false))
    );
  }

  async copy(
    input: Extract<SecretAction, { kind: "copy" }>,
    view: SecretsView,
    paired: string,
    write: (value: Buffer) => Promise<string | null>,
  ): Promise<string | null> {
    const signer = this.copySigner();
    const held = await this.key(false).catch(() => undefined);
    const device = view.devices.find(
      ({ device, paired: from }) => device === held?.device && from === paired,
    );
    if (!held || !device || !signer) return SECRET_COPY_WORDS.unavailable;
    const { ref, version, revision } = input;
    const row = { ref, version, revision };
    const ask = async (proof?: {
      kind: "remote";
      device: string;
      generation: number;
      nonce: string;
      signature: string;
    }) =>
      pairedCopyAnswerSchema.parse(
        await this.options.invoke("inf:secrets:paired-copy", [{ ...row, ...(proof && { proof }) }]),
      );
    const challenge = await ask();
    if (challenge.state !== "confirm")
      return challenge.state === "copied"
        ? SECRET_COPY_WORDS.unavailable
        : SECRET_COPY_WORDS[challenge.state];
    if (challenge.home !== view.home || challenge.expires <= Date.now())
      return SECRET_COPY_WORDS.changed;
    const { home, request, digest, nonce, expires } = challenge;
    const { generation } = device;
    const signature = await signer
      .sign(
        decisionMessage({ home, request, digest, nonce, expires, generation, device: held.device }),
        SECRET_COPY_WORDS.reason(challenge.label),
      )
      .catch(() => undefined);
    if (!signature) return SECRET_COPY_WORDS.refused;
    if (challenge.expires <= Date.now()) return SECRET_COPY_WORDS.changed;
    const answer = await ask({ kind: "remote", device: held.device, generation, nonce, signature });
    if (answer.state !== "copied")
      return answer.state === "confirm"
        ? SECRET_COPY_WORDS.unavailable
        : SECRET_COPY_WORDS[answer.state];
    const value = Buffer.from(answer.value, "base64");
    try {
      return await write(value);
    } finally {
      value.fill(0);
    }
  }

  /** This computer's signature over one decision, once the person confirmed it for `reason`. */
  private sign(
    held: HeldApproverKey,
    fields: Omit<DecisionFields, "device">,
    reason: string,
  ): Promise<string | undefined> {
    return this.signMessage(decisionMessage({ ...fields, device: held.device }), reason);
  }

  /** This computer's signature over `message`, once the person confirmed it for `reason`. */
  private async signMessage(message: string, reason: string): Promise<string | undefined> {
    const signer = this.signer();
    if (!signer) return undefined;
    const signature = await signer
      .sign(message, reason)
      // A failed or cancelled confirmation signs nothing.
      .catch(() => undefined);
    // The key may be gone, as after Windows Hello was reset: the next use reads it again.
    if (!signature) this.held = undefined;
    return signature;
  }

  /**
   * This computer's key, read from its signer and kept until a signature with
   * it fails (`sign`), then read again; made there when `create` asks.
   */
  private async key(create: boolean): Promise<HeldApproverKey | undefined> {
    const signer = this.signer();
    if (!signer) return undefined;
    if (this.held === undefined) {
      const read = await signer.read();
      // A refused read keeps what the person's Unlock found until a read answers.
      if (signer.kind === "mac")
        this.refused(read === undefined ? (this.unread ?? "refused") : undefined);
      if (read === undefined) return undefined;
      this.held = read;
    }
    if (this.held || !create) return this.held ?? undefined;
    const made = await signer.make();
    if (made) this.held = made;
    return made;
  }
}

/** A footer press's row answers, as the card's chrome sends them with its value. */
function rowAnswers(value: unknown): { name: string; values: string[] }[] | undefined {
  if (typeof value !== "object" || value === null || !("answers" in value)) return undefined;
  const { answers } = value as { answers: unknown };
  if (!Array.isArray(answers)) return undefined;
  return answers.filter(
    (one): one is { name: string; values: string[] } =>
      typeof one?.name === "string" &&
      Array.isArray(one.values) &&
      one.values.every((v: unknown) => typeof v === "string"),
  );
}
