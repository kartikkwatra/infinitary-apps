import {
  INTEGRATION_KIND_NAMES,
  INTEGRATION_NOTICES,
  type IntegrationAppChoice,
  type IntegrationKind,
  type IntegrationSignInConsent,
  type IntegrationSignInTarget,
  type IntegrationsView,
  type IntegrationView,
  integrationIdSchema,
  integrationNoticeRefusal,
} from "@shared/integrations";
import type { IntegrationKeyGiven } from "./binding";
import type { BrowserSignInWait } from "./browserSignInWait";
import type { IntegrationConnectionNames, IntegrationRow as Row } from "./connectionNames";
import { assertNameFree } from "./nameRefusals";
import { signInAttempt, signInRow } from "./ownAccounts";
import { IntegrationRefusal, type IntegrationsServiceOptions } from "./serviceTypes";

/** What an addition reads of the integrations service, which owns the rows. */
export type ConnectionAddsHost = {
  rows: () => Row[];
  viewOf: (row: Row) => IntegrationView;
  changed: () => IntegrationsView;
};

/**
 * How a connection is added: from the person's own words (an MCP server), or
 * by signing in to a kind in their browser. Its name is held until it ends,
 * so nothing that overlaps it takes the same one.
 */
export class ConnectionAdds {
  constructor(
    private readonly options: Pick<IntegrationsServiceOptions, "bindings">,
    private readonly names: IntegrationConnectionNames,
    private readonly browserSignIn: BrowserSignInWait,
    private readonly host: ConnectionAddsHost,
  ) {}

  /**
   * Add a connection of a kind the person adds from their own words (an
   * MCP server): the binding connects, and the new row shows what it found.
   */
  async add(
    kind: IntegrationKind,
    /** A kind whose rows take automatic names (Discord's) is added with none. */
    input: { name?: string } & Record<string, unknown>,
    signIn = false,
    /** The window's id for the sign-in this addition may wait on. */
    attempt?: string,
    /** The app the person registered there, or another row's kept one, for a sign-in that registers none itself. */
    app?: IntegrationAppChoice,
    /** A kept secret handed to the program as it is added (`KeyHandOver`). */
    key?: IntegrationKeyGiven,
  ) {
    const binding = this.options.bindings.find((entry) => entry.kind === kind);
    if (!binding?.add)
      throw new IntegrationRefusal(
        `${INTEGRATION_KIND_NAMES[kind]} is connected by signing in, not added from a form.`,
      );
    // The name and the id are held before the place is asked, so an addition
    // or a sign-in that overlaps this one cannot take either (INF-948).
    const by = Symbol(kind);
    if (input.name !== undefined) {
      assertNameFree(this.names, input.name);
      this.names.claim(input.name, kind, by);
    }
    // Only Settings' own form signs in, in the person's browser; the first
    // mate's addition of a server that asks for one is refused with words.
    const waiting = signIn
      ? this.browserSignIn.start(input.name ?? INTEGRATION_KIND_NAMES[kind], attempt)
      : undefined;
    let id: string;
    try {
      id = await binding.add(
        input,
        (candidate) => {
          if (this.names.holder(candidate) || !integrationIdSchema.safeParse(candidate).success)
            return false;
          this.names.claim(candidate, kind, by);
          return true;
        },
        waiting && app ? { ...waiting.handle, app } : waiting?.handle,
        key,
      );
    } catch (error) {
      const ended = waiting?.ended();
      if (ended) throw new IntegrationRefusal(ended);
      throw new IntegrationRefusal(error instanceof Error ? error.message : String(error));
    } finally {
      this.names.release(by);
      waiting?.done();
    }
    return { id, view: this.host.changed() };
  }

  /**
   * Sign in to a kind that signs in in the person's browser (Google): the
   * binding opens the page and waits for it to come back, and the new row
   * shows who it is. A second sign-in ends the first, and so does
   * `cancelSignIn`; an ended one throws words. A kind with a notice
   * (`INTEGRATION_NOTICES`, INF-949) signs in only with the person's accept
   * of it: without one, nothing opens, nothing waiting ends, and nothing is
   * asked of the kind.
   */
  async signIn(
    kind: IntegrationKind,
    consent?: IntegrationSignInConsent,
    target?: IntegrationSignInTarget,
  ): Promise<{ id: string; view: IntegrationsView }> {
    const binding = this.options.bindings.find((entry) => entry.kind === kind);
    if (!binding?.signIn)
      throw new IntegrationRefusal(
        `${INTEGRATION_KIND_NAMES[kind]} is not signed in to from here in this version of the app.`,
      );
    if (INTEGRATION_NOTICES[kind] && consent?.noticeAccepted !== true)
      throw new IntegrationRefusal(integrationNoticeRefusal(INTEGRATION_KIND_NAMES[kind]));
    // Two rows never share a name: the row keeps its name, or a new one takes
    // its kind's, so another row under that name stops the sign-in before the
    // browser opens and before any key is kept.
    const kindName = INTEGRATION_KIND_NAMES[kind];
    const own = signInRow(this.host.rows(), kind, target);
    const name = own ? this.host.viewOf(own).name : kindName;
    const holder = this.names.holder(name, { kind });
    if (holder && "row" in holder) {
      const held = INTEGRATION_KIND_NAMES[holder.row.binding.kind];
      throw new IntegrationRefusal(
        `The ${held} named ${this.host.viewOf(holder.row).name} already uses that name, so ${kindName} cannot be added beside it. Remove that ${held} in Settings → Integrations, or ask your first mate to rename it, then sign in to ${kindName} again.`,
      );
    }
    if (holder)
      throw new IntegrationRefusal(
        "claim" in holder
          ? `An integration named ${name} is being added, so ${kindName} cannot be added beside it until that ends. Then sign in to ${kindName} again.`
          : "app" in holder
            ? `${name} names the app's own ${holder.app} events, so ${kindName} cannot be added under it.`
            : `${name} belongs to your ${holder.reserved} connection, so ${kindName} cannot be added under it.`,
      );
    const waiting = this.browserSignIn.start(name, signInAttempt(kind, own?.connection.id));
    // The name is held while the browser is open; a sign-in this one ends lets go of its own.
    const by = Symbol(kind);
    this.names.claim(name, kind, by);
    // Aborted last, after the view that holds the new sign-in was pushed.
    const over = new AbortController();
    try {
      const id = await binding.signIn(waiting.handle.signal, waiting.settle, over.signal, target);
      return { id, view: this.host.changed() };
    } catch (error) {
      const ended = waiting.ended();
      if (ended) throw new IntegrationRefusal(ended);
      throw new IntegrationRefusal(error instanceof Error ? error.message : String(error));
    } finally {
      this.names.release(by);
      waiting.done();
      over.abort();
    }
  }
}
