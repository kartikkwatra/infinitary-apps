import { constants as cryptoConstants } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { Server as NetServer, Socket } from "node:net";
import { extname, join } from "node:path";
import { type Duplex, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { promisify } from "node:util";
import { brotliDecompress } from "node:zlib";
import { BROWSER_FRAME_PATH } from "@shared/browserFrames";
import {
  BROWSER_PUSH_SHOWN_PATH,
  BROWSER_PUSH_WORKER_PATH,
  type BrowserPushShown,
  browserPushShownSchema,
} from "@shared/browserPush";
import {
  BROWSER_CHALLENGE_PATH,
  BROWSER_DOOR_PORT,
  BROWSER_LINK_PATH,
  BROWSER_PAIR_PATH,
  BROWSER_UPGRADE_QUERY,
  type BrowserId,
  type BrowserPageFacts,
  browserPairRequestSchema,
  loopbackOrigin,
  tailnetOrigin,
  tailscaleOrigin,
} from "@shared/browsers";
import { CONNECTION_PATH, PAIR_BODY_MAX_BYTES } from "@shared/connection";
import type { BrowserPairing } from "../browsers/browserPairing";
import type { TailnetDoor } from "../browsers/builtInTailscale";
import type { DoorCertificate } from "../browsers/tailscaleApp";
import {
  admitBrowser,
  Challenges,
  type DoorOrigin,
  originIsOwn,
  ownOriginOf,
} from "./browserAdmission";
import {
  BROWSER_COPY_LIST,
  BROWSER_COPY_PATH,
  type BrowserCopy,
  browserCopySchema,
  sha256,
  takesBrotli,
} from "./browserCopy";
import { browserPage, filesOf, type PageEntry, pageEntryOf } from "./browserPage";
import { type DoorFile, DoorFiles, pieces } from "./doorFiles";
import { listenPastStarts } from "./listenPastStarts";
import { TailnetListener } from "./tailnetListener";

/** What the door makes its page from: what the window's build loads, the copy it is in, and what each file weighs. */
type PageBuild = { entry: PageEntry; copy: BrowserCopy; sizes: BrowserPageFacts["files"] };

/**
 * The browser door (docs/browser-door.md): a listener beside the device door
 * that serves the window's web build to a browser the captain paired, and
 * that browser's connection, which it hands to the connection as a view.
 *
 * It listens only while a browser is paired or a link is open, on one fixed
 * port: plain http on this computer's loopback, which browsers treat as a
 * secure origin at `localhost`, and https at the computer's Tailscale name on
 * the Tailscale app's address, with that app's certificate. The built-in
 * Tailscale device passes it that device's own port 443 (`TailnetListener`),
 * answered by the same handlers under the same rules, and so does Tailscale's
 * Funnel for any device, while the person lets one. Never on a wildcard, a
 * public or another private address, where no browser could reach a secure
 * origin.
 *
 * Every request must name the door's own Host, so a name that resolves to
 * this computer opens nothing (DNS rebinding); every change it answers - a
 * challenge, a pairing, an upgrade - must carry the door's own Origin, so no
 * other page reaches it. The device door keeps refusing every Origin.
 */

export type BrowserDoorFiles = {
  /**
   * The window's build (`out/renderer`): what the page names comes from its `index.html`, and the
   * files the copy does not pack, such as typefaces, are served from it.
   */
  renderer: string;
  /** The web bridge's build (`out/web`): the worker, and the manifest and icons under `/web/`. */
  web: string;
  /** The packed copy of both (`out/browser`), which the page loads and a browser keeps (`browserCopy.ts`). */
  copy: string;
};

export type BrowserDoorOptions = {
  browsers: Pick<BrowserPairing, "any" | "keyOf" | "claim" | "subscribe">;
  files: () => BrowserDoorFiles | null;
  /** Hands an admitted upgrade to the connection, which makes it a view of the first mate. */
  accept: (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    browser: { id: BrowserId; origin: string },
  ) => void;
  /** Whether the organization's policy allows other computers' windows, which a browser is, here or over Tailscale. */
  allows: () => boolean;
  /** The Tailscale address and certificate to serve, while both are ready. */
  tailscale: () => { addresses: readonly string[]; certificate: DoorCertificate } | null;
  /** The built-in Tailscale device's port and certificate, while both are ready; absent, no such device. */
  tailnet?: () => TailnetDoor | null;
  /** The way any device on the internet reaches the door, while the person lets one; absent, none ever does. */
  anyDevice?: () => TailnetDoor | null;
  /** Said each time the door has followed and what it serves is not what it served before. */
  onServed?: () => void;
  /** What the page says this home's build speaks, for the bridge's hello. */
  facts: () => Pick<
    BrowserPageFacts,
    "protocolVersion" | "appVersion" | "changes" | "laterChanges"
  >;
  /**
   * The answer to a path under `/frame/` at the door's origin, or null for a
   * key no paired browser holds (docs/browser-door.md, "Frames"); absent, the
   * door serves no frames.
   */
  frames?: (
    path: string,
    origin: string,
    details: { method: string; range: string | null },
  ) => Promise<Response | null>;
  /** A paired browser says it showed a card's notification; false for one the computer did not send it. */
  shown?: (shown: BrowserPushShown) => boolean;
  port?: number;
  /** How long the door waits before it asks again a built-in device that refused or ended its listen. */
  tailnetRetryMs?: number;
  /** How long a caller may take nothing of its answer before the door ends the connection. */
  unreadMs?: number;
  onProblem?: (text: string) => void;
  now?: () => number;
};

/** Connections held from the way open to any device, so a flood there cannot take this computer's sockets. */
export const ANY_DEVICE_SOCKETS_MAX = 256;
/** Requests one connection may have unanswered; a browser sends its next only after an answer. */
export const UNANSWERED_MAX = 4;
const UNREAD_MS = 30_000;

/** The loopback addresses `localhost` may name: a browser may try either. */
const LOOPBACK = ["127.0.0.1", "::1"] as const;

// i18n-exempt: HTTP header values and status lines, which no person reads
const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".onnx": "application/octet-stream",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

/** A name under `/app/` never means other bytes, so a browser keeps what it got. */
// i18n-exempt: HTTP header values and status lines, which no person reads
const KEPT = "max-age=31536000, immutable";

const unpack = promisify(brotliDecompress);

/** Headers on every answer: nothing sniffed, no referrer, nothing read across origins, and no framing by another page. */
const ALWAYS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  // A page open to any device is still nobody's to find by searching.
  "X-Robots-Tag": "noindex",
} as const;

/** One listener, with the sockets it took, which closing it ends: an upgraded socket would hold `close` open. */
type Listening = { address: string; server: NetServer; secure: boolean; sockets: Set<Socket> };

export type BrowserDoor = {
  /** The origins the door serves now: loopback's, and the Tailscale name's while it is served. */
  origins(): DoorOrigin[];
  /** Where it listens now, as `host:port`; empty while it is closed. */
  listening(): string[];
  /**
   * Whether a browser at `address` reaches this door and nothing else: it
   * listens there, or, for ::1, this computer has no IPv6 loopback, so no
   * other program can listen there either.
   */
  serves(address: string): boolean;
  /** Whether the built-in Tailscale device passes `name`'s connections to the door now. */
  servesName(name: string): boolean;
  /** Whether any device on the internet reaches the door at `name` now. */
  servesAnyDevice(name: string): boolean;
  /** Follows the pairing, the policy and Tailscale again: opens, moves or closes listeners. */
  reconcile(): Promise<void>;
  /** The same for the way open to any device alone, which can take Tailscale seconds, so `reconcile` never waits for it. */
  followAnyDevice(): Promise<void>;
  close(): Promise<void>;
};

export function startBrowserDoor(options: BrowserDoorOptions): BrowserDoor {
  const port = options.port ?? BROWSER_DOOR_PORT;
  const onProblem = options.onProblem ?? ((text) => console.warn(`[browser door] ${text}`));
  const challenges = new Challenges(options.now);
  let listeners: Listening[] = [];
  let servedCert: string | null = null;
  let tailscaleName: string | null = null;
  let closed = false;
  let tail = Promise.resolve();
  let built: { copy: string; read: Promise<PageBuild> } | null = null;

  const origins = (): DoorOrigin[] => {
    const here = loopbackOrigin(port);
    const own: DoorOrigin[] = [{ origin: here, host: `localhost:${port}` }];
    if (tailscaleName && listeners.some((each) => each.secure))
      own.push({ origin: tailscaleOrigin(tailscaleName, port), host: `${tailscaleName}:${port}` });
    const tailnetName = tailnet.name();
    if (tailnetName) own.push({ origin: tailnetOrigin(tailnetName), host: tailnetName });
    const anyName = anyDevice.name();
    if (anyName && anyName !== tailnetName)
      own.push({ origin: tailnetOrigin(anyName), host: anyName });
    return own;
  };

  /** An answer's head; from here on a caller who takes nothing for a while is cut off. */
  const begin = (response: ServerResponse, status: number, headers: Record<string, string>) =>
    response
      .setTimeout(options.unreadMs ?? UNREAD_MS)
      .writeHead(status, { ...ALWAYS, "Cache-Control": "no-store", ...headers });
  const send = (
    response: ServerResponse,
    status: number,
    body: string,
    headers: Record<string, string> = {},
  ) => {
    begin(response, status, headers).end(body);
  };
  const json = (response: ServerResponse, status: number, body: unknown) =>
    send(response, status, JSON.stringify(body), { "Content-Type": "application/json" });

  const readJson = (request: IncomingMessage): Promise<unknown> =>
    new Promise((done, fail) => {
      const parts: Buffer[] = [];
      let size = 0;
      request.on("data", (part: Buffer) => {
        size += part.length;
        if (size > PAIR_BODY_MAX_BYTES) {
          fail(new Error("too large"));
          request.destroy();
        } else parts.push(part);
      });
      request.on("end", () => {
        try {
          done(JSON.parse(Buffer.concat(parts).toString("utf8")));
        } catch (error) {
          fail(error);
        }
      });
      request.on("error", fail);
    });

  const build = new DoorFiles();
  const sendFile = async (
    response: ServerResponse,
    path: string,
    file: DoorFile,
    headers: Record<string, string>,
  ) => {
    try {
      begin(response, 200, {
        "Content-Type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
        "Content-Length": String(file.bytes.length),
        ...headers,
      });
      if (response.req.method === "HEAD") response.end();
      else await pipeline(Readable.from(pieces(file.bytes)), response);
    } catch {
      // The caller went away or stopped reading: its connection has ended.
    } finally {
      file.done();
    }
  };

  /**
   * How much each file weighs in the page's count: its bytes in the copy, for
   * a browser that gets it unpacked too, since only their shares are shown.
   * A file the build lacks is left out, so nothing waits for it.
   */
  const sizesOf = async (files: BrowserDoorFiles, copy: BrowserCopy, paths: string[]) => {
    const sized = await Promise.all(
      paths.map(async (path) => {
        const name = path.slice(1);
        const listed = Object.hasOwn(copy.files, name) ? copy.files[name] : undefined;
        if (!listed) return [];
        const at = listed.packed ? join(files.copy, `${name}.br`) : join(files.renderer, name);
        return stat(at).then(
          ({ size }) => (size > 0 ? [{ path, bytes: size }] : []),
          () => [],
        );
      }),
    );
    return sized.flat();
  };

  /** What the page loads and the copy it loads it from, read once from this run's own build. */
  const buildOf = (files: BrowserDoorFiles) => {
    if (built?.copy === files.copy) return built.read;
    const read = Promise.all([
      readFile(join(files.renderer, "index.html"), "utf8"),
      readFile(join(files.copy, BROWSER_COPY_LIST), "utf8"),
    ]).then(async ([html, list]) => {
      const entry = pageEntryOf(html);
      const copy = browserCopySchema.parse(JSON.parse(list));
      return { entry, copy, sizes: await sizesOf(files, copy, filesOf(entry)) };
    });
    const reading = { copy: files.copy, read };
    built = reading;
    // A build that could not be read is asked for again.
    read.catch(() => {
      if (built === reading) built = null;
    });
    return read;
  };

  /**
   * A file of the copy, for the browser to keep; null for a name this build
   * does not hold. An update may replace the files while this run goes on,
   * so bytes other than the ones the name was made from are never served
   * under it.
   */
  const keptFile = async (
    files: BrowserDoorFiles,
    path: string,
    brotli: boolean,
  ): Promise<{ file: DoorFile; headers: Record<string, string> } | null> => {
    const copy = await buildOf(files).then(
      (read) => read.copy,
      () => null,
    );
    const base = `${BROWSER_COPY_PATH}${copy?.id}/`;
    const name = path.slice(base.length);
    if (!copy || !path.startsWith(base) || !Object.hasOwn(copy.files, name)) return null;
    const listed = copy.files[name];
    if (!listed) return null;
    const unpacks = listed.packed && !brotli;
    const file = await build.open(
      listed.packed ? files.copy : files.renderer,
      listed.packed ? `${name}.br` : name,
      {
        name: `${listed.sha256}${unpacks ? " unpacked" : ""}`,
        make: async (stored) => {
          if (sha256(stored) !== listed.sha256) return null;
          return unpacks ? await unpack(stored) : stored;
        },
      },
    );
    if (!file) return null;
    const headers = { "Cache-Control": KEPT };
    if (!listed.packed) return { file, headers };
    // i18n-exempt: HTTP header values and status lines, which no person reads
    const varied = { ...headers, Vary: "Accept-Encoding" };
    return { file, headers: brotli ? { ...varied, "Content-Encoding": "br" } : varied };
  };

  const page = async (response: ServerResponse, own: DoorOrigin) => {
    const files = options.files();
    if (!files) return send(response, 503, "");
    let read: PageBuild;
    try {
      read = await buildOf(files);
    } catch (error) {
      // i18n-exempt: the home's log line, which only a developer reads
      onProblem(`the window's page could not be read: ${(error as Error).message}`);
      return send(response, 503, "");
    }
    const made = browserPage(read.entry, `${BROWSER_COPY_PATH}${read.copy.id}`, own.origin, {
      ...options.facts(),
      files: read.sizes,
    });
    send(response, 200, made.html, {
      // i18n-exempt: HTTP header values and status lines, which no person reads
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": made.csp,
      "X-Frame-Options": "DENY",
    });
  };

  /** A frame's document, module, picture or font, streamed as the home's frame hosts answer it. */
  const frame = (
    asked: IncomingMessage,
    response: ServerResponse,
    path: string,
    origin: string,
  ) => {
    if (asked.method !== "GET" && asked.method !== "HEAD") return send(response, 405, "");
    if (!options.frames) return send(response, 404, "");
    const details = { method: asked.method, range: asked.headers.range ?? null };
    options
      .frames(path, origin, details)
      .then(async (answer) => {
        if (!answer) return send(response, 404, "");
        const headers: Record<string, string> = {};
        answer.headers.forEach((value, name) => {
          headers[name] = value;
        });
        // Every frame answer is read by the frames' opaque origin, never framed by another page.
        // Not `begin`: a paused sound or video takes nothing for minutes, and only a paired
        // browser's key gets a frame.
        response.writeHead(answer.status, {
          ...ALWAYS,
          "Cross-Origin-Resource-Policy": "cross-origin",
          "Cache-Control": "no-store",
          ...headers,
        });
        if (asked.method === "HEAD" || !answer.body || response.destroyed) {
          response.end();
          // An unread body holds its file open until it is cancelled.
          return void (await answer.body?.cancel());
        }
        await pipeline(Readable.fromWeb(answer.body as ReadableStream), response);
      })
      .catch((error: NodeJS.ErrnoException) => {
        // The caller went away, which is no fault of the frame's.
        if (error.code === "ERR_STREAM_PREMATURE_CLOSE") return;
        // i18n-exempt: the home's log line, which only a developer reads
        onProblem(`a frame could not be answered: ${error.message}`);
        if (!response.headersSent) send(response, 500, "");
        else response.destroy();
      });
  };

  const unanswered = new WeakMap<Socket, number>();
  /** Answers a connection's requests one at a time, so what waits behind an unread answer holds nothing. */
  const request = (asked: IncomingMessage, response: ServerResponse) => {
    const { socket } = asked;
    const waiting = (unanswered.get(socket) ?? 0) + 1;
    if (waiting > UNANSWERED_MAX) return void socket.destroy();
    unanswered.set(socket, waiting);
    response.once("close", () => unanswered.set(socket, (unanswered.get(socket) ?? 1) - 1));
    // Node gives an answer its socket at its turn.
    if (response.socket) answer(asked, response);
    else response.once("socket", () => answer(asked, response));
  };

  const answer = (asked: IncomingMessage, response: ServerResponse) => {
    const seen = { url: asked.url, host: asked.headers.host, origin: asked.headers.origin };
    const own = ownOriginOf(seen, origins());
    // A Host not the door's own is a name pointed at this computer: nothing answers it.
    if (!own) return send(response, 421, "");
    let path: string;
    try {
      path = new URL(asked.url ?? "/", own.origin).pathname;
    } catch {
      return send(response, 400, "");
    }
    // A frame has no origin of its own, so what it loads says `null`; any other page's is refused.
    if (
      path.startsWith(BROWSER_FRAME_PATH) &&
      (seen.origin === "null" || seen.origin === undefined || originIsOwn(seen, own))
    )
      return frame(asked, response, path, own.origin);
    if (seen.origin !== undefined && !originIsOwn(seen, own)) return send(response, 403, "");
    if (path === BROWSER_CHALLENGE_PATH || path === BROWSER_PAIR_PATH) {
      // A change: only the door's own page asks it, so it always says where it runs.
      if (!originIsOwn(seen, own)) return send(response, 403, "");
      if (asked.method !== "POST") return send(response, 405, "");
      if (path === BROWSER_CHALLENGE_PATH) {
        // A page that names a browser the home no longer holds hears so here,
        // since a refused upgrade reads in a browser only as a dropped socket.
        const named = new URL(asked.url ?? "/", own.origin).searchParams.get(
          BROWSER_UPGRADE_QUERY.browser,
        );
        if (named !== null && !options.browsers.keyOf(named))
          return json(response, 404, { refused: "not-paired" });
        return json(response, 200, { nonce: challenges.give(own.origin) });
      }
      if (!String(asked.headers["content-type"] ?? "").startsWith("application/json"))
        return send(response, 415, "");
      void readJson(asked).then(
        (body) => {
          const parsed = browserPairRequestSchema.safeParse(body);
          if (!parsed.success) return json(response, 400, { refused: "malformed" });
          const claim = options.browsers.claim(parsed.data);
          if (claim.ok) return json(response, 201, { browserId: claim.browserId });
          const status =
            claim.refused === "malformed"
              ? 400
              : claim.refused === "paired"
                ? 409
                : claim.refused === "unknown"
                  ? 401
                  : 410;
          return json(response, status, { refused: claim.refused });
        },
        () => json(response, 400, { refused: "malformed" }),
      );
      return;
    }
    if (path === BROWSER_PUSH_SHOWN_PATH) {
      // Said by the worker or the page alone, and taken only with the push's own receipt.
      if (!originIsOwn(seen, own)) return send(response, 403, "");
      if (asked.method !== "POST") return send(response, 405, "");
      if (!String(asked.headers["content-type"] ?? "").startsWith("application/json"))
        return send(response, 415, "");
      void readJson(asked).then(
        (body) => {
          const said = browserPushShownSchema.safeParse(body);
          if (!said.success) return send(response, 400, "");
          return send(response, options.shown?.(said.data) ? 204 : 404, "");
        },
        () => send(response, 400, ""),
      );
      return;
    }
    if (path === CONNECTION_PATH) return send(response, 426, "");
    if (asked.method !== "GET" && asked.method !== "HEAD") return send(response, 405, "");
    if (path === "/" || path === "/index.html" || path === BROWSER_LINK_PATH)
      return void page(response, own).catch((error: unknown) => {
        // i18n-exempt: the home's log line, which only a developer reads
        onProblem(`the window's page could not be answered: ${(error as Error).message}`);
        if (!response.headersSent) send(response, 500, "");
      });
    const files = options.files();
    const answerWith = (file: DoorFile | null, headers: Record<string, string> = {}) =>
      file ? sendFile(response, path, file, headers) : send(response, 404, "");
    const reading = async () => {
      if (!files) return answerWith(null);
      if (path === BROWSER_PUSH_WORKER_PATH)
        return answerWith(await build.open(files.web, "notifications.js"));
      if (path.startsWith("/web/"))
        return answerWith(await build.open(files.web, path.slice("/web/".length)));
      if (!path.startsWith(BROWSER_COPY_PATH))
        return answerWith(await build.open(files.renderer, path.slice(1)));
      const brotli = takesBrotli(String(asked.headers["accept-encoding"] ?? ""));
      const kept = await keptFile(files, path, brotli);
      if (kept) return answerWith(kept.file, kept.headers);
      // A tab opened before an update asks under the copy it came with: a file this build still
      // has by that name, such as a typeface, answers it once and is not kept. Only the assets:
      // the built pages carry none of the headers the door's own page does.
      const asset = path.slice(BROWSER_COPY_PATH.length).match(/^[^/]+\/assets\/(.+)$/)?.[1];
      return answerWith(asset ? await build.open(join(files.renderer, "assets"), asset) : null);
    };
    void reading().catch((error: unknown) => {
      // i18n-exempt: the home's log line, which only a developer reads
      onProblem(`a file of the page could not be answered: ${(error as Error).message}`);
      if (!response.headersSent) send(response, 500, "");
      else response.destroy();
    });
  };

  const upgrade = (asked: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => {});
    const admitted = admitBrowser(
      { url: asked.url, host: asked.headers.host, origin: asked.headers.origin },
      { origins: origins(), challenges, keyOf: (id) => options.browsers.keyOf(id) },
    );
    if (!admitted.ok) {
      // i18n-exempt: HTTP header values and status lines, which no person reads
      const words = { 401: "401 Unauthorized", 403: "403 Forbidden", 404: "404 Not Found" }[
        admitted.status
      ];
      // i18n-exempt: HTTP header values and status lines, which no person reads
      socket.end(`HTTP/1.1 ${words}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    options.accept(asked, socket, head, { id: admitted.browserId, origin: admitted.origin });
  };

  /** Addresses this computer does not have, which the last follow could not listen at. */
  const absent = new Set<string>();
  /** One server for every way in, so a browser meets the same answers whichever it takes. */
  const serverFor = (certificate: DoorCertificate | null) => {
    const limits = { headersTimeout: 10_000, requestTimeout: 10_000 };
    const server = certificate
      ? createHttpsServer(
          {
            key: certificate.key,
            cert: certificate.cert,
            minVersion: "TLSv1.3",
            secureOptions: cryptoConstants.SSL_OP_NO_TICKET,
            handshakeTimeout: 10_000,
            ...limits,
          },
          request,
        )
      : createHttpServer(limits, request);
    const sockets = new Set<Socket>();
    server.on("upgrade", upgrade);
    // On the https listener these are the raw sockets under each TLS one; ending one ends both.
    server.on("connection", (socket: Socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    return { server, sockets };
  };
  const bind = (address: string, certificate: DoorCertificate | null): Promise<Listening> =>
    new Promise((done, fail) => {
      const { server, sockets } = serverFor(certificate);
      server.once("error", fail);
      server.listen({ host: address, port, exclusive: true }, () => {
        server.off("error", fail);
        // i18n-exempt: the home's log line, which only a developer reads
        server.on("error", (error) => onProblem(`a listener failed: ${error.message}`));
        done({ address, server, secure: certificate !== null, sockets });
      });
    });

  const closeAll = async (which: Listening[]) => {
    await Promise.all(
      which.map(
        ({ server, sockets }) =>
          new Promise<void>((done) => {
            server.close(() => done());
            for (const socket of sockets) socket.destroy();
          }),
      ),
    );
  };

  const tailnet = new TailnetListener({
    serverFor,
    again: () => void reconcile(),
    onProblem,
    // i18n-exempt: the home's log line, which only a developer reads
    way: "at the built-in Tailscale device",
    ...(options.tailnetRetryMs !== undefined ? { retryMs: options.tailnetRetryMs } : {}),
  });
  const anyDevice = new TailnetListener({
    serverFor,
    again: () => void followAnyDevice(),
    onProblem,
    // i18n-exempt: the home's log line, which only a developer reads
    way: "for any device",
    maxSockets: ANY_DEVICE_SOCKETS_MAX,
    ...(options.tailnetRetryMs !== undefined ? { retryMs: options.tailnetRetryMs } : {}),
  });
  const isOpen = () => !closed && options.allows() && options.browsers.any();
  const served = () =>
    JSON.stringify([listeners.map((each) => each.address), servedCert, tailnet.name()]);

  let anyDeviceTail = Promise.resolve();
  const followAnyDevice = () => {
    const wanted = () => (isOpen() ? (options.anyDevice?.() ?? null) : null);
    anyDevice.giveUp(wanted());
    anyDeviceTail = anyDeviceTail
      .then(async () => {
        const was = anyDevice.name();
        await anyDevice.follow(wanted());
        if (anyDevice.name() !== was) options.onServed?.();
      })
      // i18n-exempt: the home's log line, which only a developer reads
      .catch((error) => onProblem(`stopped following: ${(error as Error).message}`));
    return anyDeviceTail;
  };

  const follow = async () => {
    const was = served();
    const open = isOpen();
    const tailscale = open ? options.tailscale() : null;
    const want = open
      ? [
          ...LOOPBACK.map((address) => ({ address, certificate: null })),
          ...(tailscale?.addresses ?? []).map((address) => ({
            address,
            certificate: tailscale?.certificate ?? null,
          })),
        ]
      : [];
    const cert = tailscale?.certificate.cert ?? null;
    // A new certificate is listened on anew, so every connection shows it.
    const keep = listeners.filter(
      (each) =>
        want.some((wanted) => wanted.address === each.address) &&
        (!each.secure || cert === servedCert),
    );
    // A browser that came in at an address or certificate no longer served dials again.
    const drop = listeners.filter((each) => !keep.includes(each));
    await closeAll(drop);
    listeners = keep;
    servedCert = cert;
    tailscaleName = tailscale?.certificate.name ?? null;
    absent.clear();
    for (const wanted of want) {
      if (listeners.some((each) => each.address === wanted.address)) continue;
      try {
        listeners.push(await listenPastStarts(() => bind(wanted.address, wanted.certificate)));
      } catch (error) {
        // Tried again at the next change; ::1 is absent where IPv6 is off.
        if ((error as NodeJS.ErrnoException).code === "EADDRNOTAVAIL") absent.add(wanted.address);
        // i18n-exempt: the home's log line, which only a developer reads
        else onProblem(`could not listen at ${wanted.address}: ${(error as Error).message}`);
      }
    }
    // Loopback is held whole or not at all: a program holding one loopback address could
    // serve a page at the door's own origin and pass it challenges from the other to sign.
    const loopback = (each: Listening) => (LOOPBACK as readonly string[]).includes(each.address);
    const whole = LOOPBACK.every(
      (address) => absent.has(address) || listeners.some((each) => each.address === address),
    );
    if (open && !whole) {
      await closeAll(listeners.filter(loopback));
      listeners = listeners.filter((each) => !loopback(each));
    }
    await tailnet.follow(open ? (options.tailnet?.() ?? null) : null);
    if (served() !== was) options.onServed?.();
  };

  const reconcile = () => {
    void followAnyDevice();
    tail = tail
      .then(follow)
      // i18n-exempt: the home's log line, which only a developer reads
      .catch((error) => onProblem(`stopped following: ${(error as Error).message}`));
    return tail;
  };
  const unsubscribe = options.browsers.subscribe(() => void reconcile());
  void reconcile();

  return {
    origins,
    listening: () =>
      listeners.map(({ address }) => `${address.includes(":") ? `[${address}]` : address}:${port}`),
    serves: (address) => absent.has(address) || listeners.some((each) => each.address === address),
    servesName: (name) => tailnet.name() === name,
    servesAnyDevice: (name) => anyDevice.name() === name,
    reconcile,
    followAnyDevice,
    close: async () => {
      closed = true;
      unsubscribe();
      await Promise.all([reconcile(), followAnyDevice()]);
    },
  };
}
