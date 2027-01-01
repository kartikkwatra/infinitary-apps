import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { type TLSSocket, connect as tlsConnect } from "node:tls";
import { brotliCompressSync, constants } from "node:zlib";
import { afterEach, expect, it } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { writeDoorBuild } from "../../../tests/helpers/doorBuild";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { BrowserPairing } from "../browsers/browserPairing";
import { createKeyIdentity } from "../devices/identity";
import { CHALLENGES_MAX, Challenges } from "./browserAdmission";
import { BROWSER_COPY_LIST, BROWSER_COPY_PATH, sha256 } from "./browserCopy";
import { ANY_DEVICE_SOCKETS_MAX, startBrowserDoor, UNANSWERED_MAX } from "./browserDoor";

/**
 * What a stranger can use up at an address open to any device
 * (docs/browser-door.md, "Any device"), from the careful review of the switch:
 * their connections, requests and unread answers stay within limits, and the
 * person's own way in goes on beside them. A caller who leaves lets go of what
 * their answer held, a frame's too. Over real sockets of one real door.
 */

const PRIVATE = "infinitary-studio.tail4f2a9c.ts.net";
const PUBLIC = "studio-mac.tail4f2a9c.ts.net";
const MB = 1024 * 1024;
/** Near the size of the largest file the window's build has. */
const FILE_BYTES = 24 * MB;
const FILE = "/assets/ort-wasm-DMmc6YqF.wasm";

const closing: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

/** One Tailscale way in: what connects to its port reaches the door as that way's own. */
async function wayIn(name: string) {
  const { key, cert } = createKeyIdentity(name);
  let take: ((socket: Socket) => void) | undefined;
  const taken: Socket[] = [];
  const server = createServer((socket) => {
    socket.on("error", () => {});
    taken.push(socket);
    if (take) take(socket);
    else socket.destroy();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closing.push(() => new Promise((done) => server.close(done)));
  const { port } = server.address() as { port: number };
  return {
    /** The door's end of each connection, oldest first. */
    taken,
    door: () => ({
      certificate: { name, key, cert, validTo: Date.now() + 90 * 24 * 60 * 60_000 },
      listen: async (accept: (socket: Socket) => void) => {
        take = accept;
        return { close: () => (take = undefined), ended: new Promise<void>(() => {}) };
      },
    }),
    /** A caller connected there who has asked for `paths` at once and reads nothing yet. */
    caller: (...paths: string[]) =>
      new Promise<TLSSocket>((done, fail) => {
        const socket = tlsConnect({ host: "127.0.0.1", port, servername: name, ca: cert });
        closing.push(() => socket.destroy());
        socket.pause();
        socket.once("error", fail);
        socket.once("secureConnect", () => {
          socket.write(
            paths.map((path) => `GET ${path} HTTP/1.1\r\nHost: ${name}\r\n\r\n`).join(""),
          );
          done(socket);
        });
      }),
  };
}

type Frames = NonNullable<Parameters<typeof startBrowserDoor>[0]["frames"]>;

async function opened({ unreadMs, frames }: { unreadMs?: number; frames?: Frames } = {}) {
  const root = scratchDir("browser-door-strangers-");
  const files = await writeDoorBuild(root);
  const bytes = randomBytes(FILE_BYTES);
  writeFileSync(join(root, "renderer", FILE), bytes);
  const pairing = new BrowserPairing({ dir: join(root, "browsers") });
  closing.push(() => pairing.close());
  const mine = await wayIn(PRIVATE);
  const anyones = await wayIn(PUBLIC);
  const door = startBrowserDoor({
    browsers: pairing,
    files: () => files,
    accept: (_request, socket) => socket.destroy(),
    allows: () => true,
    tailscale: () => null,
    tailnet: mine.door,
    anyDevice: anyones.door,
    facts: () => ({ protocolVersion: "1.0.0", appVersion: "0.8.24" }),
    port: await claimedPort(),
    ...(unreadMs === undefined ? {} : { unreadMs }),
    ...(frames ? { frames } : {}),
    onProblem: () => {},
  });
  closing.push(() => door.close());
  pairing.invite();
  await door.reconcile();
  await door.followAnyDevice();
  return { mine, anyones, bytes, files };
}

const answered = (caller: TLSSocket) =>
  new Promise<string>((done, fail) => {
    caller.once("data", (first) => {
      caller.pause();
      done(first.toString("latin1").split("\r\n")[0] as string);
    });
    caller.once("close", () => fail(new Error("the connection ended unanswered")));
    caller.resume();
  });

it("keeps one copy of a file however many callers leave it unread", async () => {
  const { anyones } = await opened();
  const before = process.memoryUsage().rss;
  const callers = await Promise.all(Array.from({ length: 24 }, () => anyones.caller(FILE)));
  for (const line of await Promise.all(callers.map(answered))) expect(line).toBe("HTTP/1.1 200 OK");
  // A copy each is 24 files; one shared copy, what reading it took and the sockets are a few.
  expect(process.memoryUsage().rss - before).toBeLessThan(10 * FILE_BYTES);
});

it("keeps one copy of a file it unpacks however many callers leave it unread", async () => {
  const { anyones, bytes, files } = await opened();
  // Quality 0, since only what the file unpacks to matters here.
  const packed = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 0 } });
  const id = "5".repeat(32);
  writeFileSync(join(files.copy, "ledger.js.br"), packed);
  writeFileSync(
    join(files.copy, BROWSER_COPY_LIST),
    JSON.stringify({ id, files: { "ledger.js": { packed: true, sha256: sha256(packed) } } }),
  );
  const before = process.memoryUsage().rss;
  const path = `${BROWSER_COPY_PATH}${id}/ledger.js`;
  const callers = await Promise.all(Array.from({ length: 24 }, () => anyones.caller(path)));
  for (const line of await Promise.all(callers.map(answered))) expect(line).toBe("HTTP/1.1 200 OK");
  // As above, with the packed file it was made from.
  expect(process.memoryUsage().rss - before).toBeLessThan(10 * FILE_BYTES);
});

it("ends a connection that asks on without reading its answers", async () => {
  const { anyones } = await opened();
  await anyones.caller(...Array.from({ length: UNANSWERED_MAX }, () => FILE));
  await anyones.caller(...Array.from({ length: UNANSWERED_MAX + 1 }, () => FILE));
  await expect.poll(() => anyones.taken[1]?.destroyed).toBe(true);
  expect(anyones.taken[0]?.destroyed).toBe(false);
});

it("answers in their order the requests one connection may have waiting", async () => {
  const { mine } = await opened();
  const caller = await mine.caller("/missing.js", FILE, "/missing.js");
  let read = 0;
  let statuses = "";
  caller.on("data", (part: Buffer) => {
    read += part.length;
    for (const [status] of part.toString("latin1").matchAll(/HTTP\/1\.1 \d+/g)) statuses += status;
  });
  caller.resume();
  await expect.poll(() => statuses).toBe("HTTP/1.1 404HTTP/1.1 200HTTP/1.1 404");
  expect(read).toBeGreaterThan(FILE_BYTES);
});

it("ends an answer nobody reads, and not one read slowly", async () => {
  const { anyones } = await opened({ unreadMs: 400 });
  const slow = await anyones.caller(FILE);
  await anyones.caller(FILE);
  let read = 0;
  let reading = true;
  slow.on("data", (part: Buffer) => {
    read += part.length;
    // A megabyte at a time, so the whole file takes longer than the limit.
    if (Math.floor(read / MB) === Math.floor((read - part.length) / MB)) return;
    slow.pause();
    setTimeout(() => slow.resume(), 40);
  });
  slow.once("close", () => {
    reading = false;
  });
  slow.resume();
  await expect.poll(() => anyones.taken[1]?.destroyed, { timeout: 5_000 }).toBe(true);
  await expect.poll(() => read, { timeout: 10_000 }).toBeGreaterThan(FILE_BYTES);
  expect(reading).toBe(true);
}, 20_000);

const FRAME = `/frame/${"A".repeat(32)}/task/recording.mp4`;

/** A recording as the frame hosts answer one, read from its file piece by piece as it is asked for. */
function recording() {
  let left = FILE_BYTES;
  const file = { closed: false };
  const body = new ReadableStream<Uint8Array>({
    pull: (to) => {
      if (left <= 0) return to.close();
      left -= 64 * 1024;
      to.enqueue(new Uint8Array(64 * 1024));
    },
    cancel: () => {
      file.closed = true;
    },
  });
  return { file, answer: new Response(body, { headers: { "content-type": "video/mp4" } }) };
}

it("closes a frame's file when its caller left before the answer was ready", async () => {
  const { file, answer } = recording();
  let asked = false;
  let ready = () => {};
  const frames: Frames = async () => {
    asked = true;
    await new Promise<void>((done) => {
      ready = done;
    });
    return answer;
  };
  const { mine } = await opened({ frames });
  const caller = await mine.caller(FRAME);
  await expect.poll(() => asked).toBe(true);
  caller.destroy();
  await expect.poll(() => mine.taken[0]?.closed).toBe(true);
  ready();
  await expect.poll(() => file.closed).toBe(true);
});

it("closes a frame's file when its caller leaves partway", async () => {
  const { file, answer } = recording();
  const { mine } = await opened({ frames: async () => answer });
  const caller = await mine.caller(FRAME);
  expect(await answered(caller)).toBe("HTTP/1.1 200 OK");
  expect(file.closed).toBe(false);
  caller.destroy();
  await expect.poll(() => file.closed).toBe(true);
});

it("drops a connection past the most any device may hold, and answers the person's own way", async () => {
  const { mine, anyones } = await opened();
  // Sixteen at a time: a Mac's queue of connections not yet taken holds 128.
  for (let held = 0; held < ANY_DEVICE_SOCKETS_MAX; held += 16)
    await Promise.all(Array.from({ length: 16 }, () => anyones.caller()));
  await expect(anyones.caller()).rejects.toThrow();
  expect(anyones.taken.filter((socket) => !socket.destroyed)).toHaveLength(ANY_DEVICE_SOCKETS_MAX);
  expect(await answered(await mine.caller("/missing.js"))).toBe("HTTP/1.1 404 Not Found");
}, 20_000);

it("lets go of the oldest challenge first once the most are open", () => {
  const challenges = new Challenges();
  const [oldest, second] = Array.from({ length: CHALLENGES_MAX + 1 }, () =>
    challenges.give(`https://${PUBLIC}`),
  ) as [string, string];
  expect(challenges.spend(oldest, `https://${PUBLIC}`)).toBe(false);
  expect(challenges.spend(second, `https://${PUBLIC}`)).toBe(true);
});
