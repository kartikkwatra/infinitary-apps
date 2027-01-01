import { mkdirSync, readFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import type { BrowserAnyDevice } from "@shared/browsers";
import { DEFAULT_TAILSCALE_STATUS, type TailscaleStatus } from "@shared/tailscale";
import { afterEach, describe, expect, it } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { collectorTlsFixture } from "../../../tests/helpers/collectorTlsFixture";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { startBrowserDoor } from "../connection/browserDoor";
import { syncDirectory } from "../secrets/custody";
import { AnyDeviceNotAllowed } from "../tailscale/tailscaleService";
import type { BuiltInTailscale } from "./builtInTailscale";
import { HomeBrowserDoor } from "./homeBrowserDoor";

/**
 * The rule behind the switch the captain picked, private at first with a
 * switch for any device (docs/browser-door.md, "Any device"): any device
 * reaches the address exactly when the person's switch is on for that very
 * address, Tailscale and the organization's policy let it, and a browser is
 * paired or a link is open; and once Off is answered, nothing is open.
 *
 * A bounded check on the real home and door: one long walk in which every
 * run of three events comes up, then every pair of events from an address that is
 * open or still opening, the expected answer kept by hand beside them.
 * The device is an object here, so what it holds open is counted, not dialed;
 * `browserDoorTailnet.bounded.test.ts` owns who gets in through it.
 */

const NAMES = ["infinitary-studio.tail4f2a9c.ts.net", "infinitary-studio-1.tail4f2a9c.ts.net"];
const EVENTS = ["on", "off", "policy", "link", "device", "name", "network"] as const;
type Event = (typeof EVENTS)[number];

/** A sequence in which every run of `n` events appears once (de Bruijn's), its start repeated at its end. */
function everyRun(n: number): Event[] {
  const k = EVENTS.length;
  const word = new Array<number>(k * n).fill(0);
  const out: number[] = [];
  const grow = (t: number, p: number): void => {
    if (t > n) {
      if (n % p === 0) out.push(...word.slice(1, p + 1));
      return;
    }
    word[t] = word[t - p] as number;
    grow(t + 1, p);
    for (let next = (word[t - p] as number) + 1; next < k; next += 1) {
      word[t] = next;
      grow(t + 1, t);
    }
  };
  grow(1, 1);
  return [...out, ...out.slice(0, n - 1)].map((at) => EVENTS[at] as Event);
}

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

/** `slow`: Tailscale opens the address to any device only once the walk stops to look, so events come in the middle of it. */
async function opened(slow: boolean) {
  const root = scratchDir("any-device-");
  const certificates = new Map(
    NAMES.map((name, at) => {
      const made = join(root, `tls-${at}`);
      mkdirSync(made);
      const tls = collectorTlsFixture(made, name);
      return [name, { certPem: tls.serverCert, keyPem: tls.serverKey }];
    }),
  );
  /** What the person, their network and their organization set, and what must follow from it. */
  const set = {
    on: null as string | null,
    policy: true,
    link: false,
    device: true,
    name: 0,
    network: true,
  };
  const nameNow = () => NAMES[set.name] as string;
  /** Ways open to any device now; each is taken off as the door closes it. */
  const open = new Set<object>();
  /** Hands the door a connection by the last way it opened, as Tailscale can while it is still letting go. */
  let handOver: ((socket: Socket) => void) | undefined;
  let turningOff = false;
  let looking = false;
  const turn = () => new Promise((next) => setImmediate(next));
  /** An opening given up for Off lets go only after Off is saved, so an answer that waits for the disk alone comes too early. */
  const letGo = async () => {
    const saved = () =>
      JSON.parse(readFileSync(join(root, "browsers", "any-device.json"), "utf8")).name;
    while (turningOff && saved() !== null) await turn();
    // The save ends by flushing its folder, so flushing it again after outlasts the save.
    if (turningOff)
      for (let more = 0; more < 3; more += 1) await syncDirectory(join(root, "browsers"));
  };
  let told: ((status: TailscaleStatus) => void) | undefined;
  const status = (): TailscaleStatus =>
    set.device
      ? {
          ...DEFAULT_TAILSCALE_STATUS,
          enabled: true,
          available: true,
          state: "running",
          dnsName: nameNow(),
          certDomains: [nameNow()],
        }
      : { ...DEFAULT_TAILSCALE_STATUS, available: true };
  const device: BuiltInTailscale = {
    status,
    subscribe: (listener) => {
      told = listener;
      return () => {};
    },
    ensureStarted: async () => {},
    getCertificate: async (domain = "") => ({
      domain,
      ...(certificates.get(domain) as { certPem: string; keyPem: string }),
    }),
    permissionPage: async () => null,
    listen: async (_port, accept, options) => {
      const way = {};
      let end = () => {};
      const ended = new Promise<void>((done) => {
        end = done;
      });
      if (options?.anyDevice) {
        if (!set.network) throw new AnyDeviceNotAllowed("not allowed");
        handOver = (socket) => accept(socket, {});
        open.add(way);
        while (slow && !looking) {
          await turn();
          if (!options.signal?.aborted) continue;
          await letGo();
          open.delete(way);
          options.signal.throwIfAborted();
        }
      }
      return {
        addresses: [],
        close: () => {
          open.delete(way);
          end();
        },
        ended,
      };
    },
  };
  const home = new HomeBrowserDoor({
    dir: join(root, "browsers"),
    computer: "harbour",
    tailscaleCommand: Promise.resolve(null),
    allows: () => set.policy,
    emit: () => {},
    port: await claimedPort(),
    onProblem: () => {},
  });
  closing.push(() => home.close());
  home.attachBuiltIn(device);
  const door = startBrowserDoor({
    browsers: home.pairing,
    files: () => null,
    accept: (_request, socket) => socket.destroy(),
    allows: () => home.allows(),
    tailscale: () => home.doorTailscale(),
    tailnet: () => home.doorTailnet(),
    anyDevice: () => home.doorAnyDevice(),
    facts: () => ({ protocolVersion: "1.0.0", appVersion: "0.8.23" }),
    port: home.port,
    tailnetRetryMs: 1,
    onProblem: () => {},
  });
  closing.push(() => door.close());
  closing.push(home.subscribe(() => void door.reconcile()));
  home.attachDoor(door);

  /** The person's press for the address, which this computer's name needs before it has one. */
  const getAddress = async () => {
    if (!set.device) return;
    await expect.poll(() => home.tailscale(), { interval: 1 }).toMatchObject({ name: nameNow() });
    await home.fetchTailscaleCertificate();
  };
  await getAddress();
  let link = "";
  const act: Record<Event, () => Promise<unknown>> = {
    on: async () => {
      await home.setAnyDevice({ on: true, name: nameNow() });
      // With no address shown there is nothing to switch on.
      if (set.device) set.on = nameNow();
    },
    off: async () => {
      turningOff = true;
      await home.setAnyDevice({ on: false, name: nameNow() });
      turningOff = false;
      expect(open.size, "open once Off is answered").toBe(0);
      const late = new Socket();
      handOver?.(late);
      if (handOver) expect(late.destroyed, "a connection after Off is answered").toBe(true);
      set.on = null;
    },
    policy: async () => {
      set.policy = !set.policy;
      void door.reconcile();
    },
    link: async () => {
      set.link = !set.link;
      if (set.link) link = home.pairing.invite().handle;
      else home.pairing.stop(link);
    },
    device: async () => {
      set.device = !set.device;
      told?.(status());
      await getAddress();
    },
    name: async () => {
      set.name = 1 - set.name;
      told?.(status());
      await getAddress();
    },
    network: async () => {
      set.network = !set.network;
    },
  };
  const expected = (): BrowserAnyDevice["state"] | undefined => {
    if (!set.device) return undefined;
    if (set.on !== nameNow()) return "off";
    if (!set.policy || !set.link) return "waiting";
    return set.network ? "open" : "allow";
  };
  /** Waits for the door to come to rest, then reads what is open and what Settings says of it. */
  const settled = async (label: string) => {
    looking = true;
    const want = expected();
    // A way already open stays open as the network stops allowing it: Tailscale, not the
    // door, ends it, so that event alone leaves either answer right until something moves.
    const wants: (typeof want)[] = want === "allow" ? ["allow", "open"] : [want];
    await expect
      .poll(
        () => {
          const state = home.view().anyDevice?.state;
          return wants.includes(state) && open.size === (state === "open" ? 1 : 0);
        },
        { interval: 1, timeout: 2_000, message: label },
      )
      .toBe(true);
    const state = home.view().anyDevice?.state;
    expect(door.servesAnyDevice(nameNow()), label).toBe(state === "open");
    looking = false;
  };
  /** Lets any device in from off, and stops where that is open, or with `slow` still opening. */
  const letIn = async () => {
    if (!set.device) await act.device();
    if (!set.link) await act.link();
    if (!set.policy) await act.policy();
    if (!set.network) await act.network();
    await act.off();
    await act.on();
    if (!slow) return settled("let in");
    await expect.poll(() => open.size, { interval: 1, timeout: 2_000 }).toBe(1);
    expect(home.view().anyDevice).toEqual({ state: "opening" });
  };
  return { act, settled, letIn };
}

describe("the address open to any device, every run of events up to the bound", () => {
  it("is open exactly while the switch is on for it and it may be, after every run of three events", async () => {
    const { act, settled } = await opened(false);
    const walk = everyRun(3);
    expect(walk.length).toBe(7 ** 3 + 2);
    for (const [at, event] of walk.entries()) {
      await act[event]();
      await settled(`step ${at} after ${walk.slice(Math.max(0, at - 4), at + 1).join(", ")}`);
    }
  }, 60_000);

  it("comes to the same rest when the events come faster than Tailscale opens it", async () => {
    const { act, settled } = await opened(true);
    const walk = everyRun(3);
    for (const [at, event] of walk.entries()) {
      await act[event]();
      if (at % 4 === 3)
        await settled(`step ${at} after ${walk.slice(Math.max(0, at - 7), at + 1).join(", ")}`);
    }
  }, 60_000);

  it.each([
    { from: "open", slow: false },
    { from: "still opening", slow: true },
  ])(
    "comes to rest after every pair of events with the address $from",
    async ({ from, slow }) => {
      const { act, settled, letIn } = await opened(slow);
      for (const first of EVENTS)
        for (const second of EVENTS) {
          await letIn();
          await act[first]();
          await act[second]();
          await settled(`${from}, then ${first}, ${second}`);
        }
    },
    60_000,
  );
});
