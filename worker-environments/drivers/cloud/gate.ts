import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { failureOf } from "../../lib/protocol.ts";
import type { CloudDriver, Running } from "./driver.ts";
import { SOCKETS } from "./ssh.ts";

/** A caller fetches its command's streams at once; one that never does has ended. */
const UNFETCHED_MS = 30_000;
/** How long an end waits for the caller that asks for it. */
const UNASKED_MS = 60_000;

type Command = Running & { fetched: Set<string>; timer?: NodeJS.Timeout };

const decoded = (line: string) => Buffer.from(line, "base64").toString();

/** What `exec.sh` writes: the id, the number of words, each word, then each variable's name and value. */
function requestIn(body: string): { id: string; words: string[]; values: Record<string, string> } {
  const [id = "", count = "0", ...rest] = body.split("\n");
  const words = rest.slice(0, Number(count)).map(decoded);
  const values: Record<string, string> = {};
  for (let at = Number(count); at + 1 < rest.length; at += 2) {
    values[rest[at] as string] = decoded(rest[at + 1] as string);
  }
  return { id: decoded(id), words, values };
}

/**
 * Where `exec.sh` meets the process that holds the provider's key: HTTP on a
 * socket in a folder only this user can open. Each command has a token, and
 * its input, output, errors and end are one request each.
 */
export class ExecGate {
  /** The socket's path for `exec.sh`, which answers once the gate is open. */
  readonly path: string;
  readonly #folder: string;
  readonly #driver: Pick<CloudDriver, "exec">;
  readonly #unfetchedMs: number;
  readonly #commands = new Map<string, Command>();
  #server: Server | undefined;

  constructor(driver: Pick<CloudDriver, "exec">, unfetchedMs = UNFETCHED_MS) {
    this.#driver = driver;
    this.#unfetchedMs = unfetchedMs;
    this.#folder = mkdtempSync(join(process.platform === "win32" ? tmpdir() : SOCKETS, "we-gate-"));
    this.path = join(this.#folder, "gate");
  }

  async open(): Promise<void> {
    // A command's input and output stay open for as long as it runs.
    const server = createServer({ requestTimeout: 0 }, (request, response) => {
      this.#answer(request, response).catch(() => response.destroy());
    });
    this.#server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.path, resolve);
    });
  }

  async close(): Promise<void> {
    // First, while the app that quits still runs: nothing after an await is sure to.
    rmSync(this.#folder, { recursive: true, force: true });
    await Promise.all([...this.#commands.values()].map((command) => command.stop()));
    this.#server?.closeAllConnections();
    this.#server?.close();
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const [, what = "", token = ""] = (request.url ?? "").split("/");
    if (what === "exec") return void response.end(await this.#start(await text(request)));
    const command = this.#commands.get(token);
    if (!command) return void response.writeHead(404).end();
    switch (what) {
      case "in":
        // A command that ended takes no more, which its end tells.
        await pipeline(request, command.stdin).catch(() => {});
        return void response.end();
      case "out":
        return this.#give(command, what, command.stdout, response);
      case "err":
        return this.#give(command, what, command.stderr, response);
      case "stop":
        await command.stop();
        return void response.end();
      case "end":
        response.end(await endOf(command));
        this.#forget(token);
        return;
      default:
        response.writeHead(404).end();
    }
  }

  async #start(body: string): Promise<string> {
    const { id, words, values } = requestIn(body);
    let running: Running;
    try {
      running = await this.#driver.exec(id, words, values);
    } catch (error) {
      return JSON.stringify(failureOf(error));
    }
    const token = randomBytes(16).toString("hex");
    const command: Command = { ...running, fetched: new Set() };
    this.#commands.set(token, command);
    command.timer = setTimeout(() => {
      const { fetched, stdout, stderr } = command;
      if (fetched.size === 2) return;
      // An output that waits for a reader keeps its command from ending, whatever became of it at the provider.
      if (!fetched.has("out")) stdout.resume();
      if (!fetched.has("err")) stderr.resume();
      void command.stop();
    }, this.#unfetchedMs);
    command.timer.unref();
    const gone = () => setTimeout(() => this.#forget(token), UNASKED_MS).unref();
    command.ended.then(gone, gone);
    return token;
  }

  /** A caller that lets go of the output before its end has ended itself, so the command ends too. */
  async #give(command: Command, what: string, from: Readable, to: ServerResponse): Promise<void> {
    command.fetched.add(what);
    to.flushHeaders();
    await pipeline(from, to).catch(() => command.stop());
  }

  #forget(token: string): void {
    clearTimeout(this.#commands.get(token)?.timer);
    this.#commands.delete(token);
  }
}

const endOf = (command: Command) =>
  command.ended.then(String, (error: unknown) => JSON.stringify(failureOf(error)));
