import type { Server as NetServer, Socket } from "node:net";
import type { TailnetDoor } from "../browsers/builtInTailscale";
import type { DoorCertificate } from "../browsers/tailscaleApp";

/**
 * How long until the door asks a device that refused or ended its listen
 * again. An ended helper is not started again by this: the ask then finds no
 * device, and the door listens once built-in Tailscale runs again.
 */
const RETRY_MS = 10_000;

export type TailnetListenerOptions = {
  /** The door's own https server for a certificate, with the sockets it holds. */
  serverFor: (certificate: DoorCertificate) => { server: NetServer; sockets: Set<Socket> };
  /** Asks the door to follow again. */
  again: () => void;
  onProblem: (text: string) => void;
  retryMs?: number;
  /** The most connections held at once; one past it is dropped as it comes. Absent, no limit. */
  maxSockets?: number;
  /** What the log calls the way in. */
  way: string;
};

type Open = {
  certificate: DoorCertificate;
  /** Closes the door's server and what it took, and refuses what still comes. */
  end: () => void;
  /** Tells the device to stop. */
  stop: () => void;
};

/**
 * The browser door at this computer's built-in Tailscale device
 * (docs/browser-door.md, "At the built-in Tailscale device"): the device
 * passes each connection to its port 443 over a private channel on this
 * computer, and the door's own server answers it as one it accepted itself.
 * A second one serves any device, while the person lets it ("Any device").
 */
export class TailnetListener {
  private held: Open | null = null;
  private opening: { cert: string; abort: AbortController } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The last refusal said, so one that repeats every few seconds is logged once. */
  private said: string | null = null;

  constructor(private readonly options: TailnetListenerOptions) {}

  /** The name the device passes connections for now. */
  name(): string | null {
    return this.held?.certificate.name ?? null;
  }

  /** Gives up an opening under way that is no longer the one wanted, so a follow waiting behind it runs at once. */
  giveUp(want: TailnetDoor | null): void {
    if (this.opening && this.opening.cert !== want?.certificate.cert) this.opening.abort.abort();
  }

  /** Opens, moves or closes the listener. The door calls it one follow at a time. */
  async follow(want: TailnetDoor | null): Promise<void> {
    clearTimeout(this.timer);
    if (this.held && this.held.certificate.cert !== want?.certificate.cert) this.drop(this.held);
    if (!want || this.held) return;
    const { server, sockets } = this.options.serverFor(want.certificate);
    // i18n-exempt: the home's log line, which only a developer reads
    server.on("error", (error) => this.say(`a listener failed: ${error.message}`));
    // The server takes its sockets from the device and never listens itself; a
    // server starts its header and request time limits only as it hears this.
    server.emit("listening");
    const { maxSockets } = this.options;
    const abort = new AbortController();
    this.opening = { cert: want.certificate.cert, abort };
    // A closed server still answers a connection handed to it, and Tailscale can hand
    // one over between being told to stop and stopping.
    let over = false;
    const end = () => {
      over = true;
      server.close();
      for (const socket of sockets) socket.destroy();
    };
    try {
      const listen = await want.listen((socket) => {
        if (over || (maxSockets !== undefined && sockets.size >= maxSockets)) socket.destroy();
        else server.emit("connection", socket);
      }, abort.signal);
      if (abort.signal.aborted) {
        listen.close();
        throw new Error("no longer wanted");
      }
      const open: Open = { certificate: want.certificate, end, stop: listen.close };
      this.held = open;
      this.said = null;
      void listen.ended.then(() => {
        // Closed by the device, not by `drop`: the door serves this name again once it can.
        if (this.held !== open) return;
        this.drop(open);
        this.retry();
      });
    } catch (error) {
      end();
      if (abort.signal.aborted) return;
      this.say(
        // i18n-exempt: the home's log line, which only a developer reads
        `could not listen ${this.options.way}: ${(error as Error).message}`,
      );
      this.retry();
    } finally {
      this.opening = null;
    }
  }

  private drop(open: Open): void {
    this.held = null;
    open.stop();
    open.end();
  }

  private retry(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(this.options.again, this.options.retryMs ?? RETRY_MS);
    this.timer.unref?.();
  }

  private say(text: string): void {
    if (this.said === text) return;
    this.said = text;
    this.options.onProblem(text);
  }
}
