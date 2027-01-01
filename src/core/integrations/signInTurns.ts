import * as m from "@shared/i18n/messages.generated";
import type { IntegrationYeses } from "../yeses/integrationYeses";
import type { BrowserSignInWait } from "./browserSignInWait";
import type { IntegrationRow } from "./connectionNames";
import { IntegrationRefusal } from "./serviceTypes";
import type { IntegrationSettingsStore } from "./store";

/**
 * Which sign-in a connection is on (docs/integrations.md, "MCP servers that
 * sign in"): signing in again keeps its reference and may be another
 * account, so each yes, and each call a yes let go, is good for the turn it
 * was given in.
 */
export class SignInTurns {
  /** How many times each connection was signed in again this run of the app, by its reference. */
  private readonly turns = new Map<string, number>();

  constructor(
    private readonly yeses: IntegrationYeses,
    private readonly store: Pick<IntegrationSettingsStore, "connections">,
  ) {}

  /** Note each row's turn as it is read. */
  note(rows: readonly IntegrationRow[]): void {
    for (const row of rows) {
      const turn = this.turns.get(row.ref);
      if (turn !== undefined) row.turn = turn;
    }
  }

  /**
   * Whether a row's connection was signed in again since the row was read:
   * a yes found or clicked then ended with the sign-in it was given under.
   */
  passed(row: IntegrationRow): boolean {
    return row.turn !== this.turns.get(row.ref);
  }

  /** Whether a row a call was let go on is no longer its connection's: its Runs was edited since, or its sign-in passed. */
  replaced(row: IntegrationRow): boolean {
    const { id, canEditRuns } = row.connection;
    return (
      (canEditRuns === true && this.store.connections()[id]?.ref !== row.ref) || this.passed(row)
    );
  }

  /** The refusal of a click on a card, with the row as the click found it; undefined while it holds. */
  refused(row: IntegrationRow, place: string): string | undefined {
    return this.passed(row)
      ? // i18n-exempt: words served to the crew, which stay English
        `${place} was signed in again as this was clicked, maybe to another account; ask again`
      : undefined;
  }

  /**
   * The step that keeps a sign in again (`IntegrationBinding.signInAgain`),
   * with `save` putting the new sign-in in the earlier one's place; `now`
   * reads the rows as they are then. Nothing comes between its parts.
   */
  keep(
    row: IntegrationRow,
    waiting: ReturnType<BrowserSignInWait["start"]>,
    now: () => readonly IntegrationRow[],
  ): (save: () => void) => void {
    return (save) => {
      // From here neither Cancel nor another sign-in ends it: it is kept.
      if (!waiting.settle()) throw new IntegrationRefusal(m.integrationsSignInCancelled());
      // Removed, or removed and added again, while the browser was open.
      if (now().find((entry) => entry.connection.id === row.connection.id)?.ref !== row.ref)
        throw new IntegrationRefusal(m.integrationsMcpEditChanged());
      // The yeses first: were the save refused, asking again is the safe side.
      this.yeses.endAll(row.ref);
      this.turns.set(row.ref, (this.turns.get(row.ref) ?? 0) + 1);
      save();
    };
  }
}
