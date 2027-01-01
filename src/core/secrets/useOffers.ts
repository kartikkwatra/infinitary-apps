import type { AskingTask } from "@shared/allowMenu";
import type { Card } from "@shared/cards";
import { HOME } from "@shared/deviceNames";
import * as m from "@shared/i18n/messages.generated";
import { SECRET_GIVE_WORDS } from "@shared/secretGive";
import { secretName as nameOf } from "@shared/secretNames";
import {
  SECRET_APPROVAL_CARD_WORDS,
  SECRET_ROWS_WORDS,
  SECRET_USE_CARD,
  SECRETS_WORDS,
  secretProgramName,
  secretsNamedWords,
} from "@shared/secrets";
import { answersForRows } from "./answersForRows";
import { answersForUse } from "./answersForUse";
import {
  offersLasting,
  type SecretAsk,
  secretAllowsWhere,
  secretApprovalBody,
  secretApprovers,
  secretAskOf,
  secretCardNotice,
  secretRowsBody,
} from "./approvalCard";
import { secretGiveBody } from "./giveCard";
import type { SecretOffers } from "./offers";
import type { ProtectedSecrets } from "./protected";
import { receiptView } from "./receiptView";
import type { SecretUseConsent, UseRequesters } from "./requesters";
import type { SecretRequests, UseReceipt } from "./requests";
import { savedIdentities, withUse } from "./settingsUseView";
import { cardGroupOf, UseCards } from "./useCards";
import { secretYeses } from "./useYeses";

/** Why a use card leaves when its last row stopped waiting, as a window reads it. */
const NO_LONGER_WAITING = "This Secrets request is no longer waiting.";

/** What a use's card reads of Secrets' protected owner (`SecretsSettings`' own). */
type Owner = { protected: ProtectedSecrets; requests: SecretRequests };

/** What `SecretsSettings` lends the cards its uses wait on. */
export type UseOffersHost = {
  /** The controller's options (`SecretsSettingsOptions`, where each is described). */
  options: {
    openCard?: (id: string) => Pick<Card, "actions"> | undefined;
    withdraw: (id: string, reason: string) => void;
    changed: () => void;
    taskTitle?: (task: string) => string | undefined;
    askingTask?: (task: string) => AskingTask | undefined;
    alwaysOff?: () => boolean;
    approvingComputer?: (paired: string) => boolean;
    /** This computer's name, for words a person reads elsewhere too. */
    homeName?: () => string | undefined;
  };
  now: () => number;
  /** The owner open now, without opening one. */
  owner: () => Owner | undefined;
  /** Says a line in the status line of the window that asked; null clears it. */
  say: (line: string | null) => void;
  /** The passes a card's answers are, which a click spends. */
  offers: SecretOffers;
  /** Which tasks asked for each use. */
  requesters: UseRequesters;
};

/**
 * The approval card a waiting use is decided on (docs/secrets.md, "Trusted
 * controller", "Uses that wait together"), for Settings' controller
 * (`SecretsSettings`): which card each use is up on, its drawing with the rows
 * still waiting, and its taking down. The passes its answers spend are
 * `SecretOffers`'; what each answer runs is `answersForUse` and `answersForRows`.
 */
export class SecretUseOffers {
  /** Uses whose approval card is up: a phone draws its own Allow and Deny on that card. */
  readonly cards = new UseCards();
  /**
   * The card each waiting crew use was last drawn on, by request, and its
   * title: a started use's consent names that card, even once the card has
   * left (`withdrawUseCard` may run before its program's start is heard).
   */
  private readonly drawnOn = new Map<string, { card: string; title: string }>();

  /** Each card still up as last drawn; `prompt` is the line saying a prompt is open, while it says so. */
  private readonly drawings = new Map<
    string,
    { title: string; body: string; taskId: string | undefined; prompt?: string }
  >();

  constructor(private readonly host: UseOffersHost) {}

  /**
   * A device's one answer on a use card (`SecretRemoteDecisions.decideRows`):
   * the card's passes are spent first, so no press on this drawing runs
   * beside it, and once it is done the card is drawn again with new passes
   * for any row still waiting, or taken down. False while a press on the card
   * is already being answered.
   */
  async answerCard(card: string, run: () => Promise<void>): Promise<boolean> {
    const group = cardGroupOf(card);
    const { deciding } = this.host.offers;
    if (deciding.has(group)) return false;
    this.host.offers.drop(group);
    const running = run().catch(() => {
      this.host.say(SECRETS_WORDS.unavailable);
    });
    deciding.set(group, running);
    try {
      await running;
    } finally {
      if (deciding.get(group) === running) deciding.delete(group);
    }
    const owner = this.host.owner();
    if (owner) await this.settleCard(owner, card, this.cards.on(card));
    else this.host.options.changed();
    return true;
  }

  /** A use ended, so no start can still name the card it was drawn on; it leaves that card. */
  ended(receipt: UseReceipt): void {
    this.drawnOn.delete(receipt.request);
    this.withdrawUseCard(receipt);
  }

  /**
   * A use left its card: a card with no row left is withdrawn with its
   * offers, and one still listing a waiting row is drawn again with the rows
   * left, unless a click on it is still being answered, which draws it itself
   * (docs/secrets.md, "Uses that wait together").
   */
  withdrawUseCard(receipt: UseReceipt): void {
    const left = this.cards.ended(receipt.request);
    if (!left) return;
    const group = cardGroupOf(left.card);
    const owner = this.host.owner();
    const waiting = owner ? left.rows.filter((one) => owner.requests.pending(one)) : [];
    if (owner && waiting.length > 0) {
      if (!this.host.offers.deciding.has(group)) void this.drawCard(owner, left.card);
      return;
    }
    this.takeDown(
      left.card,
      receipt.state === "invalidated" ? SECRET_APPROVAL_CARD_WORDS.changed : NO_LONGER_WAITING,
    );
  }

  /** Takes down a use card an earlier run left on the stack, whose passes only that run held. */
  endEarlier(card: string): void {
    if (card.startsWith(SECRET_USE_CARD) && !this.host.offers.offering(cardGroupOf(card)))
      this.host.options.withdraw(card, NO_LONGER_WAITING);
  }

  /** The tasks whose uses wait on this card (`SecretsSettings.tasksOnCard`). */
  tasksOn(card: string): string[] {
    return [
      ...new Set(this.cards.on(card).flatMap((one) => this.host.requesters.first(one) ?? [])),
    ];
  }

  /**
   * Review request on a use's row: answers the card now up for it, drawn
   * again unless its live choices still stand; null while an answer on it is
   * running, or once the use no longer waits.
   */
  async review(owner: Owner, request: string): Promise<string | null> {
    const id = this.cards.card(request);
    const group = cardGroupOf(id);
    const card = this.host.options.openCard?.(id);
    if (
      owner.requests.pending(request) &&
      card?.actions.length &&
      card.actions.every(({ id: pass }) => this.host.offers.passes.get(pass)?.group === group)
    )
      return id;
    if (this.host.offers.deciding.has(group)) return null;
    await this.offerUse(owner, request);
    return owner.requests.pending(request) ? this.cards.card(request) : null;
  }

  /** Who asks and what runs, for the card: from the use's checked facts, never the requester's words. */
  ask(
    owner: Owner,
    request: string,
  ): SecretAsk & { operation: string; operations?: readonly string[] } {
    const task = this.host.requesters.first(request);
    return secretAskOf(
      owner.protected,
      request,
      task ? (this.host.options.taskTitle?.(task) ?? null) : null,
      task ? this.host.options.askingTask?.(task) : undefined,
    );
  }

  /**
   * A use's approval card (INF-1690's plan, piece 2; INF-7339's plan, piece 4):
   * the card of its own, the row it revises in place (`revises`), or a row on
   * the card of crew uses already waiting, which it joins (docs/secrets.md,
   * "Uses that wait together"). A use already up draws its card again.
   */
  async offerUse(owner: Owner, request: string, notice?: string, revises?: string): Promise<void> {
    if (!owner.requests.pending(request)) return;
    const shown = this.cards.has(request);
    const joins = shown || revises ? undefined : this.joinable(owner, request);
    const card = this.cards.shown(request, {
      ...(revises ? { revises } : {}),
      ...(joins ? { joins } : {}),
    });
    await this.drawCard(owner, card, notice, joins ? request : undefined);
    // The earlier ask ends once its row shows this one; its crewmate hears it cancelled.
    if (revises) await owner.requests.cancel(revises);
    // A phone reads which card is this use's once the card is up.
    this.host.options.changed();
  }

  /**
   * A crew use: a program run a task asked for, which may share a card with
   * other crew uses; a service's use and a use no task asked for keep their own.
   */
  private crewUse(owner: Owner, request: string): boolean {
    return (
      this.host.requesters.first(request) !== undefined &&
      owner.protected.describe(request) !== undefined
    );
  }

  /** The card a new crew use joins (`UseCards.joinable`), or undefined for a card of its own. */
  private joinable(owner: Owner, request: string): string | undefined {
    if (!this.crewUse(owner, request)) return undefined;
    return this.cards.joinable(
      (one) => this.crewUse(owner, one) && owner.requests.pending(one) !== undefined,
      (card) => this.host.offers.deciding.has(cardGroupOf(card)),
    );
  }

  /**
   * Draws a use card with the rows still waiting on it: one row draws the
   * one-use card, its title naming the secrets and the program, or who asks
   * for a service's use, with its answers in `answersForUse`; several draw the
   * rows card (`secretRowsBody`, `answersForRows`). `joined` marks the row that
   * joined in this drawing. `pressing` draws only Not now, while an allow
   * pressed on the card is still being answered.
   */
  private async drawCard(
    owner: Owner,
    card: string,
    notice?: string,
    joined?: string,
    pressing = false,
  ): Promise<void> {
    const { now, options, requesters, say } = this.host;
    const rows = this.cards.on(card).filter((one) => owner.requests.pending(one));
    if (rows.length === 0) return;
    const home = options.homeName?.() ?? HOME.the;
    const saved = await savedIdentities(owner);
    const available = await secretAllowsWhere(owner.protected);
    const where =
      available === "elsewhere" &&
      owner.protected
        .approvers()
        .some(({ paired }) => paired && options.approvingComputer?.(paired))
        ? ("computer" as const)
        : available;
    const policyOff = offersLasting(where) && options.alwaysOff?.() === true;
    const noPassword = where === "nowhere" && (await owner.protected.lacksPassword());
    const tasks = new Set(rows.map((one) => requesters.first(one)));
    const taskId = tasks.size === 1 ? [...tasks][0] : undefined;
    if (rows.length > 1) {
      const drawn = rows.map((one) => ({
        use: receiptView(owner, { request: one, state: "waiting" }),
        ask: this.ask(owner, one),
        joined: one === joined,
      }));
      const identities = withUse(
        saved,
        drawn.flatMap(({ use }) => use.secrets),
      );
      // Each lasting button shows only when every row offers it.
      const offers = {
        where,
        forTask: rows.every((one) => owner.protected.describe(one)?.forTask !== undefined),
        forProject: rows.every((one) => owner.protected.offersProject(one) !== undefined),
        always:
          !options.alwaysOff?.() &&
          drawn.every(
            ({ ask, use }) =>
              ask.run.kind === "program" && !ask.run.inside?.provider && !use.shortReadEligible,
          ),
      };
      const actions = answersForRows({
        owner,
        rows,
        home,
        ask: (one) => this.ask(owner, one),
        now,
        say,
        settle: (message) => this.settleCard(owner, card, rows, message),
        pressing: (message) => this.drawPressed(owner, card, message),
        offers,
      });
      const asker = tasks.size === 1 ? drawn[0]?.ask.asker : undefined;
      const answers = secretYeses(actions, {
        rows: true,
        many: true,
        off: {
          project:
            policyOff &&
            rows.every((one) => owner.protected.describe(one)?.forProject !== undefined),
          always: policyOff,
        },
      });
      this.raise(
        card,
        asker
          ? m.allowTitleSecretRows({ task: asker.short, count: rows.length })
          : SECRET_ROWS_WORDS.title(rows.length),
        secretRowsBody(
          drawn,
          identities,
          notice,
          where,
          secretApprovers(owner.protected),
          { task: offers.forTask, project: offers.forProject, always: offers.always },
          noPassword,
        ),
        pressing ? answers.filter(({ kind }) => kind === "deny") : answers,
        taskId,
      );
      return;
    }
    const request = rows[0] as string;
    const pending = owner.requests.pending(request);
    if (!pending) return;
    const use = receiptView(owner, { request, state: "waiting" });
    const ask = this.ask(owner, request);
    const words = SECRET_APPROVAL_CARD_WORDS;
    const identities = withUse(saved, use.secrets);
    const names = use.secrets.map((secret) => nameOf(identities, secret.ref));
    const named = secretsNamedWords(names);
    // Allow for this task is offered only where the protected owner marked the
    // use as eligible: a task's ask, here or on a computer that runs a covered
    // run in place, under no saved rule.
    const forTask = owner.protected.describe(request)?.forTask !== undefined;
    const project = owner.protected.offersProject(request);
    const always =
      !options.alwaysOff?.() && !(ask.run.kind === "program" && ask.run.inside?.provider);
    const give = owner.protected.describeBrokered(request)?.facts.give;
    const actions = answersForUse({
      owner,
      request,
      pending,
      refs: use.secrets.map((secret) => secret.ref),
      home,
      ask,
      now,
      say,
      reoffer: (message) => this.drawCard(owner, card, message),
      pressing: (message) => this.drawPressed(owner, card, message),
      settle: () => this.settleCard(owner, card, [request]),
      offers: {
        where,
        short: use.shortReadEligible,
        forTask,
        forProject: project !== undefined,
        always,
        give: !!give,
      },
    });
    const answers = secretYeses(actions, {
      rows: false,
      many: names.length > 1,
      ...(ask.run.kind === "program" && ask.run.computer ? { computer: ask.run.computer } : {}),
      // Past two, the title counts them and names none.
      ...(names.length <= 2 ? { named: names } : {}),
      ...(project ? { project: project.name } : {}),
      off: {
        project: policyOff && owner.protected.describe(request)?.forProject !== undefined,
        always: policyOff && !use.shortReadEligible,
      },
    });
    const offered = pressing ? answers.filter(({ kind }) => kind === "deny") : answers;
    if (give) {
      this.raise(
        card,
        SECRET_GIVE_WORDS.title(names[0] ?? "", give.connection),
        secretGiveBody(
          use,
          give,
          ask,
          identities,
          notice,
          where,
          secretApprovers(owner.protected),
          noPassword,
        ),
        offered,
        requesters.first(request),
      );
      return;
    }
    this.raise(
      card,
      ask.asker
        ? names.length === 1
          ? m.allowTitleSecretOne({ task: ask.asker.short, name: names[0] ?? "" })
          : m.allowTitleSecrets({ task: ask.asker.short, secrets: named })
        : ask.run.kind === "program"
          ? words.titleProgram(names, secretProgramName(ask.run.program))
          : words.title(named, ask.task),
      secretApprovalBody(
        use,
        ask,
        identities,
        notice,
        forTask,
        where,
        secretApprovers(owner.protected),
        noPassword,
        always,
        project?.name,
      ),
      offered,
      requesters.first(request),
    );
  }

  /** Raises a use card, noting for each use on it the title it was drawn under. */
  private raise(
    card: string,
    title: string,
    body: string,
    actions: Parameters<SecretOffers["offer"]>[3],
    taskId: string | undefined,
  ): void {
    for (const one of this.cards.on(card)) this.drawnOn.set(one, { card, title });
    this.drawings.set(card, { title, body, taskId });
    this.host.offers.offer(cardGroupOf(card), title, body, actions, taskId);
  }

  /** Draws a card whose press is being answered: only Not now, and `message`, which says a prompt is open. */
  private async drawPressed(owner: Owner, card: string, message: string): Promise<void> {
    await this.drawCard(owner, card, message, undefined, true);
    const drawing = this.drawings.get(card);
    if (drawing) drawing.prompt = message;
  }

  /**
   * Takes a use card down for good. History keeps its last drawing, so a card
   * that says a prompt is open is drawn once more without that line, with
   * passes that end at once.
   */
  private takeDown(card: string, reason: string): void {
    const group = cardGroupOf(card);
    const drawing = this.drawings.get(card);
    this.drawings.delete(card);
    if (drawing?.prompt && (this.host.options.openCard?.(card) ?? !this.host.options.openCard))
      this.host.offers.offer(
        group,
        drawing.title,
        drawing.body.replace(secretCardNotice(drawing.prompt), ""),
        [{ label: SECRETS_WORDS.deny, run: async () => {}, kind: "deny" }],
        drawing.taskId,
      );
    this.host.offers.drop(group);
    this.host.options.withdraw(card, reason);
  }

  /**
   * A click on a rows card is done: the rows it listed that no longer wait
   * leave the card, and the card is drawn again with any still waiting, with
   * the click's `message`, or taken down when none is.
   */
  private async settleCard(
    owner: Owner,
    card: string,
    listed: readonly string[],
    message?: string,
  ): Promise<void> {
    for (const one of listed)
      if (owner.requests.status(one)?.state !== "waiting") this.cards.ended(one);
    if (this.cards.on(card).some((one) => owner.requests.pending(one)))
      await this.drawCard(owner, card, message);
    else this.takeDown(card, NO_LONGER_WAITING);
    this.host.options.changed();
  }

  /** The waiting use whose card a new ask of this task revises in place (`UseCards.revisable`). */
  revisable(owner: Owner, request: string, task: string): string | undefined {
    return this.cards.revisable(request, task, {
      requester: (one) => this.host.requesters.first(one),
      waiting: (one) => owner.requests.status(one)?.state === "waiting",
      secrets: (one) =>
        (
          owner.protected.describe(one)?.secrets ??
          owner.protected.describeBrokered(one)?.secrets ??
          []
        ).map((secret) => secret.ref),
      // The program a run hands the secrets to, and a script's interpreter; a service by its operation.
      program: (one) => {
        const script = owner.protected.describe(one);
        if (script)
          return JSON.stringify([
            script.facts.executable.path,
            script.facts.interpreter?.path ?? null,
          ]);
        return owner.protected.describeBrokered(one)?.operation;
      },
    });
  }

  /**
   * What a started crew program's approval gives its task beside the key: the
   * card it was allowed on and the crewmate's reason. Only a use that waited
   * on a card starts the `began` path for a task (`UseRequesters.began`), so
   * a run a saved decision or the task's allowance started gives none.
   */
  consentOf(
    owner: Pick<ProtectedSecrets, "describe">,
    request: string,
  ): SecretUseConsent | undefined {
    const use = owner.describe(request);
    const drawn = this.drawnOn.get(request);
    this.drawnOn.delete(request);
    if (!use || !drawn) return undefined;
    return { ...drawn, reason: use.reason };
  }
}
