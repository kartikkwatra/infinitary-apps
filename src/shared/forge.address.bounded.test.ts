import { describe, expect, it } from "vitest";
import { withoutSignIn, withoutSignIns } from "./forge";

/**
 * The address the app keeps for a project (docs/saved-data/project-addresses.md),
 * for every way git lets a sign-in stand in a remote's address:
 *   The kept address never holds the password or token, and still names the
 *   same place, letter for letter.
 * Source: INF-23793's ask. Bounded: every scheme, sign-in, host and path below,
 * together. The expected address is put together from the parts without the
 * sign-in, never read from the code.
 */

const KEY = "made-up-key";

const SCHEMES = ["https", "http", "HTTPS", "ssh", "git", "git+ssh", "ftp"];
const HOSTS = ["git.example.com", "Git.Example.com", "git.example.com:8443", "[2001:db8::1]:8443"];
const PATHS = [
  "",
  "/bakery/site.git",
  "/bakery/site@2.git",
  "/~sam/site.git/",
  "/bakery/site.git?ref=main#top",
];
/** The user name, then what follows it up to the `@`. */
const SIGN_INS: [user: string, secret: string][] = [
  ["sam", ""],
  ["sam", `:${KEY}`],
  ["", `:${KEY}`],
  ["", `:${KEY}%40home%2F1`],
  ["sam", `:${KEY}@home`],
  ["sam", `:${KEY}:more:${KEY}`],
  ["sam", `:it's"${KEY}"&<b>;$(1)`],
  ["sam%40example.com", `:${KEY}`],
];

const isWeb = (scheme: string) => /^https?$/i.test(scheme);

const ADDRESSES = SCHEMES.flatMap((scheme) =>
  HOSTS.flatMap((host) =>
    PATHS.flatMap((path) => {
      const bare = `${scheme}://${host}${path}`;
      const signedIn = SIGN_INS.map(([user, secret]) => ({
        given: `${scheme}://${user}${secret}@${host}${path}`,
        kept: isWeb(scheme) || !user ? bare : `${scheme}://${user}@${host}${path}`,
      }));
      // A token written alone as the user name, which only a web address takes.
      const alone = [KEY, `${KEY}:`, `${KEY}:x-oauth-basic`].map((who) => ({
        given: `${scheme}://${who}@${host}${path}`,
        kept: bare,
      }));
      return [{ given: bare, kept: bare }, ...signedIn, ...(isWeb(scheme) ? alone : [])];
    }),
  ),
);

/** What git and SSH print around an address. */
const LINES = [
  (address: string) =>
    `fatal: unable to access '${address}': The requested URL returned error: 403`,
  (address: string) => `fatal: could not read Password for '${address}': terminal prompts disabled`,
  (address: string) => `Command failed: git clone -- ${address} /work/site\nerror: ${address}\n`,
];

describe("the address the app keeps for a project", () => {
  it(`holds no sign-in and names the same place, for all ${ADDRESSES.length} addresses`, () => {
    // Every scheme, host and path with no sign-in and with each one, and three more on the web.
    expect(ADDRESSES).toHaveLength(7 * 4 * 5 * 9 + 3 * 4 * 5 * 3);
    for (const { given, kept } of ADDRESSES) {
      expect(withoutSignIn(given)).toBe(kept);
      // Settings refuses an address this rule changes, so a kept one must pass again.
      expect(withoutSignIn(kept)).toBe(kept);
    }
  });

  it("holds none in what git prints about them either", () => {
    for (const { given, kept } of ADDRESSES)
      for (const line of LINES) expect(withoutSignIns(line(given))).toBe(line(kept));
  });

  it("holds no part of a password whose own marks end the address early", () => {
    for (const scheme of SCHEMES)
      for (const mark of ["/", "?", "#"])
        for (const path of PATHS) {
          const given = `${scheme}://sam:${KEY}${mark}${KEY}@git.example.com${path}`;
          expect(withoutSignIn(given)).not.toContain(KEY);
          for (const line of LINES) expect(withoutSignIns(line(given))).not.toContain(KEY);
        }
  });

  it("leaves an address in git's other forms as it is", () => {
    for (const address of [
      "git@github.com:bakery/site.git",
      "gh:bakery/site",
      "/Volumes/projects/site@2.git",
      "C:\\projects\\site.git",
      "../site.git",
      "",
    ]) {
      expect(withoutSignIn(address)).toBe(address);
      expect(withoutSignIns(`origin\t${address} (fetch)`)).toBe(`origin\t${address} (fetch)`);
    }
  });
});
