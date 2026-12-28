import { createSocket } from "node:dgram";
import dns, { type LookupAddress, type LookupOptions } from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { isIP } from "node:net";
import { promisify } from "node:util";

/**
 * Name lookups that survive a DNS server which never answers the IPv6 half.
 *
 * Node's own lookup asks for both kinds of address, answers only once both
 * came back or timed out, and runs two lookups at a time in the whole
 * process. On such a network each one takes 5 seconds or more, and the
 * requests waiting behind them pass their 10-second connection limit.
 *
 * So the whole lookup still runs first and its answer, order included, is
 * the one used wherever it comes in time. A name it has not answered after
 * `IPV4_ALONE_AFTER_MS` is asked for IPv4 alone, and the first to answer
 * wins. Whole lookups run one at a time, which leaves the second of Node's
 * two places to the IPv4 ones. A name with no usable IPv4 address has only
 * its whole lookup to wait for, so that one leaves the line and starts.
 */
export const IPV4_ALONE_AFTER_MS = 250;

export type AskAddresses = (hostname: string, options: LookupOptions) => Promise<LookupAddress[]>;

type Whole = { answer: Promise<LookupAddress[]>; start: () => void; leave: () => void };

/** `native` is Node's lookup; `routed` says whether this computer has a way to an IPv4 address. */
export function patientLookup(
  native: AskAddresses,
  routed: (address: string) => Promise<boolean>,
): AskAddresses {
  const asked = new Map<string, Promise<LookupAddress[]>>();
  const wholes = new Map<string, Whole>();
  const line: Whole[] = [];
  let holder: Whole | undefined;

  const next = () => {
    if (!holder) line[0]?.start();
  };

  const wholeOf = (key: string, hostname: string, options: LookupOptions): Whole => {
    const running = wholes.get(key);
    if (running) return running;
    let resolve!: (answer: Promise<LookupAddress[]>) => void;
    const answer = new Promise<LookupAddress[]>((settle) => {
      resolve = settle;
    });
    const leave = () => {
      const at = line.indexOf(whole);
      if (at < 0) return;
      line.splice(at, 1);
      wholes.delete(key);
    };
    const start = () => {
      const at = line.indexOf(whole);
      if (at < 0) return;
      line.splice(at, 1);
      holder ??= whole;
      resolve(
        native(hostname, { ...options, family: 0, all: true }).finally(() => {
          wholes.delete(key);
          if (holder === whole) holder = undefined;
          next();
        }),
      );
    };
    const whole: Whole = { answer, start, leave };
    wholes.set(key, whole);
    line.push(whole);
    next();
    return whole;
  };

  // An IPv4 address with no route, as on an IPv6-only network beside a
  // container's private bridge, would only fail the connection.
  const usableIpv4 = async (hostname: string, options: LookupOptions) => {
    const found = await native(hostname, { ...options, family: 4, all: true });
    const ways = await Promise.all(found.map(({ address }) => routed(address)));
    return found.filter((_, at) => ways[at]);
  };

  const ask = (key: string, hostname: string, options: LookupOptions): Promise<LookupAddress[]> => {
    const whole = wholeOf(key, hostname, options);
    return new Promise<LookupAddress[]>((resolve, reject) => {
      let ipv4: "not asked" | "asked" | "failed" = "not asked";
      let wholeFailure: { error: unknown } | undefined;
      const timer = setTimeout(() => {
        ipv4 = "asked";
        const wholeOnly = () => {
          ipv4 = "failed";
          if (wholeFailure) reject(wholeFailure.error);
          else whole.start();
        };
        usableIpv4(hostname, options).then(
          (usable) => (usable.length > 0 ? resolve(usable) : wholeOnly()),
          wholeOnly,
        );
      }, IPV4_ALONE_AFTER_MS);
      whole.answer.then(
        (addresses) => {
          clearTimeout(timer);
          resolve(addresses);
        },
        (error: unknown) => {
          clearTimeout(timer);
          wholeFailure = { error };
          if (ipv4 !== "asked") reject(error);
        },
      );
    }).finally(() => {
      asked.delete(key);
      whole.leave();
    });
  };

  return (hostname, options) => {
    const key = JSON.stringify([hostname, options.hints, options.order, options.verbatim]);
    let answer = asked.get(key);
    if (!answer) {
      answer = ask(key, hostname, options);
      asked.set(key, answer);
    }
    return answer;
  };
}

/** Whether the system has a route to `address`: connecting a UDP socket asks it and sends nothing. */
function hasRoute(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    const say = (routed: boolean) => {
      resolve(routed);
      socket.close();
    };
    socket.once("error", () => say(false));
    // Node hands a failed connect to this callback, which its types leave out.
    socket.connect(443, address, ((error?: Error) => say(!error)) as () => void);
  });
}

/**
 * Makes `patientLookup` this process's name lookup: Node's `net` and `tls`,
 * and so `fetch`, read `dns.lookup` at each connection. The whole process,
 * not only the requests to a project's host, because every lookup shares
 * Node's two places: a model or allowance read stuck on IPv6 holds up a merge.
 * A lookup that names one family, or an address, stays Node's own.
 */
export function answerWithoutIpv6(): void {
  const callbackLookup = dns.lookup;
  const promiseLookup = dns.promises.lookup;
  const patient = patientLookup(
    (hostname, options) => promiseLookup(hostname, { ...options, all: true }),
    hasRoute,
  );
  const ofBothFamilies = (hostname: unknown, options: LookupOptions): hostname is string =>
    typeof hostname === "string" && hostname !== "" && !isIP(hostname) && !options.family;

  const lookup = (hostname: string, ...rest: unknown[]) => {
    const callback = rest.at(-1);
    const options = optionsOf(rest.length > 1 ? rest[0] : undefined);
    if (typeof callback !== "function" || !ofBothFamilies(hostname, options))
      return Reflect.apply(callbackLookup, dns, [hostname, ...rest]);
    // On the next tick, so what the callback throws is its own error, never this promise's.
    patient(hostname, options).then(
      (found) => {
        if (options.all) process.nextTick(callback, null, found);
        else process.nextTick(callback, null, found[0]?.address, found[0]?.family);
      },
      (error: unknown) => process.nextTick(callback, error),
    );
    return {};
  };
  const lookupPromise = async (hostname: string, given?: unknown) => {
    const options = optionsOf(given);
    if (!ofBothFamilies(hostname, options))
      return Reflect.apply(promiseLookup, dns.promises, [hostname, given]);
    const found = await patient(hostname, options);
    return options.all ? found : found[0];
  };
  dns.lookup = lookup as unknown as typeof dns.lookup;
  Object.defineProperty(dns.lookup, promisify.custom, { value: lookupPromise });
  dns.promises.lookup = lookupPromise as typeof dns.promises.lookup;
  // Modules that import `lookup` by name read it through this.
  syncBuiltinESMExports();
}

/** Node takes a bare family number, or nothing, in place of the options. */
function optionsOf(given: unknown): LookupOptions {
  if (typeof given === "number") return { family: given };
  return typeof given === "object" && given !== null ? given : {};
}
