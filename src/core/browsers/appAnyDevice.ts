import { spawn } from "node:child_process";
import { createServer, type Socket } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { TAILNET_DOOR_PORT } from "@shared/browsers";
import { z } from "zod";
import { tagTailscaleCaller } from "../tailscale/callerTag";
import { AnyDeviceNotAllowed, type TailscaleListen } from "../tailscale/tailscaleService";
import { commandLineEnv, run } from "./tailscaleApp";

/**
 * The Tailscale app's own way to let any device open this computer's name
 * (docs/browser-door.md, "Any device"): `tailscale funnel` in the foreground,
 * which passes each connection as it came to a loopback port opened here and
 * ends what it opened when it ends. The person's own funnels are left as they
 * are: with port 443 already taken by one, Tailscale refuses.
 */

const ASK_TIMEOUT_MS = 5_000;
/** How long Tailscale may take to say the funnel is open. */
const OPEN_TIMEOUT_MS = 15_000;
const OPEN_POLL_MS = 250;

const allowedSchema = z.object({
  Self: z.object({
    CapMap: z.record(z.string(), z.unknown()).nullish(),
    Capabilities: z.array(z.string()).nullish(),
  }),
});

/** `tailscale funnel status --json`: what each foreground `tailscale funnel` opened. */
const funnelsSchema = z.object({
  Foreground: z
    .record(
      z.string(),
      z.object({
        TCP: z.record(z.string(), z.object({ TCPForward: z.string().optional() })).nullish(),
        AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
      }),
    )
    .nullish(),
});

/** Whether the app's network lets this computer be opened to any device: what `tailscale funnel` itself checks before it asks a person. */
async function allowed(command: string): Promise<boolean> {
  const status = JSON.parse(await run(command, ["status", "--json"], ASK_TIMEOUT_MS));
  const { CapMap, Capabilities } = allowedSchema.parse(status).Self;
  const has = new Set([...Object.keys(CapMap ?? {}), ...(Capabilities ?? [])]);
  return has.has("https") && has.has("funnel");
}

async function isOpen(command: string, name: string, forward: string): Promise<boolean> {
  try {
    const out = await run(command, ["funnel", "status", "--json"], ASK_TIMEOUT_MS);
    return Object.values(funnelsSchema.parse(JSON.parse(out)).Foreground ?? {}).some(
      (each) =>
        each.AllowFunnel?.[`${name}:${TAILNET_DOOR_PORT}`] === true &&
        each.TCP?.[String(TAILNET_DOOR_PORT)]?.TCPForward === forward,
    );
  } catch {
    return false;
  }
}

export type AppAnyDeviceOptions = {
  /** The Tailscale app's command line. */
  command: string;
  /** Infinitary's Tailscale helper, whose `hold` ends the command however Infinitary ends. */
  holder: string;
  name: string;
  accept: (socket: Socket) => void;
  signal: AbortSignal;
};

/** The last funnel's end: the app opens the port again only once the one before let it go, as when a renewed certificate opens it anew. */
let before: Promise<void> = Promise.resolve();

export async function listenThroughApp(
  options: AppAnyDeviceOptions,
): Promise<Pick<TailscaleListen, "close" | "ended">> {
  const { command, holder, name, accept, signal } = options;
  await before;
  if (!(await allowed(command)))
    // i18n-exempt: the home's log line, which only a developer reads
    throw new AnyDeviceNotAllowed("the Tailscale app's network does not allow Funnel");
  signal.throwIfAborted();
  const server = createServer((socket) => {
    // Its other end is the Tailscale app on this computer, never who called: named as
    // nobody, so nothing reads the stranger as a program of this computer's.
    tagTailscaleCaller(socket, {});
    accept(socket);
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen({ host: "127.0.0.1", port: 0 }, done);
  });
  const bound = server.address();
  if (!bound || typeof bound === "string") throw new Error("no loopback port to listen on");
  const forward = `127.0.0.1:${bound.port}`;
  const child = spawn(
    holder,
    ["hold", command, "funnel", `--tcp=${TAILNET_DOOR_PORT}`, `tcp://${forward}`],
    { stdio: ["pipe", "ignore", "pipe"], env: commandLineEnv(), windowsHide: true },
  );
  let said = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    said = `${said}${text}`.slice(-600);
  });
  child.stdin.on("error", () => {});
  let over = false;
  const ended = new Promise<void>((done) => {
    const end = () => {
      over = true;
      server.close();
      done();
    };
    child.once("error", (error) => {
      said ||= error.message;
      end();
    });
    child.once("exit", end);
  });
  before = ended;
  // The holder ends the command as its input closes. The port here closes only once it
  // has, since another program could take a port the funnel still names.
  const close = () => void child.stdin.end();
  try {
    const until = performance.now() + OPEN_TIMEOUT_MS;
    while (!(await isOpen(command, name, forward))) {
      if (over) throw new Error(said.trim() || "tailscale funnel ended");
      if (performance.now() > until) throw new Error("tailscale funnel did not open");
      await wait(OPEN_POLL_MS, undefined, { signal });
    }
    signal.throwIfAborted();
    return { close, ended };
  } catch (error) {
    close();
    await ended;
    throw error;
  }
}
