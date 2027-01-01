import { once } from "node:events";
import { createServer as createPlainServer, connect as plainConnect, type Socket } from "node:net";

/**
 * Carries what `from` writes on to `to` at `rate()` bytes a second, reading it
 * as fast as it comes. `drained` runs once `from` closed and all it wrote went on.
 */
function carry(
  from: Socket,
  to: Socket,
  rate: () => number,
  drained: () => void = () => {},
): () => void {
  const held: Buffer[] = [];
  from.on("data", (chunk: Buffer) => held.push(chunk));
  const step = 20;
  const tick = setInterval(() => {
    let budget = Math.ceil((rate() * step) / 1000);
    while (budget > 0 && held.length) {
      const chunk = held[0] as Buffer;
      const part = chunk.subarray(0, budget);
      to.write(part);
      budget -= part.length;
      if (part.length === chunk.length) held.shift();
      else held[0] = chunk.subarray(part.length);
    }
    if (from.closed && !held.length) drained();
  }, step);
  return () => clearInterval(tick);
}

/**
 * A link from a device to the home that carries the home's bytes down at
 * `bytesPerSec` and the device's up at once, or at `up` bytes a second when
 * given. It reads what either end writes as fast as it comes, as a slow
 * mobile link's carrier does, so the writes wait here rather than in the
 * writer's own socket (docs/connection.md, "Pacing and liveness"). `slowTo`
 * changes the rate down of a link in use; at 0 the bytes it holds stop, and
 * neither end hears the link is gone. A home that closes is heard of only
 * after all it sent, as its answer to a pairing request is.
 */
export async function slowLink(home: string, bytesPerSec: number, up?: number) {
  const [host, port] = home.split(":");
  const ends = new Set<() => void>();
  let rate = bytesPerSec;
  const server = createPlainServer((device: Socket) => {
    const upstream = plainConnect({ host, port: Number(port) });
    const stopDown = carry(
      upstream,
      device,
      () => rate,
      () => {
        stopDown();
        device.end();
      },
    );
    let stopUp = () => {};
    if (up === undefined) device.pipe(upstream);
    else stopUp = carry(device, upstream, () => up);
    const end = () => {
      stopDown();
      stopUp();
      device.destroy();
      upstream.destroy();
      ends.delete(end);
    };
    ends.add(end);
    device.on("close", end);
    for (const socket of [device, upstream]) socket.on("error", end);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The slow link did not listen");
  const at = `127.0.0.1:${address.port}`;
  return {
    at,
    dial: { target: { address: at }, relay: null },
    slowTo: (next: number) => {
      rate = next;
    },
    close: async () => {
      for (const end of [...ends]) end();
      server.close();
      await once(server, "close");
    },
  };
}

/** Numbers from 0 to 1, the same ones each run (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export type LinkWay = "to the home" | "from the home";

/**
 * A link that carries every byte in order, late: `roundTripMs` there and
 * back, and `loss` of what is sent, by `seed`, waits a round trip and the
 * least retransmission wait (200 ms) more, with all behind it, as TCP holds
 * what follows a lost packet. An end that closes is heard of the same way,
 * after all it sent. A way may be held, so a journey reads what the
 * window shows with no answer on its way, and the link cut.
 */
export async function distantLink(
  home: string,
  { roundTripMs, loss = 0, seed = 1 }: { roundTripMs: number; loss?: number; seed?: number },
) {
  const [host, port] = home.split(":");
  const random = seeded(seed);
  const held = new Set<LinkWay>();
  const carriers = new Set<() => void>();
  const ends = new Set<() => void>();
  const carry = (way: LinkWay, from: Socket, to: Socket) => {
    const waiting: { arrive: () => void; at: number }[] = [];
    let timer: NodeJS.Timeout | undefined;
    let before = 0;
    let stopped = false;
    const send = () => {
      clearTimeout(timer);
      while (!held.has(way) && waiting[0] && waiting[0].at <= performance.now())
        waiting.shift()?.arrive();
      if (!held.has(way) && waiting[0])
        timer = setTimeout(send, Math.max(1, waiting[0].at - performance.now()));
    };
    const leave = (arrive: () => void) => {
      if (stopped) return;
      const late = roundTripMs / 2 + (random() < loss ? roundTripMs + 200 : 0);
      before = Math.max(before, performance.now() + late);
      waiting.push({ arrive, at: before });
      send();
    };
    from.on("data", (chunk: Buffer) => leave(() => to.write(chunk)));
    from.on("close", () => leave(() => to.end()));
    carriers.add(send);
    return () => {
      stopped = true;
      waiting.length = 0;
      clearTimeout(timer);
      carriers.delete(send);
    };
  };
  const server = createPlainServer((device: Socket) => {
    const upstream = plainConnect({ host, port: Number(port) });
    const stops = [
      carry("to the home", device, upstream),
      carry("from the home", upstream, device),
    ];
    const end = () => {
      for (const stop of stops) stop();
      device.destroy();
      upstream.destroy();
      ends.delete(end);
    };
    ends.add(end);
    for (const socket of [device, upstream]) {
      socket.on("close", () => {
        if (device.closed && upstream.closed) end();
      });
      // A socket that fails closes too, and the other end hears of that.
      socket.on("error", () => {});
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The distant link did not listen");
  const cut = () => {
    for (const end of [...ends]) end();
  };
  return {
    at: `127.0.0.1:${address.port}`,
    hold: (way: LinkWay) => {
      held.add(way);
    },
    release: () => {
      held.clear();
      for (const send of carriers) send();
    },
    /** Ends each connection, losing what is on its way; a device may dial again at once. */
    cut,
    close: async () => {
      cut();
      server.close();
      await once(server, "close");
    },
  };
}
