import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * How a browser signs in to its own connection guard (docs/task-browser.md,
 * "Where a page may go"): Digest (RFC 7616), or Basic. The guard speaks plain
 * http on loopback, where an organization's browser policy may forbid Basic
 * (BasicAuthOverHttpEnabled off, or AuthSchemes without it), so Digest is
 * offered beside it and a Chromium that may use either picks Digest.
 *
 * A Digest answer signs in one request alone: it is worked out from the
 * request's own method and address, for a nonce this guard made, and each
 * count of a nonce is taken once.
 */

// i18n-exempt: a protocol name between the guard and its browser; no person sees it
const REALM = "task browser";
/**
 * How many counts of one nonce may wait above the oldest one not yet seen.
 * A browser counts up but its connections arrive in any order, and a count
 * whose request it gave up never comes.
 */
const COUNTS_AHEAD = 1_024;

/** `stale`: the right password for a nonce or count the guard takes no more, which a browser answers again by itself. */
export type SignInAnswer = "signed-in" | "stale" | "refused";

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

function same(given: string, right: string): boolean {
  const [a, b] = [Buffer.from(given), Buffer.from(right)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The counts of one nonce already taken: each up to `floor`, and those in `above`. */
class Counts {
  private floor = 0;
  private readonly above = new Set<number>();

  take(count: number): boolean {
    if (count <= this.floor || this.above.has(count)) return false;
    this.above.add(count);
    if (this.above.size > COUNTS_AHEAD) this.floor = Math.min(...this.above) - 1;
    while (this.above.delete(this.floor + 1)) this.floor += 1;
    return true;
  }
}

/** A Digest answer's parameters by name, or nothing when it does not read or names one twice. */
function parametersOf(text: string): Map<string, string> | undefined {
  const found = new Map<string, string>();
  const parameter = /\s*([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s",]+))\s*(?:,|$)/y;
  while (parameter.lastIndex < text.length) {
    const match = parameter.exec(text);
    const name = match?.[1]?.toLowerCase();
    if (!match || !name || found.has(name)) return undefined;
    found.set(name, match[2]?.replace(/\\(.)/g, "$1") ?? match[3] ?? "");
  }
  return found;
}

/**
 * Every way a browser may write a request's address in its answer. Chrome
 * signs a plain http request by its path alone, where the request line it
 * sends a proxy holds the whole address.
 */
function addressesOf(target: string): string[] {
  const path = /^http:\/\/[^/?#]*(.*)$/i.exec(target)?.[1];
  return path === undefined ? [target] : [target, path.startsWith("/") ? path : `/${path}`];
}

export class GuardSignIn {
  private readonly nonceKey = randomBytes(32);
  /** By nonce, and only once an answer for it held the password, so no other caller can fill it. */
  private readonly counts = new Map<string, Counts>();

  constructor(
    private readonly username: string,
    private readonly password: string,
  ) {}

  /** What a refused caller is asked for, each with a nonce of its own. */
  challenges(stale = false): string[] {
    const made = randomBytes(16).toString("hex");
    // i18n-exempt: response headers only the browser reads
    return [
      `Digest realm="${REALM}", qop="auth", algorithm=SHA-256, nonce="${made}${this.seal(made)}"${stale ? ", stale=true" : ""}`,
      `Basic realm="${REALM}"`,
    ];
  }

  /** Judge one request's sign-in. A Digest answer that signs in is spent, so ask once for each request. */
  judge(request: { method?: string; target?: string; header?: string }): SignInAnswer {
    const [, scheme, rest] = /^(\w+) +(.*)$/.exec(request.header ?? "") ?? [];
    if (scheme === undefined || rest === undefined) return "refused";
    if (scheme.toLowerCase() === "basic") {
      const right = Buffer.from(`${this.username}:${this.password}`).toString("base64");
      return same(rest, right) ? "signed-in" : "refused";
    }
    if (scheme.toLowerCase() !== "digest") return "refused";
    const said = parametersOf(rest);
    const part = (name: string): string => said?.get(name) ?? "";
    const [uri, nonce, nc, cnonce] = [part("uri"), part("nonce"), part("nc"), part("cnonce")];
    if (
      part("username") !== this.username ||
      part("realm") !== REALM ||
      part("qop") !== "auth" ||
      part("algorithm").toUpperCase() !== "SHA-256" ||
      !/^[0-9a-f]{8}$/i.test(nc) ||
      !cnonce ||
      !addressesOf(request.target ?? "").includes(uri)
    )
      return "refused";
    const owner = sha256(`${this.username}:${REALM}:${this.password}`);
    const asked = sha256(`${request.method ?? ""}:${uri}`);
    const right = sha256(`${owner}:${nonce}:${nc}:${cnonce}:auth:${asked}`);
    if (!same(part("response"), right)) return "refused";
    if (!same(nonce.slice(32), this.seal(nonce.slice(0, 32)))) return "stale";
    const counts = this.counts.get(nonce) ?? new Counts();
    this.counts.set(nonce, counts);
    return counts.take(Number.parseInt(nc, 16)) ? "signed-in" : "stale";
  }

  /** Marks a nonce as this guard's own, so it need keep none it gave a caller that never signed in. */
  private seal(made: string): string {
    return createHmac("sha256", this.nonceKey).update(made).digest("hex");
  }
}
