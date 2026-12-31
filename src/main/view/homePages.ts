import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  type CoreInvokeChannel,
  type InvokeResponse,
  openPageSchema,
  signInEndedSchema,
  signInPageSchema,
} from "@shared/ipc";
import {
  type ReturnRefusal,
  SIGN_IN_ADDRESS_MAX,
  SIGN_IN_RETURN_HEADER_BYTES,
} from "@shared/signInAddress";
import { ReturnTooLongThere } from "./olderHomeRefusal";

type ReturnAnswer = InvokeResponse<"inf:integrations:sign-in-return">;

/** A sign-in's return this computer waits for, its listeners while it has any, and why its last return was not taken. */
type Waiting = {
  id: string;
  caught: boolean;
  refused?: ReturnRefusal | undefined;
  servers: Server[];
};

/**
 * The pages the first mate on another computer opens on this one
 * (docs/view.md, "A sign-in that returns to the first mate's computer"):
 * a page it would have opened there, and a sign-in's page whose return this
 * computer catches and hands back.
 */
export class HomePages {
  /** The sign-in there whose return this computer waits for. */
  private signInReturn: Waiting | null = null;

  constructor(
    private readonly options: {
      invoke: (channel: CoreInvokeChannel, args: unknown[]) => Promise<unknown>;
      /** Opens a page in this computer's browser; absent, no page is opened. */
      openPage?: (url: string) => Promise<void>;
      /** The one loopback address the return is caught on; absent, 127.0.0.1 and ::1. */
      returnHost?: string;
      /** The window shows another first mate, so this one's pages are not opened. */
      background: () => boolean;
      disposed: () => boolean;
      /** The return waited for changed, which the window shows. */
      changed: () => void;
    },
  ) {}

  /** The sign-in there whose return this computer waits for, whether it catches it, and why a return was refused. */
  waiting(): { id: string; caught: boolean; refused?: ReturnRefusal } | null {
    const waiting = this.signInReturn;
    if (!waiting) return null;
    const { id, caught, refused } = waiting;
    return { id, caught, ...(refused ? { refused } : {}) };
  }

  dispose(): void {
    if (this.signInReturn) stopListening(this.signInReturn);
    this.signInReturn = null;
  }

  /**
   * A page the first mate would have opened, opened here as it arrives. One
   * a welcome sent again after a drop is old news and is not opened.
   */
  openPage(payload: unknown, replayed: boolean): void {
    if (replayed || !this.options.openPage || this.options.background()) return;
    const page = openPageSchema.safeParse(payload);
    if (!page.success) return;
    void this.options.openPage(page.data.url).catch(() => {
      // The sign-in's own steps still offer its page to open by hand.
    });
  }

  /**
   * A sign-in page whose browser comes back to the other computer's loopback
   * address (docs/view.md, "A sign-in that returns to the first mate's
   * computer"): this computer listens on the same port of its own, then
   * opens the page here. What the browser brings back goes to the other
   * computer, and its answer back to the browser. When the port is taken
   * here, Settings asks for the address the browser ended on instead.
   */
  async openSignInPage(payload: unknown, replayed: boolean): Promise<void> {
    if (replayed || !this.options.openPage || this.options.disposed() || this.options.background())
      return;
    const page = signInPageSchema.safeParse(payload);
    if (!page.success) return;
    this.endSignInReturn();
    const { id, port, url } = page.data;
    const waiting: Waiting = {
      id,
      caught: false,
      servers: [],
    };
    this.signInReturn = waiting;
    const answer = (request: IncomingMessage, response: ServerResponse) => {
      if (request.method !== "GET") {
        response.writeHead(405, { connection: "close" }).end();
        return;
      }
      void this.handBack(waiting, request.url ?? "/").then(({ status, page: said }) => {
        response.writeHead(status, {
          "content-type": "text/html; charset=utf-8",
          connection: "close",
        });
        response.end(said);
      });
    };
    const { returnHost } = this.options;
    const first = await listening(answer, port, returnHost ?? "127.0.0.1");
    // A server may send the browser to `localhost` or `[::1]`, which reach ::1.
    const second = first && !returnHost ? await listening(answer, port, "::1") : null;
    const servers = [first, second].filter((server) => server !== null);
    if (this.signInReturn !== waiting) {
      for (const server of servers) server.close();
      return;
    }
    waiting.caught = first !== null;
    waiting.servers = servers;
    this.options.changed();
    void this.options.openPage(url).catch(() => {
      // The sign-in's own steps still offer its page again.
    });
  }

  /** Hands the browser's return to the other computer, answering the page it said. */
  private async handBack(
    waiting: Waiting,
    address: string,
  ): Promise<{ status: number; page: string }> {
    try {
      const answer = await this.handOver(waiting.id, address);
      if (answer.status !== 200 && isReturn(address)) {
        logTurnedAway(address, answer.status);
        this.refused(waiting, "not-taken");
      }
      return answer;
    } catch (refusal) {
      const { message } = refusal as Error;
      logNotTaken(address, message);
      const tooLong =
        refusal instanceof ReturnTooLongThere
          ? "older-there"
          : refusal instanceof ReturnTooLong && "too-long";
      this.refused(waiting, tooLong || "not-taken");
      return { status: 502, page: returnLostPage(message, !tooLong) };
    }
  }

  /** Hands over the address a person pasted in Settings, whose form says any refusal itself. */
  async paste(id: string, address: string): Promise<ReturnAnswer> {
    try {
      const answer = await this.handOver(id, address);
      if (answer.status !== 200) logTurnedAway(address, answer.status);
      return answer;
    } catch (refusal) {
      logNotTaken(address, (refusal as Error).message);
      throw refusal;
    }
  }

  /** The one way a return, caught or pasted, reaches the other computer. */
  private async handOver(id: string, given: string): Promise<ReturnAnswer> {
    // A first mate that does not list `long-sign-in-returns` takes a loopback address only over
    // http. Only the path and query are used there, so every one is sent the form all of them take.
    const address = given.replace(/^https:/i, "http:");
    if (address.length > SIGN_IN_ADDRESS_MAX) throw new ReturnTooLong();
    const answer = (await this.options.invoke("inf:integrations:sign-in-return", [
      { id, address },
    ])) as ReturnAnswer;
    const waiting = this.signInReturn;
    // Taken once: nothing else reaches the other computer through here.
    if (answer.status === 200 && waiting?.id === id) {
      stopListening(waiting);
      if (waiting.refused) {
        waiting.refused = undefined;
        // Uncaught, the window would ask for an address again until the sign-in's end arrives.
        waiting.caught = true;
        this.options.changed();
      }
    }
    return answer;
  }

  /** Why the last return was not taken, which Settings says as it asks for the address. */
  private refused(waiting: Waiting, why: ReturnRefusal): void {
    waiting.refused = why;
    waiting.caught = false;
    if (this.signInReturn === waiting) this.options.changed();
  }

  signInEnded(payload: unknown): void {
    const ended = signInEndedSchema.safeParse(payload);
    if (!ended.success || this.signInReturn?.id !== ended.data.id) return;
    this.endSignInReturn();
  }

  endSignInReturn(): void {
    const waiting = this.signInReturn;
    if (!waiting) return;
    this.signInReturn = null;
    stopListening(waiting);
    this.options.changed();
  }
}

/**
 * Never cuts a connection still being answered: a quick sign-in ends before the answer to its
 * return is back, and the browser still gets its page.
 */
function stopListening(waiting: Waiting): void {
  for (const server of waiting.servers.splice(0)) server.close();
}

/** The address holds a one-time code, so the line says only its length. */
function logTurnedAway(address: string, status: number): void {
  console.warn(
    `[view] a sign-in's return of ${address.length} characters was turned away with ${status}`,
  );
}

/** By its length alone, as `logTurnedAway` says. */
function logNotTaken(address: string, why: string): void {
  console.warn(`[view] a sign-in's return of ${address.length} characters was not taken: ${why}`);
}

/** An address over what any first mate takes (`SIGN_IN_ADDRESS_MAX`). */
class ReturnTooLong extends Error {
  constructor() {
    super(m.viewReturnTooLong({ max: formatNumber(SIGN_IN_ADDRESS_MAX) }));
  }
}

/** Whether a request carries a sign-in's answer, unlike the icon a browser asks of every page. */
function isReturn(address: string): boolean {
  const query = new URLSearchParams(address.split("?")[1]);
  return query.has("code") || query.has("error");
}

/** A listener at one loopback address, or null when the port is taken there or the address is missing. */
function listening(
  answer: (request: IncomingMessage, response: ServerResponse) => void,
  port: number,
  host: string,
): Promise<Server | null> {
  const server = createServer({ maxHeaderSize: SIGN_IN_RETURN_HEADER_BYTES }, answer);
  return new Promise((resolve) => {
    server.once("error", () => resolve(null));
    server.listen(port, host, () => resolve(server));
  });
}

/**
 * The page the browser shows when its return could not reach the first
 * mate's computer: what happened, and the way through Settings unless the
 * same address would be refused there too.
 */
function returnLostPage(why: string, pasteHelps: boolean): string {
  const words = pasteHelps
    ? `${why} If Infinitary is still waiting, copy this page's address and paste it in Settings, Integrations.`
    : why;
  const escaped = words.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>Infinitary</title><body style="font:15px system-ui;margin:3em">${escaped}</body>`;
}
