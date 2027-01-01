import { createServer as createSecureServer } from "node:https";
import { createServer, connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type CollectorTls, collectorTlsFixture } from "../../../tests/helpers/collectorTlsFixture";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type CertificateAsker, HelloWatch } from "./certificateAsk";
import { startConnectionGuard } from "./connectionGuard";

/**
 * How the guard hears an installed browser wait for a client certificate
 * (docs/task-browser.md, "Installed browser engines"; outside request
 * #2029). The orders of records are the ones an installed Chrome showed at
 * this computer's own servers.
 */

const open: (() => void)[] = [];
afterEach(() => {
  for (const close of open.splice(0)) close();
});

/** One TLS record of a type; a hello's own length fits its record, as a real one's does. */
function record(type: number, length: number, message = 0xa7): Buffer {
  const bytes = Buffer.alloc(5 + length, 0x5c);
  bytes.writeUInt8(type, 0);
  bytes.writeUInt16BE(0x0303, 1);
  bytes.writeUInt16BE(length, 3);
  if (length > 0) bytes.writeUInt8(message, 5);
  if (type === 22 && message === 1) bytes.writeUIntBE(length - 4, 6, 3);
  return bytes;
}

const HELLO = record(22, 60, 1);
const FINISHED = Buffer.concat([record(20, 1, 1), record(23, 53)]);
const REQUEST = record(23, 90);

/** A server's ask for a second hello, and the change of cipher it sends right after. */
const AGAIN = Buffer.concat([record(22, 88, 2), record(20, 1, 1)]);

/** What each side sent in turn before the browser ended the connection. */
const CONNECTIONS: Record<string, { turns: [Buffer, Buffer][]; asked: boolean }> = {
  "asked in the handshake": { turns: [[HELLO, record(22, 122, 2)]], asked: true },
  // The browser sends its second hello without waiting for the change of
  // cipher, so any part of that can arrive after it.
  ...Object.fromEntries(
    [0, 1, 2, 3, 4, 5, 6].map((late) => [
      `asked after a second hello, ${late} bytes of the first answer late`,
      {
        turns: [
          [HELLO, AGAIN.subarray(0, AGAIN.length - late)],
          [
            Buffer.concat([record(20, 1, 1), HELLO]),
            Buffer.concat([AGAIN.subarray(AGAIN.length - late), record(22, 122, 2)]),
          ],
        ] as [Buffer, Buffer][],
        asked: true,
      },
    ]),
  ),
  "asked for one address, over TLS 1.2": {
    turns: [
      [HELLO, record(22, 80, 2)],
      [Buffer.concat([record(22, 37, 16), record(20, 1, 1), record(22, 40)]), record(20, 1, 1)],
      [REQUEST, record(22, 28)],
      [record(22, 84), record(22, 120)],
    ],
    asked: true,
  },
  "opened and read": {
    turns: [
      [HELLO, record(22, 122, 2)],
      [FINISHED, record(23, 60)],
      [REQUEST, record(23, 90)],
    ],
    asked: false,
  },
  "connected ahead and never used": {
    turns: [
      [HELLO, record(22, 122, 2)],
      [FINISHED, record(23, 60)],
    ],
    asked: false,
  },
  "refused for its own certificate": {
    turns: [
      [HELLO, record(22, 80, 2)],
      [record(21, 2, 2), Buffer.alloc(0)],
    ],
    asked: false,
  },
  "never answered": { turns: [[HELLO, Buffer.alloc(0)]], asked: false },
  "carrying something else": {
    turns: [[Buffer.from("GET / HTTP/1.1\r\n\r\n"), Buffer.from("HTTP/1.1 200 OK\r\n\r\n")]],
    asked: false,
  },
};

describe("a connection asked for a client certificate", () => {
  // The rule: the reading is the same however the bytes of either side arrive
  // split, since a pipe cuts them anywhere.
  it.each(Object.entries(CONNECTIONS))(
    "bounded check: reads one %s the same at every two cuts",
    (_name, { turns, asked }) => {
      const total = turns.flat().reduce((sum, bytes) => sum + bytes.length, 0);
      const wrong: [number, number][] = [];
      for (let first = 0; first <= total; first += 1) {
        for (let second = first; second <= total; second += 1) {
          const watch = new HelloWatch();
          let at = 0;
          const pass = (bytes: Buffer, read: (part: Buffer) => void) => {
            let from = 0;
            for (const cut of [first - at, second - at, bytes.length]) {
              const to = Math.min(bytes.length, cut);
              if (to > from) read(bytes.subarray(from, to));
              from = Math.max(from, to);
            }
            at += bytes.length;
          };
          for (const [browser, server] of turns) {
            pass(browser, (part) => watch.sent(part));
            pass(server, (part) => watch.answered(part));
          }
          if (watch.asked !== asked) wrong.push([first, second]);
        }
      }
      expect(wrong).toEqual([]);
    },
  );
});

let tls: CollectorTls;
beforeAll(() => {
  tls = collectorTlsFixture(scratchDir("certificate-ask-"), "localhost");
});

/** A site that asks for a client certificate, and a real hello to send it. */
async function askingSite(): Promise<{ port: number; hello: Buffer }> {
  const server = createSecureServer({
    cert: tls.serverCert,
    key: tls.serverKey,
    ca: tls.ca,
    requestCert: true,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  open.push(() => server.close());
  const { port } = server.address() as { port: number };
  const hello = await new Promise<Buffer>((resolve) => {
    const catcher = createServer((socket) => socket.once("data", resolve));
    catcher.listen(0, "127.0.0.1", () => {
      const { port: at } = catcher.address() as { port: number };
      const client = tlsConnect({ port: at, host: "127.0.0.1", servername: "localhost" });
      client.on("error", () => undefined);
      open.push(() => {
        client.destroy();
        catcher.close();
      });
    });
  });
  return { port, hello };
}

describe("the guard's word that a browser waits for a client certificate", () => {
  /** A connection through the guard that ends right after the server answered its hello. */
  async function asking(): Promise<{
    drop: () => Promise<void>;
    asks: CertificateAsker[];
    port: number;
  }> {
    const { port, hello } = await askingSite();
    const asks: CertificateAsker[] = [];
    const guard = await startConnectionGuard({
      onRefused: () => undefined,
      onCertificateAsked: (asker) => asks.push(asker),
      local: () => true,
    });
    open.push(() => guard.close());
    const authorization = Buffer.from(`${guard.username}:${guard.password}`).toString("base64");
    const drop = () =>
      new Promise<void>((resolve) => {
        const socket: Socket = netConnect({ host: guard.host, port: guard.port }, () =>
          socket.write(
            `CONNECT localhost:${port} HTTP/1.1\r\nHost: localhost:${port}\r\nProxy-Authorization: Basic ${authorization}\r\n\r\n`,
          ),
        );
        socket.once("data", () => {
          socket.write(hello);
          socket.once("data", () => socket.end());
        });
        socket.on("close", () => resolve());
      });
    return { drop, asks, port };
  }

  it("comes once the browser has not connected there again for two seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { drop, asks, port } = await asking();
      // With no certificate the site takes, Chrome connects again at once and goes on.
      await drop();
      vi.advanceTimersByTime(1_900);
      await drop();
      vi.advanceTimersByTime(1_900);
      expect(asks).toEqual([]);
      vi.advanceTimersByTime(100);
      expect(asks).toEqual([{ host: "localhost", port }]);
    } finally {
      vi.useRealTimers();
    }
  });
});
