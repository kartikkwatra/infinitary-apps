import type { ReviewVerdict } from "@shared/actionGate";
import type { ApprovalMode } from "@shared/approvalMode";
import * as m from "@shared/i18n/messages.generated";
import { said } from "@shared/i18n/said";
import {
  INTEGRATION_KIND_NAMES,
  type IntegrationApprovalChoice,
  type IntegrationEffect,
  type IntegrationKind,
  type IntegrationPlacesView,
  type IntegrationRule,
  type IntegrationSettingsPatch,
  type IntegrationSignInTarget,
  type IntegrationsView,
  type IntegrationView,
  integrationKindSchema,
  integrationRule,
} from "@shared/integrations";
import { type McpPolicy, NO_MCP_POLICY } from "@shared/mcpPolicy";
import {
  type Fence,
  fenced,
  fencedAnswer,
  fencedListReminder,
  spansLeftOut,
} from "@shared/outsideData";
import type { KeptOutsideData } from "@shared/savedOutsideData";
import type { WriteAskOutcome } from "@shared/writeAsk";
import { zodRefusal } from "@shared/zodRefusal";
import type { HandedWrite } from "../orchestrator/keptWriteThrough";
import type { LegacyCalls } from "../storage/outsideDataScrub";
import {
  actionSignature,
  IntegrationYeses,
  lastingYes,
  NO_LASTING_YES,
  PLACE_TOO_LONG,
  scopeOf,
  signatureHolds,
  type YesRow,
} from "../yeses/integrationYeses";
import { coverReviewed, MODE_WORDS, modeKeepOf } from "../yeses/outsideYeses";
import { markShared, sharedServiceRefusal } from "./accounts";
import { APP_EVENTS } from "./appEvents";
import { AHEAD_WORDS, type AheadAnswer, askAhead } from "./askAhead";
import type { IntegrationAskSent, IntegrationAskTaken } from "./askStore";
import {
  type IntegrationActionSpec,
  type IntegrationAnswer,
  type IntegrationCaller,
  type IntegrationConfirmed,
  type IntegrationLook,
  IntegrationOutcomeUnknown,
  listedAction,
  type PanelCaller,
  PlaceError,
} from "./binding";
import { BrowserSignInWait } from "./browserSignInWait";
import {
  type CallApproval,
  type CallAt,
  type CallOutcome,
  callAudit,
  callOutcome,
  takenApproval,
} from "./callAudit";
import { CallConsent } from "./callConsent";
import { CallReach, panelRead, type ReachedAction } from "./callReach";
import { ConnectionAdds } from "./connectionAdds";
import { ConnectionEdits } from "./connectionEdits";
import { ConnectionEvents } from "./connectionEvents";
import { IntegrationConnectionNames, type IntegrationRow as Row } from "./connectionNames";
import {
  actionChanged,
  checkGrant,
  commandRevision,
  reconcileRows,
  replacedWhy,
  StandingRefs,
  sameAction,
  sendingRef,
} from "./connectionRows";
import { connectionFacts } from "./connectionView";
import { answerWithMedia, saveDeliveredFile } from "./deliveredFile";
import { eventView } from "./eventViews";
import { IntegrationRoster } from "./integrationRoster";
import { type AskedCall, confirmAgain, keepAsk, keepConfirm, withRan } from "./keptAsks";
import { KeptPlaceNames } from "./keptPlaceNames";
import { KeyHandOver } from "./keyHandOver";
import { KEYS_NOT_READY_WORDS } from "./keysReady";
import { mcpRefusal, mcpToolDenied } from "./mcpLimits";
import { CONNECTION_REF, unknownName } from "./nameRefusals";
import { keptOutsideKinds, legacyOutsideCalls } from "./outsideDataInventory";
import {
  answerOtherAccount,
  forgetClient,
  keepClientFile,
  otherAccountOf,
  signInAttempt,
  signInRow,
} from "./ownAccounts";
import { PanelGrants } from "./panelGrants";
import { panelReach } from "./panelReach";
import { chooseAsks, placeAsks, reasonRefusal } from "./placeAsks";
import { IntegrationPlaceKeeps } from "./placeKeeps";
import { isPanelConnectionId, panelConnectionId } from "./providers/panelOffers";
import { readerIntegrations } from "./readerIntegrations";
import {
  READER_INTEGRATION_ANSWER_MAX,
  READER_INTEGRATION_FENCE,
  READER_WORDS,
} from "./readerReach";
import { freshFence, keptLabelOf } from "./rowFence";
import { grantRule, pressGroup } from "./rulePresses";
import { type PlacedCall, placedLine, savedYesLine, screenCall, stillHeld } from "./screenCall";
import {
  type IntegrationListen,
  IntegrationRefusal,
  type IntegrationsServiceOptions,
  type PanelIntegrationsReach,
  type TaskIntegrations,
} from "./serviceTypes";
import { SignInTurns } from "./signInTurns";
import { ConnectionUseOnGate } from "./useOn";

/**
 * The integrations' one writer and one door for every caller
 * (docs/integrations.md): Settings -> Integrations and the first mate's
 * `app_change` change it through the action catalog, and the first mate's
 * `integrations` and `use_integration` and a crewmate's
 * `infinitary-integrations-axi` read and call through it. A row is a
 * connection a kind's binding has now; its settings - name, paused, which
 * actions are off - are this service's, in `IntegrationSettingsStore`.
 */

export {
  type IntegrationListen,
  IntegrationRefusal,
  type IntegrationsServiceOptions,
  isIntegrationAnswer,
  type PanelIntegrationsReach,
  type TaskIntegrations,
} from "./serviceTypes";

function yesRow(row: Row): YesRow {
  return { id: row.connection.id, ref: row.ref, actions: row.connection.actions };
}

/** A placed call (`IntegrationsService.insideJob`) with its connection and action as checked again. */
type Placed = PlacedCall & { row: Row; view: IntegrationView; spec: IntegrationActionSpec };

/** What a crewmate hears of an integration ask the captain answered Not now. */
// i18n-exempt: words served to the crew, which stay English
export const NOT_NOW_WHY = "The captain chose Not now. Nothing ran.";

export class IntegrationsService {
  private readonly browserSignIn = new BrowserSignInWait(() => this.changed());
  private readonly yeses: IntegrationYeses;
  private readonly names: IntegrationConnectionNames;
  /** Use on (docs/integrations.md, "Use on"), read before any rule or yes. */
  readonly useOn: ConnectionUseOnGate;
  private readonly keeps: IntegrationPlaceKeeps;
  private readonly placeNames: KeptPlaceNames;
  private readonly grants: PanelGrants;
  private readonly consent: CallConsent;
  private readonly reach: CallReach;
  private readonly rosters: IntegrationRoster;
  private readonly events: ConnectionEvents;
  private readonly adds: ConnectionAdds;
  private readonly edits: ConnectionEdits;
  /** The names calls reached a removed row by, which its binding no longer says while its words are deleted. */
  private readonly removedCalls: LegacyCalls[] = [];
  private readonly signInTurns: SignInTurns;
  readonly keyHandOver: KeyHandOver;
  /** The connection references kept (`StandingRefs`): the crew withdraws an ask kept for any other. */
  readonly standing: StandingRefs;

  constructor(private readonly options: IntegrationsServiceOptions) {
    this.standing = new StandingRefs(options.store);
    this.yeses = new IntegrationYeses(options.store, options.asks, options.now ?? Date.now);
    this.signInTurns = new SignInTurns(this.yeses, options.store);
    this.keeps = new IntegrationPlaceKeeps(options.store, options.now ?? Date.now);
    this.placeNames = new KeptPlaceNames(this.yeses, () => this.changed());
    this.consent = new CallConsent(this.yeses, options);
    this.names = new IntegrationConnectionNames(options.bindings, options.store, () => this.rows());
    this.useOn = new ConnectionUseOnGate({
      store: options.store,
      ...(options.projectOf ? { projectOf: options.projectOf } : {}),
      rowName: (row) => this.names.rowName(row),
      rows: () => this.rows(),
    });
    this.grants = new PanelGrants(options.store, {
      find: (name, rows, pinning) => this.find(name, rows, pinning),
      nameKey: (name) => this.names.nameKey(name),
      nameOf: (row) => this.viewOf(row).name,
    });
    const host = {
      rows: () => this.rows(),
      rowsForPanels: () => this.rowsForPanels(),
      find: (name: string, rows?: Row[], pinning?: boolean, caller?: IntegrationCaller) =>
        this.find(name, rows, pinning, caller),
      byId: (id: string, rows?: Row[]) => this.byId(id, rows),
      viewOf: (row: Row) => this.viewOf(row),
      mcpPolicy: (caller?: IntegrationCaller) => this.mcpPolicy(caller),
      keysReady: () => this.keysReady(),
      redact: (text: string) => this.redact(text),
      grant: (row: Row, spec: IntegrationActionSpec, allowed: boolean) =>
        this.grant(row, spec, allowed),
      changed: () => this.changed(),
    };
    this.reach = new CallReach(this.names, this.useOn, this.grants, this.consent, host);
    this.rosters = new IntegrationRoster(options, this.useOn, {
      ...host,
      viewOf: (row, reads) => this.viewOf(row, reads),
      allowed: (row, spec, reads) => this.allowed(row, spec, reads),
    });
    this.events = new ConnectionEvents(options, this.names, this.useOn, this.consent, host);
    this.adds = new ConnectionAdds(options, this.names, this.browserSignIn, host);
    this.edits = new ConnectionEdits(options, this.names, this.useOn, host);
    this.keyHandOver = new KeyHandOver(options, this.names, this.useOn, {
      rows: () => this.rows(),
      find: (name, rows, caller) => this.find(name, rows, false, caller),
      add: (kind, input, key) => this.add(kind, input, false, undefined, undefined, key),
      changed: () => this.changed(),
    });
  }

  /**
   * Whether any connection may be set up here, working or not, read from
   * whether its record is present without parsing any secret; a record that
   * cannot be read counts as one.
   */
  hasConnections(): boolean {
    return this.options.bindings.some(
      (binding) => binding.saved?.() ?? binding.connections().length > 0,
    );
  }

  view(): IntegrationsView {
    const rows = this.rows();
    const connected = new Set(rows.map((row) => row.binding.kind));
    return {
      integrations: rows.map((row) => this.viewOf(row)),
      addable: this.options.bindings
        .filter((binding) => !binding.panels && (!binding.one || !connected.has(binding.kind)))
        .map((binding) => ({
          kind: binding.kind,
          name: INTEGRATION_KIND_NAMES[binding.kind],
          ...(binding.client ? { client: binding.client() } : {}),
        })),
      // The app's own events, always there, which a rule listens to the same way.
      appEvents: APP_EVENTS.map((source) => ({
        id: source.id,
        name: source.name,
        events: source.events.map(eventView),
      })),
      ...otherAccountOf(this.options.bindings),
      ...this.browserSignIn.view(),
    };
  }

  /** The first mate's roster line for its context block (`IntegrationRoster`). */
  rosterLine(): string | undefined {
    return this.rosters.rosterLine();
  }

  /** Every integration a caller may reach, less the rows `keep` leaves out (`IntegrationRoster`). */
  roster(keep?: (row: Row) => boolean): Record<string, unknown>[] {
    return this.rosters.roster(keep);
  }

  /** One integration's actions and events, as `caller` may see them (`IntegrationRoster`). */
  show(name: string, caller?: IntegrationCaller): Record<string, unknown> | IntegrationAnswer {
    return this.rosters.show(name, caller);
  }

  /** An event a rule may listen for, or undefined when nothing connected declares it (`ConnectionEvents`). */
  listenable(integration: string, event: string): IntegrationListen | undefined {
    return this.events.listenable(integration, event);
  }

  /** `listenable` and `look` from one read of what is connected (`ConnectionEvents`). */
  reading(): Pick<ConnectionEvents, "listenable" | "look"> {
    return this.events.reading();
  }

  async call(
    caller: IntegrationCaller,
    name: string,
    action: string,
    input: unknown,
    reason?: string,
    standing?: string,
    /**
     * The reviewer's answer on this same write, which github_write already
     * asked before handing it on (`KeptWriteHand.ask`), so it reads each
     * write once, and whether it found the write asks only because the task
     * was told to change nothing.
     */
    handed?: HandedWrite,
    /**
     * The caller's own waiting ask this call takes the place of on its card.
     * It always waits there, even under a yes that would let it run: running
     * it would leave the earlier version waiting to run as well.
     */
    replaces?: string,
  ): Promise<IntegrationAnswer> {
    if (!(await this.keysReady())) return { text: KEYS_NOT_READY_WORDS, refused: "refused" };
    const checked = await this.checked(caller, name, action, input);
    if (!("spec" in checked)) return checked;
    const { row, view, spec, parsed } = checked;
    const audit = <T>(answer: T, at: CallAt, approval: CallApproval, outcome: CallOutcome): T => {
      this.options.audit?.(caller, callAudit(caller, at, parsed, approval, outcome));
      return answer;
    };
    const unexplained = reasonRefusal(row, view.name, spec.name, this.callerKind(caller), reason);
    if (unexplained) return audit(unexplained, checked, "none", "refused");
    const instead = await this.consent.insteadOfAsking(caller, row, spec, parsed);
    if (instead.answer) return audit(instead.answer, checked, "none", "refused");
    // The yes is read once, before the run, so a rule changed while a slow call runs does not rewrite what let it run.
    const covered = await coverReviewed(
      this.consent.write(row, spec, parsed),
      this.consent.outside(caller),
      handed?.review !== undefined
        ? async () => handed.review ?? "failed"
        : () => this.consent.reviewCall(caller, view.name, spec, parsed, reason),
    );
    if ("refused" in covered)
      return audit({ text: MODE_WORDS.refused, refused: "refused" }, checked, "none", "refused");
    // The reviewer takes seconds, in which another call may list the place's tools again.
    if (spec.effect !== "reads" && !sameAction(this.rows(), checked, parsed))
      return audit(actionChanged(view.name, spec.name), checked, "none", "refused");
    const mode = modeKeepOf(covered);
    const onlyAnswers =
      ("onlyAnswers" in covered && covered.onlyAnswers) ||
      instead.onlyAnswers === true ||
      handed?.onlyAnswers === true;
    const asks = (words?: string) =>
      keepAsk(
        {
          ...this.consent.withWhy(this.asked(caller, row, view.name, spec, parsed, words), {
            mode,
            onlyAnswers,
          }),
          reason:
            caller.kind === "panel"
              ? this.grants.entryOf(caller.panel, row, this.rowsForPanels())?.why
              : reason,
          ...(standing !== undefined ? { standing } : {}),
          ...(mode ? { mode } : {}),
        },
        this.options.asks,
        replaces,
      );
    const yes = "goes" in covered && replaces === undefined ? covered.goes : undefined;
    const runs = yes !== undefined;
    const placed =
      replaces === undefined && "screen" in covered && covered.screen && caller.kind === "task"
        ? await this.insideJob(caller.taskId, row, view.name, spec, parsed, reason)
        : undefined;
    if (!runs && !placed) {
      const named = await this.consent.scopeWords(caller, row, spec, parsed);
      if ("refused" in named)
        return audit(this.redacted(named.refused), checked, "none", "refused");
      // The place answers in its own time, in which the action may have changed.
      if (named.words !== undefined && !sameAction(this.rows(), checked, parsed))
        return audit(actionChanged(view.name, spec.name), checked, "none", "refused");
      return audit(asks(named.words), checked, "none", "asked");
    }
    const at = placed ?? { row, view, spec };
    const { answer: ended, unknown } = await this.run(
      at.row,
      at.view.name,
      at.spec.name,
      parsed,
      caller,
    );
    const { heldBack, ...answer } = ended;
    audit(answer, at, yes ?? "job", callOutcome(answer, unknown));
    if (placed && caller.kind === "task")
      this.options.jobs?.note(caller.taskId, placedLine(placed, answer, unknown));
    const line = yes && savedYesLine(yes, at, parsed, answer, unknown);
    if (line && caller.kind === "task")
      this.options.jobs?.note(caller.taskId, line, { news: true });
    if (heldBack && caller.kind === "task")
      this.options.jobs?.note(
        caller.taskId,
        said("recordNoteSendHeldBack", {
          place: at.view.name,
          call: at.spec.name,
          why: spansLeftOut(answer.text),
        }),
      );
    if (answer.confirm)
      return keepConfirm(
        {
          ...this.asked(caller, at.row, at.view.name, at.spec, parsed),
          reason:
            caller.kind === "panel"
              ? this.grants.entryOf(caller.panel, row, this.rowsForPanels())?.why
              : reason,
        },
        // No card of the app's own came before this call (INF-9048).
        { ...answer.confirm, unasked: true },
        this.options.asks,
      );
    panelRead(caller, row, view.name, action, answer.refused ? spansLeftOut(answer.text) : null);
    return caller.kind === "firstmate" && spec.effect !== "reads" && !answer.refused
      ? { ...answer, ran: spec.effect }
      : answer;
  }

  /** Where a task's kept github_write asks (`sendingRef`). */
  connectionSending(signIn: string): string | undefined {
    return sendingRef(this.rows(), signIn);
  }

  /**
   * A github_write sent on a yes in words, on the audit stream as its
   * connection's write with the approval `words` (docs/audit-stream.md).
   */
  auditWords(taskId: string, connection: string, input: unknown, outcome: CallOutcome): void {
    const row = this.find(connection);
    const spec =
      "connection" in row ? row.connection.actions.find((at) => at.name === "write") : undefined;
    const caller: IntegrationCaller = { kind: "task", taskId };
    const at = spec && "connection" in row ? { row, view: this.viewOf(row), spec } : undefined;
    if (at) this.options.audit?.(caller, callAudit(caller, at, input, "words", outcome));
  }

  /** The crew's mode on the computer a task runs on, as the one check reads it. */
  crewMode(taskId: string): ApprovalMode {
    return this.consent.mode(taskId);
  }

  /** The action gate's reviewer on a task's kept github_write, before a yes in words lets it go. */
  reviewWrite(taskId: string, call: { tool: string; input: string }): Promise<ReviewVerdict> {
    return this.consent.review(taskId, call);
  }

  /**
   * A crewmate's call a decision model placed inside a job (`screenCall`),
   * once what the captain's click would check (`sendTaken`) holds again.
   */
  private async insideJob(
    taskId: string,
    row: Row,
    name: string,
    spec: IntegrationActionSpec,
    input: unknown,
    reason: string | undefined,
  ): Promise<Placed | undefined> {
    const jobs = this.options.jobs;
    if (!jobs) return undefined;
    const host = { models: jobs.models, asks: this.options.asks, yeses: this.yeses };
    const placed = await screenCall(host, taskId, row.ref, name, spec, input, reason);
    const now = sameAction(this.rows(), { row, spec }, input);
    if (!placed || !now) return undefined;
    const view = this.viewOf(now.row);
    const caller: IntegrationCaller = { kind: "task", taskId };
    const barred = this.consent.isReader(caller) || this.fileRefusal(caller, view.name, now.spec);
    return !barred && stillHeld(host, taskId, now.row.ref, now.spec, placed.yes)
      ? { ...placed, ...now, view }
      : undefined;
  }

  /**
   * Every check a call passes before a rule decides it: the connection and
   * action it reaches (`CallReach.reached`), the input's schema and a file it
   * would save. A row asked ahead passes the same checks.
   */
  private async checked(
    caller: IntegrationCaller,
    name: string,
    action: string,
    input: unknown,
  ): Promise<(ReachedAction & { parsed: unknown }) | IntegrationAnswer> {
    const reached = await this.reach.reached(caller, name, action);
    if (!("spec" in reached)) return reached;
    const { row, view, spec } = reached;
    const inputValue = input ?? {};
    const parsed = spec.input.safeParse(inputValue);
    if (!parsed.success)
      return {
        text: `That input does not fit ${view.name}'s ${spec.name}: ${zodRefusal(parsed.error, { input: inputValue, root: "input" })}`,
        refused: "invalid",
      };
    const noFile = this.fileRefusal(caller, view.name, spec);
    if (noFile) return { text: noFile, refused: "refused" };
    return { row, view, spec, parsed: parsed.data };
  }

  /**
   * A task's crewmate asks ahead for its job's calls (INF-7339 piece 3,
   * `askAhead`): each row is checked as its call would be and nothing runs.
   */
  private ahead(taskId: string, rows: unknown): Promise<AheadAnswer> {
    const caller: IntegrationCaller = { kind: "task", taskId };
    return askAhead(taskId, rows, {
      reader: this.consent.isReader(caller),
      asks: this.options.asks,
      check: async (one) => {
        const checked = await this.checked(caller, one.name, one.action, one.input);
        if (!("spec" in checked)) return { refused: checked };
        const { row, view, spec, parsed } = checked;
        const instead = await this.consent.insteadOfAsking(caller, row, spec, parsed);
        if (instead.answer) return { refused: instead.answer };
        const covered = this.consent.ahead(caller, row, spec, parsed);
        if ("goes" in covered) return { covered: scopeOf(spec, parsed).words };
        // Under Ask first no yes lets a change or send go, so none is kept ahead.
        if ("once" in covered)
          return { refused: { text: AHEAD_WORDS.askFirst, refused: "refused" } };
        const named = await this.consent.scopeWords(caller, row, spec, parsed);
        if ("refused" in named) return { refused: this.redacted(named.refused) };
        const asked = this.asked(caller, row, view.name, spec, parsed, named.words);
        const onlyAnswers =
          ("onlyAnswers" in covered && covered.onlyAnswers) || instead.onlyAnswers === true;
        return { call: this.consent.withWhy(asked, { onlyAnswers }) };
      },
    });
  }

  private callerKind(caller: IntegrationCaller): "task" | "firstmate" | "reader" | "panel" {
    return this.consent.isReader(caller) ? "reader" : caller.kind;
  }

  /**
   * The captain's click on a kept ask's card: take it once - marked taken
   * before it runs - and run exactly what was kept, if the integration and
   * its action still allow it. Its answer comes back with every kept key
   * replaced, and it is never run again. `picked` is the captain's answer
   * to a place's question on a confirmation card (`IntegrationAsk.confirm`).
   */
  async sendAsk(
    taskId: string,
    askId: string,
    choice: IntegrationApprovalChoice = "once",
    picked?: string,
  ): Promise<IntegrationAskSent> {
    const taken = this.options.asks?.take(taskId, askId) ?? { refused: "nothing keeps asks here." };
    return this.sendTaken(taskId, taken, choice, picked);
  }

  /**
   * Run an ask its owner already took, once: the first mate's ask is taken
   * from its card's row in the same transaction that closes that row
   * (INF-1108). It runs as whoever asked it. A confirmation's ask runs only
   * with one of the place's own choices, which the call carries back to it;
   * a place that asks again raises a new confirmation, and this ask ran
   * nothing.
   */
  async sendTaken(
    taskId: string,
    taken: IntegrationAskTaken,
    choice: IntegrationApprovalChoice = "once",
    picked?: string,
  ): Promise<IntegrationAskSent> {
    const asks = this.options.asks;
    if ("refused" in taken)
      return { ok: false, call: "", place: "", outcome: { kind: "refused", why: taken.refused } };
    if (taken.ask.kind !== "integration") {
      const why = "it is a write where a project lives, not an integration's action";
      asks?.record(taskId, taken.ask.id, { kind: "refused", why });
      return { ok: false, call: "", place: "", outcome: { kind: "refused", why } };
    }
    const ask = taken.ask;
    const done = (outcome: WriteAskOutcome, answer?: string, told = false): IntegrationAskSent => {
      if (!told) outcome = withRan(ask, outcome);
      asks?.record(taskId, ask.id, outcome, ...(choice === "once" ? (["once"] as const) : []));
      return {
        ok: outcome.kind === "ran" || outcome.kind === "allowed",
        ask,
        call: ask.action,
        place: ask.place,
        outcome,
        ...(answer !== undefined ? { answer } : {}),
      };
    };
    if (choice === "deny")
      return done({
        kind: "refused",
        why: NOT_NOW_WHY,
        declined: true,
      });
    if (ask.ahead && choice !== "task") return done({ kind: "refused", why: AHEAD_WORDS.onlyTask });
    if (ask.confirm && choice !== "once")
      return done({
        kind: "refused",
        // i18n-exempt: words served to the crew, which stay English
        why: `${ask.place}'s question takes one answer, sent once. Nothing ran.`,
      });
    if (ask.confirm && !ask.confirm.options.some((option) => option.value === picked))
      return done({
        kind: "refused",
        // i18n-exempt: words served to the crew, which stay English
        why: `The captain picked none of ${ask.place}'s choices. Nothing ran.`,
      });
    // A reader's call never earns a grant: its card offers only Only this time.
    if (ask.by === undefined && choice !== "once" && this.options.readers?.is(taskId))
      return done({
        kind: "refused",
        why: READER_WORDS.onlyOnce,
      });
    // Nor does one asked under Ask first, whose card offers the same.
    if (ask.once && choice !== "once") return done({ kind: "refused", why: MODE_WORDS.onlyOnce });
    let row = this.rows().find((entry) => entry.connection.id === ask.integration);
    if (!row) return done({ kind: "refused", why: `${ask.place} is no longer connected` });
    const caller: IntegrationCaller =
      ask.by === "firstmate"
        ? { kind: "firstmate" }
        : ask.by === "panel" && ask.panel
          ? // The captain's click runs exactly what was kept, as the panel that asked it.
            { kind: "panel", panel: { key: ask.panel.key, title: ask.panel.title, uses: [] } }
          : { kind: "task", taskId };
    // Before the place starts, and again after, so a limit saved meanwhile holds.
    const early = this.useOn.refused(caller, row);
    if (early) return done({ kind: "refused", why: early.text });
    if (!(await this.keysReady())) return done({ kind: "refused", why: KEYS_NOT_READY_WORDS });
    try {
      await row.binding.prepare?.(row.connection.id);
    } catch (error) {
      return done({ kind: "refused", why: this.redact(String(error)) });
    }
    const clicked = row;
    row = this.rows().find((entry) => entry.connection.id === ask.integration);
    if (!row) return done({ kind: "refused", why: `${ask.place} is no longer connected` });
    // The id alone can name a connection added after this one was removed.
    if (ask.connection === undefined)
      return done({
        kind: "refused",
        why: `it was kept before the app could tell one ${ask.place} connection from another; ask again`,
      });
    if (ask.connection !== row.ref) return done({ kind: "refused", why: replacedWhy(ask.place) });
    // Before the click keeps any yes: it was given under the sign-in there as it was made.
    const ended = this.signInTurns.refused(clicked, ask.place);
    if (ended) return done({ kind: "refused", why: ended });
    const view = this.viewOf(row);
    const spec = row.connection.actions.find((entry) => entry.name === ask.action);
    if (view.paused) return done({ kind: "refused", why: `${view.name} is paused` });
    if (!spec || row.settings.off?.includes(spec.name))
      return done({ kind: "refused", why: `${view.name}'s action ${ask.action} is off` });
    const signature = ask.ahead?.signature ?? ask.signature;
    if (!signature || !signatureHolds(spec, signature))
      return done({
        kind: "refused",
        why: "The action changed since it was asked; call again with a reason.",
      });
    const parsed = spec.input.safeParse(JSON.parse(ask.input));
    if (!parsed.success)
      return done({ kind: "refused", why: `its input no longer fits ${view.name}'s ${spec.name}` });
    // Before the click keeps any yes, so a limit saved while the ask waited holds.
    const outside = this.useOn.refused(caller, row);
    if (outside) return done({ kind: "refused", why: outside.text });
    const noFile = this.fileRefusal(caller, view.name, spec);
    if (noFile) return done({ kind: "refused", why: noFile });
    // The policy may have changed while the ask waited for the captain.
    const blocked = mcpRefusal(
      this.mcpPolicy(caller),
      row.connection,
      this.names.rowName(row),
      spec,
    );
    if (blocked) return done({ kind: "refused", why: blocked });
    // A row asked ahead keeps its task yes, for the scope its input still names, and runs nothing.
    if (ask.ahead) {
      if (caller.kind !== "task" || scopeOf(spec, parsed.data).key !== ask.scope?.key)
        return done({ kind: "refused", why: AHEAD_WORDS.scopeChanged });
      const allowance = this.yeses.allowForTask(taskId, row.ref, spec, ask);
      if (!allowance) return done({ kind: "refused", why: AHEAD_WORDS.notKept });
      this.changed();
      return { ...done({ kind: "allowed" }), allowance };
    }
    // Always allow saves what its card said (`IntegrationAsk.always`), before the call runs.
    if (choice === "always" && ask.always === "none")
      return done({ kind: "refused", why: NO_LASTING_YES });
    if (choice === "always" && ask.always === "place") {
      const own = scopeOf(spec, parsed.data);
      if (lastingYes(spec, own) !== "place" || own.key !== ask.scope?.key)
        return done({ kind: "refused", why: NO_LASTING_YES });
      // The card may have named the place in words only the place could give (`scopeWords`).
      const scope = { ...own, words: ask.scope.words };
      if (!this.yeses.keepPlace(row.ref, spec, scope, ask.card ?? `integration-ask-${ask.id}`))
        return done({ kind: "refused", why: PLACE_TOO_LONG });
      this.changed();
    } else if (choice === "always") {
      this.grant(row, spec, true);
      this.options.ruleChanged?.();
    }
    // Allow for the rest of this task is kept before the call runs, as Always allow is.
    const allowance =
      choice === "task" && caller.kind === "task"
        ? this.yeses.allowForTask(taskId, row.ref, spec, ask)
        : undefined;
    if (allowance) this.changed();
    const confirmed: IntegrationConfirmed | undefined =
      ask.confirm && picked !== undefined
        ? { state: ask.confirm.state, choice: picked }
        : undefined;
    // An Always choice is kept as it leaves for the place, whatever the call then answers (INF-9048).
    if (picked !== undefined && this.keeps.keep(row.ref, ask, picked)) this.changed();
    const { answer, unknown } = await this.run(
      row,
      view.name,
      spec.name,
      parsed.data,
      row.binding.hearsClicks && caller.kind !== "panel" ? { ...caller, clicked: true } : caller,
      confirmed,
    );
    const outcome = callOutcome(answer, unknown);
    this.options.audit?.(
      caller,
      callAudit(caller, { row, view, spec }, parsed.data, takenApproval(choice), outcome),
    );
    if (answer.confirm) {
      const now = (this.options.now ?? Date.now)();
      // confirmAgain's words name what ran, for the answered ask and the new one alike.
      const sent = done(
        { kind: "refused", ...confirmAgain(this.options.asks, taskId, ask, answer.confirm, now) },
        undefined,
        true,
      );
      return allowance ? { ...sent, allowance } : sent;
    }
    const sent = unknown
      ? done({ kind: "unknown", why: answer.text })
      : answer.refused
        ? done({ kind: "refused", why: answer.text })
        : {
            ...done({ kind: "ran" }, answer.text),
            ...(keptLabelOf(row) === undefined ? {} : { dated: true as const }),
          };
    return allowance ? { ...sent, allowance } : sent;
  }

  /**
   * A key typed into an integration's row. No kind keeps one any more: a
   * sign-in keeps its key in Secrets (docs/integrations.md, "Keys"), so
   * every slot is refused and nothing is written.
   */
  setSecret(id: string, slot: string, _value: string | null): IntegrationsView {
    const row = this.byId(id);
    throw new IntegrationRefusal(`${this.viewOf(row).name} has no key named ${slot}.`);
  }

  /** Text with every key a kind holds in memory replaced, for whatever leaves the service. */
  private redact(text: string): string {
    return this.options.bindings.reduce((out, binding) => binding.redact?.(out) ?? out, text);
  }

  private redacted(answer: IntegrationAnswer): IntegrationAnswer {
    return { ...answer, text: this.redact(answer.text) };
  }

  /**
   * Run one action through its binding; its answer leaves with every kept
   * key replaced. `unknown` says it failed after the request left, so what
   * came of it is not known.
   */
  private async run(
    row: Row,
    name: string,
    action: string,
    input: unknown,
    caller: IntegrationCaller,
    confirmed?: IntegrationConfirmed,
  ): Promise<{ answer: IntegrationAnswer; unknown?: true }> {
    const redact = (text: string) => this.redact(text);
    // An unsafe data reader's answer is marked whole, its binding's refusals
    // and errors too, since a server's own words can carry a stranger's; and
    // once an answer reaches it, the reader holds something of the captain's.
    const reader = this.consent.isReader(caller);
    const served = (fenced: string): string => {
      if (!reader || caller.kind !== "task") return fenced;
      if (fenced.length > READER_INTEGRATION_ANSWER_MAX)
        return READER_WORDS.tooLong(name, action, fenced.length);
      this.options.readers?.holds(caller.taskId, name);
      return fenced;
    };
    const ownLabel = row.connection.fence ?? row.binding.fence;
    const readerLabel = ownLabel ?? READER_INTEGRATION_FENCE;
    // Only a label kept for a while is noted as read: the binding's own
    // (`IntegrationBinding.kept`) or a connection's that declares its days
    // (`IntegrationConnection.kept`); the reader's stand-in label is not.
    const keptLabel = keptLabelOf(row);
    const noted = keptLabel !== undefined;
    // The place's own words in a refusal go when an answer's do; the app's beside them stay as advice.
    const quoted = (message: string, said: string | undefined, within = (told: string) => told) => {
      if (!said || !keptLabel || !message.endsWith(said)) return redact(within(message));
      const marked = `${message.slice(0, -said.length)}${fenced(said, this.fence(keptLabel, caller))}`;
      return `${redact(within(marked))}\n${fencedListReminder(keptLabel)}`;
    };
    try {
      if (this.signInTurns.replaced(row))
        return { answer: { text: m.integrationsMcpEditChanged(), refused: "refused" } };
      // Read again here, the one door to the place, whatever let the call this far.
      const outside = this.useOn.refused(caller, row);
      if (outside) return { answer: outside };
      const called = await (confirmed
        ? row.binding.call(row.connection.id, action, input, caller, confirmed)
        : row.binding.call(row.connection.id, action, input, caller));
      // The place's question: nothing ran, and its words go to the captain
      // alone, kept in the ask until an answer read now would go.
      if (called.confirm) {
        const { message, question } = called.confirm;
        const kept = (words: string) =>
          keptLabel ? fenced(redact(words), this.fence(keptLabel, caller, false)) : redact(words);
        return {
          answer: {
            text: "",
            confirm: {
              ...called.confirm,
              message: kept(message),
              ...(question === undefined ? {} : { question: kept(question) }),
            },
          },
        };
      }
      const { file: delivered, parts, said, ...answer } = called;
      if (delivered && !answer.refused)
        answer.text = await saveDeliveredFile(this.options, row, caller, delivered);
      else if (parts && !answer.refused)
        answer.text = await answerWithMedia(this.options, row, caller, reader, parts);
      if (answer.refused && !reader)
        return { answer: { ...answer, text: quoted(answer.text, said) } };
      const text = redact(answer.text);
      const label = reader ? readerLabel : ownLabel;
      // A too-long answer is withheld, not refused: a change behind it still ran.
      const marked = label ? fencedAnswer(text, this.fence(label, caller, noted)) : text;
      return { answer: { ...answer, text: served(marked) } };
    } catch (error) {
      const unknown = error instanceof IntegrationOutcomeUnknown;
      const within = (told: string) =>
        unknown
          ? `${name}'s ${action} has an unknown outcome: ${told}
Do not repeat this call; read ${name} to check what happened first.`
          : `${name} could not do that: ${told}`;
      const message = error instanceof Error ? error.message : String(error);
      const text = reader
        ? served(fencedAnswer(redact(within(message)), this.fence(readerLabel, caller, noted)))
        : quoted(message, error instanceof PlaceError ? error.said : undefined, within);
      return {
        answer: { text, refused: "refused" },
        ...(unknown ? { unknown: true as const } : {}),
      };
    }
  }

  /**
   * Why an action that delivers a file cannot run for this caller: the
   * first mate has no folder to save into, and a task's computer may need
   * an update first. Undefined for every other action.
   */
  private fileRefusal(
    caller: IntegrationCaller,
    name: string,
    spec: IntegrationActionSpec,
  ): string | undefined {
    if (spec.delivers !== "file") return undefined;
    if (this.consent.isReader(caller)) return READER_WORDS.file(name, spec.name);
    if (caller.kind === "firstmate")
      return `Not run: ${name}'s ${spec.name} saves a file into a task's hand-over folder, so only a crewmate can call it. Start a crewmate whose brief names the call and its reason.`;
    if (caller.kind === "panel")
      return `Not run: ${name}'s ${spec.name} saves a file into a task's hand-over folder, so only a crewmate can call it.`;
    if (!this.options.files) return `Not run: ${name}'s ${spec.name} cannot save files here.`;
    const refusal = this.options.files.refusal(caller.taskId);
    return refusal ? `Not run: ${refusal}` : undefined;
  }

  /** The call a kept ask names (`AskedCall`), as this service resolved it. */
  private asked(
    caller: IntegrationCaller,
    row: Row,
    name: string,
    spec: IntegrationActionSpec,
    input: unknown,
    /** The scope's words as the place named it (`CallConsent.scopeWords`). */
    words?: string,
  ): Omit<AskedCall, "reason"> {
    const reader = this.consent.isReader(caller);
    return {
      caller,
      integration: row.connection.id,
      connection: row.ref,
      name,
      ...(row.shared && row.connection.account ? { account: row.connection.account } : {}),
      spec,
      input,
      reader,
      signature: actionSignature(spec),
      ...(reader ? {} : this.consent.offered(caller, spec, input, words)),
      now: this.options.now ?? Date.now,
    };
  }

  /** The panels saved when this build first starts, tied once (`PanelGrants.tieSaved`). */
  tieSavedPanels(panels: PanelCaller[]): void {
    this.grants.tieSaved(panels, this.rowsForPanels());
  }

  /** One panel's reach (`panelReach`, docs/integrations.md, "Panels"). */
  forPanel(panel: PanelCaller): PanelIntegrationsReach {
    return panelReach(panel, {
      rows: () => this.rowsForPanels(),
      grants: this.grants,
      rosterEntry: (row) => this.rosters.rosterEntry(row),
      show: (name) => this.show(name),
      call: (caller, name, action, input) => this.call(caller, name, action, input),
      look: (row, event, cursor, caller) =>
        this.look(row.connection.id, event, cursor, undefined, row.ref, caller),
      rowName: (row) => this.names.rowName(row),
      redact: (text) => this.redact(text),
    });
  }

  private allowed(row: Row, spec: IntegrationActionSpec, reads = this.options.store.ruleReads()) {
    return this.yeses.settingsAllow(row.ref, spec, reads) || placeAsks(reads, row, spec);
  }

  private grant(row: Row, spec: IntegrationActionSpec, allowed: boolean): IntegrationsView {
    grantRule(this.options.store, this.yeses, row, spec, allowed);
    return this.changed();
  }

  /**
   * The captain's rule now for `action` of the connection `id`, while it is
   * still the connection `ref` names; undefined once it is gone or replaced.
   */
  actionRule(id: string, ref: string | undefined, action: string): IntegrationRule | undefined {
    const row = this.rows().find((entry) => entry.connection.id === id);
    const spec = row?.connection.actions.find((entry) => entry.name === action);
    if (!row || !spec || ref === undefined || row.ref !== ref) return undefined;
    return integrationRule(this.allowed(row, spec), !row.settings.off?.includes(spec.name));
  }

  /** Captain-only action-catalog setting, separate from agents' rename/pause changes. */
  setRule(id: string, action: string, allowed: boolean, expected?: string): IntegrationsView {
    const row = this.byId(id);
    if (allowed) checkGrant(row, expected);
    const spec = row.connection.actions.find((entry) => entry.name === action);
    if (!spec) throw new IntegrationRefusal(`${this.viewOf(row).name} has no action ${action}.`);
    // Kept before the grant goes, so no reading between them finds the place asking.
    if (!allowed) chooseAsks(this.options.store, row, spec, true);
    const view = this.grant(row, spec, allowed);
    this.options.ruleChanged?.();
    return view;
  }

  /** Captain-only, like `setRule`: one press on a connection's group line (`pressGroup`). */
  setGroupRule(
    id: string,
    effect: IntegrationEffect,
    allowed: boolean,
    expected?: string,
  ): IntegrationsView {
    const row = this.byId(id);
    const press = { effect, allowed, expected, name: this.names.rowName(row) };
    pressGroup(this.options.store, this.yeses, row, press);
    const view = this.changed();
    this.options.ruleChanged?.();
    return view;
  }

  /**
   * Settings' list of saved places and open tasks' yeses (INF-7339 piece 2).
   * It answers at once; a place whose name is read meanwhile tells Settings to list again.
   */
  places(): IntegrationPlacesView {
    this.placeNames.look(this.rows());
    const directions = this.options.directionYeses?.() ?? [];
    const view = this.yeses.view(this.rows().map(yesRow), this.options.openAllowances?.() ?? []);
    return directions.length ? { ...view, directions } : view;
  }

  /** The captain's Remove on one saved place, in Settings: the next call there asks. */
  forgetPlace(id: string, action: string, scope: string): IntegrationPlacesView {
    if (this.yeses.forget(this.byId(id).ref, action, scope)) this.changed();
    return this.places();
  }

  /** What one task's crewmate reaches: every integration, under that task's rules. */
  forTask(taskId: string): TaskIntegrations {
    const caller: IntegrationCaller = { kind: "task", taskId };
    return {
      // Use on leaves out of the list every connection this task's project may not use.
      list: async () => this.roster((row) => !this.useOn.refused(caller, row)),
      show: async (name) => this.show(name, caller),
      call: (name, action, input, _signal, reason, replaces) =>
        this.call(caller, name, action, input, reason, undefined, undefined, replaces),
      ahead: (rows) => this.ahead(taskId, rows),
    };
  }

  /** An unsafe data reader's reach (`readerIntegrations`, docs/integrations.md, "A reader's integrations"). */
  forReader(taskId: string): TaskIntegrations {
    return readerIntegrations(taskId, {
      rows: () => this.rows(),
      find: (name, caller) => this.find(name, undefined, false, caller),
      useOn: this.useOn,
      consent: this.consent,
      rosterEntry: (row) => this.rosters.rosterEntry(row),
      listedAction,
      show: (name) => this.show(name),
      call: (caller, name, action, input, reason, replaces) =>
        this.call(caller, name, action, input, reason, undefined, undefined, replaces),
      ahead: (rows) => this.ahead(taskId, rows),
    });
  }

  /** Add a connection of a kind the person adds from their own words (`ConnectionAdds`). */
  add(...what: Parameters<ConnectionAdds["add"]>): ReturnType<ConnectionAdds["add"]> {
    return this.adds.add(...what);
  }

  /**
   * Sign one connection in again in the person's browser (an MCP server
   * whose sign-in ended). Its switches stay; its yeses end (`SignInTurns`).
   */
  async signInAgain(id: string): Promise<IntegrationsView> {
    const row = this.byId(id);
    if (!row.binding.signInAgain || !row.connection.signIn)
      throw new IntegrationRefusal(m.integrationsSignInNoneAgain({ name: this.viewOf(row).name }));
    const waiting = this.browserSignIn.start(this.viewOf(row).name);
    try {
      const keep = this.signInTurns.keep(row, waiting, () => this.rows());
      await row.binding.signInAgain(row.connection.id, waiting.handle, keep);
    } catch (error) {
      const ended = waiting.ended();
      if (ended) throw new IntegrationRefusal(ended);
      throw new IntegrationRefusal(error instanceof Error ? error.message : String(error));
    } finally {
      waiting.done();
    }
    const view = this.changed();
    this.options.ruleChanged?.();
    return view;
  }

  /** Open the waiting sign-in's page once more (`BrowserSignInWait.openPage`). */
  async openSignInPage(attempt?: string): Promise<IntegrationsView> {
    await this.browserSignIn.openPage(attempt);
    return this.view();
  }

  /** Sign in to a kind in the person's browser (`ConnectionAdds`). */
  signIn(...to: Parameters<ConnectionAdds["signIn"]>): ReturnType<ConnectionAdds["signIn"]> {
    return this.adds.signIn(...to);
  }

  /** Keep one account's client (`ownAccounts.ts`), then end its sign-in waiting with the old. */
  async keepClient(
    kind: IntegrationKind,
    file: string,
    target?: IntegrationSignInTarget,
  ): Promise<IntegrationsView> {
    const row = signInRow(this.rows(), kind, target)?.connection.id;
    await keepClientFile(this.options.bindings, kind, file, target);
    this.browserSignIn.cancel(signInAttempt(kind, row));
    return this.changed();
  }

  /** End the next account's waiting sign-in, then forget its client (`ownAccounts.ts`). */
  async forgetClient(kind: IntegrationKind): Promise<IntegrationsView> {
    this.browserSignIn.cancel(signInAttempt(kind));
    await forgetClient(this.options.bindings, kind);
    return this.changed();
  }

  async answerOtherAccount(
    kind: IntegrationKind,
    add: boolean,
  ): Promise<{ id?: string; view: IntegrationsView }> {
    const id = await answerOtherAccount(this.options.bindings, kind, add);
    return { ...(id ? { id } : {}), view: this.changed() };
  }

  /** End the waiting sign-in, or only the attempt named (`BrowserSignInWait.cancel`). */
  cancelSignIn(attempt?: string): void {
    this.browserSignIn.cancel(attempt);
  }

  /** Look for one of an integration's events since the cursor (`ConnectionEvents`). */
  look(...at: Parameters<ConnectionEvents["look"]>): Promise<IntegrationLook> {
    return this.events.look(...at);
  }

  /** A fresh fence for words anyone can write (`freshFence`). */
  private fence(label: string, reader: IntegrationCaller, noted = true): Fence {
    return freshFence(this.options, label, reader, noted);
  }

  /** Every label kept for a while, which the sweep and the delete reach. */
  kept(): KeptOutsideData[] {
    return keptOutsideKinds(this.options.bindings);
  }

  /**
   * The kept labels Settings names in its Data row: every kind's own, and a
   * connection's only while some connection fences under it (X's while an
   * X row is there), so nobody without X reads of X content.
   */
  keptShown(): KeptOutsideData[] {
    const fenced = new Set(this.rows().flatMap((row) => row.connection.fence ?? []));
    return keptOutsideKinds(this.options.bindings, fenced);
  }

  legacyCalls(): LegacyCalls[] {
    return [...legacyOutsideCalls(this.options.bindings, this.options.store), ...this.removedCalls];
  }

  /** True once every connection's keys are reachable (`KeysReady`). */
  private keysReady(): Promise<boolean> {
    return this.options.keysReady?.wait() ?? Promise.resolve(true);
  }

  /** Stop whatever a binding started, as the app quits. */
  async dispose(): Promise<void> {
    this.options.keysReady?.end();
    this.cancelSignIn();
    await Promise.all(this.options.bindings.map((binding) => binding.close?.()));
  }

  /** Change the command a program connection runs by (`ConnectionEdits`). */
  editRuns(id: string, runs: string, expected?: string): Promise<IntegrationsView> {
    return this.edits.editRuns(id, runs, expected);
  }

  /** Change a connection's settings (`ConnectionEdits`). */
  configure(id: string, patch: IntegrationSettingsPatch): IntegrationsView {
    return this.edits.configure(id, patch);
  }

  /**
   * Forget the connection's sign-in and its settings, and for a kind that
   * keeps words from outside, what agents read through it. The binding first
   * tells the place to forget it where it can (Google's revocation), and
   * the row goes whatever the place answered, unless the binding refuses
   * because work of the person's would be lost with it.
   */
  async remove(id: string): Promise<IntegrationsView> {
    const row = this.byId(id);
    if (row.binding.panels)
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        `${this.names.rowName(row)} is one of the captain's own panels: it leaves this list when the panel is removed or offers nothing. Pause it here, or turn its actions off.`,
      );
    // Only the removed row's kind goes: another service's words keep their days.
    const label = row.binding.kept || row.connection.kept ? keptLabelOf(row) : undefined;
    const called = this.legacyCalls().filter((calls) => calls.label === label);
    try {
      await row.binding.remove(row.connection.id);
    } catch (error) {
      if (error instanceof IntegrationRefusal) throw error;
      console.warn(
        `[integrations] ${id} could not be signed out where it lives; forgetting it here: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const all = this.options.store.read();
    if (all[id]) {
      delete all[id];
      this.options.store.write(all);
    }
    this.useOn.forget(id);
    // A connection added later under the same id is another one.
    const refs = this.options.store.connections();
    if (refs[id]) {
      delete refs[id];
      this.options.store.writeConnections(refs);
    }
    // A conversation in a turn is replaced once it pauses, so the row goes
    // without waiting for it.
    this.removedCalls.push(...called);
    if (label && this.options.deleteOutside)
      this.options
        .deleteOutside(label)
        .catch((error: unknown) =>
          console.warn(
            `[integrations] what agents read through ${id} could not be deleted: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    return this.changed();
  }

  /**
   * The person's own panels there are now: whatever was kept for the
   * connection of one since deleted goes, its Always allow included, so a
   * panel made later under the same id starts at Asks you. One that only
   * stopped offering, or that is off, keeps what it had.
   */
  ownPanels(ids: readonly string[]): void {
    const standing = new Set(ids.map(panelConnectionId));
    const gone = Object.keys(this.options.store.connections()).filter(
      (id) => isPanelConnectionId(id) && !standing.has(id),
    );
    if (gone.length === 0) return;
    const settings = this.options.store.read();
    const refs = this.options.store.connections();
    for (const id of gone) {
      this.useOn.forget(id);
      delete settings[id];
      delete refs[id];
    }
    this.options.store.write(settings);
    this.options.store.writeConnections(refs);
    this.changed();
  }

  /** Ask the place now, and show its answer as the row's health. */
  async check(id: string): Promise<IntegrationsView> {
    const row = this.byId(id);
    await row.binding.check(row.connection.id);
    return this.changed();
  }

  /** Something a row reads changed (a sign-in, its health): push the whole view. */
  changed(): IntegrationsView {
    const view = this.view();
    this.options.push?.(view);
    if (this.standing.moved()) this.options.connectionsChanged?.();
    return view;
  }

  private rows(): Row[] {
    const settings = this.options.store.read();
    const order = integrationKindSchema.options;
    const rows = [...this.options.bindings]
      .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
      .flatMap((binding) =>
        binding.connections().map((connection) => ({
          binding,
          connection,
          settings: settings[connection.id] ?? {},
          ref: "",
        })),
      );
    markShared(rows);
    this.names.repairNames(rows, settings);
    const away = reconcileRows(this.options.store, rows);
    this.yeses.prune(rows.map(yesRow), away);
    this.keeps.prune(rows.map((row) => row.ref));
    this.signInTurns.note(rows);
    return rows;
  }

  /** What a panel's names can reach: never another panel (`IntegrationBinding.panels`). */
  private rowsForPanels(): Row[] {
    return this.rows().filter((row) => !row.binding.panels);
  }

  private viewOf(row: Row, reads = this.options.store.ruleReads()): IntegrationView {
    return {
      id: row.connection.id,
      kind: row.binding.kind,
      ...(row.connection.host ? { host: row.connection.host } : {}),
      name: this.names.rowName(row),
      ...(row.settings.renamed ? { renamed: row.settings.renamed } : {}),
      account: row.connection.account,
      health: row.connection.health,
      paused: row.settings.paused === true,
      ...(row.connection.runs !== undefined ? { runs: row.connection.runs } : {}),
      ...(row.connection.runsAt ? { runsAt: row.connection.runsAt } : {}),
      ...(row.connection.canEditRuns ? { runsRevision: commandRevision(row) } : {}),
      ...connectionFacts(row.connection),
      ...(row.binding.client ? { client: row.binding.client(row.connection.id) } : {}),
      ...(row.binding.asksItself ? { asker: row.binding.asksItself.name } : {}),
      groupRules: [...(reads.groupRules()[row.ref]?.allow ?? [])],
      ...this.useOn.view(row),
      ...(row.shared ? { several: true as const } : {}),
      actions: row.connection.actions.map((spec) => {
        const enabled = !row.settings.off?.includes(spec.name);
        const kept = this.keeps.keptFor(row.ref, spec.name, reads);
        return {
          name: spec.name,
          label: spec.label,
          effect: spec.effect,
          ...(spec.destructive ? { destructive: true as const } : {}),
          enabled,
          rule: integrationRule(this.allowed(row, spec, reads), enabled),
          ...(kept ? { placeKept: { asker: kept.asker, label: kept.label, at: kept.at } } : {}),
          ...(mcpToolDenied(this.mcpPolicy(), row.connection, spec)
            ? { blocked: true as const }
            : {}),
        };
      }),
      ...(row.connection.events?.length ? { events: row.connection.events.map(eventView) } : {}),
    };
  }

  /**
   * The row a caller means (docs/integrations.md, "Names"). A connection's
   * reference reaches only that connection, and one removed or replaced is
   * refused, never looked up again as a name. Anything else is a name or an
   * id in any case, reaching a row only when exactly one answers to it.
   */
  /**
   * `pinning` sets the service-name refusal aside for a saved panel's grants
   * (`PanelGrants.tieSaved`); a `caller` keeps every refusal here to the
   * connections whose Use on lets it reach them.
   */
  private find(
    name: string,
    rows: Row[] = this.rows(),
    pinning = false,
    caller?: IntegrationCaller,
  ): Row | IntegrationAnswer {
    const wanted = name.trim();
    if (CONNECTION_REF.test(wanted)) {
      const row = rows.find((entry) => entry.ref === wanted);
      if (row) return row;
      return {
        text: `No integration is connection ${wanted} now: it was removed or replaced. List the integrations again and use one's connection or name.`,
        refused: "invalid",
      };
    }
    const reaches = (row: Row) => !caller || !this.useOn.refused(caller, row);
    const shared = pinning ? undefined : sharedServiceRefusal(wanted, rows, this.names, reaches);
    if (shared) return shared;
    const key = this.names.nameKey(wanted);
    const matches = rows.filter(
      (row) => row.connection.id === key || this.names.nameKey(this.names.rowName(row)) === key,
    );
    const [only, ...more] = matches;
    if (!only) return unknownName(this.names, name, rows.filter(reaches));
    const meant = matches.filter(reaches);
    // With none in reach, the caller's own Use on check refuses the first.
    if (more.length === 0 || meant.length === 0) return only;
    return {
      text: `"${wanted}" could mean ${meant.map((row) => `${this.viewOf(row).name} (connection ${row.ref})`).join(" or ")}. Use one's connection.`,
      refused: "invalid",
    };
  }

  /** The administrator's MCP limits on this caller, or the home's with no caller. */
  private mcpPolicy(caller?: IntegrationCaller): McpPolicy {
    return this.options.mcpPolicy?.(caller) ?? NO_MCP_POLICY;
  }

  private byId(id: string, rows: Row[] = this.rows()): Row {
    const row = rows.find((entry) => entry.connection.id === id);
    if (!row) throw new IntegrationRefusal(unknownName(this.names, id, this.rows()).text);
    return row;
  }
}
