import { describe, expect, it } from "vitest";
import { type DigestAnswer, digestHeader, nonceIn } from "../../../tests/helpers/guardDigest";
import { GuardSignIn } from "./guardSignIn";

/**
 * The rule (outside issue #2235's fix; docs/task-browser.md, "Where a page may
 * go"): the guard answers only its own browser. So it takes a Digest answer
 * only when it was made with the guard's password, for a nonce this guard gave
 * and for the request it comes with, and takes it once.
 *
 * Bounded checks: every case up to the bounds each test names, on the real code.
 */

const USER = "task";
const PASSWORD = "the-guard's-own-secret";

/** Each request a browser sends a guard, with every way it may write the address in its answer. */
const REQUESTS = [
  { method: "CONNECT", target: "shop.example:443", uris: ["shop.example:443"] },
  { method: "CONNECT", target: "[::1]:5173", uris: ["[::1]:5173"] },
  { method: "GET", target: "http://wiki.corp/", uris: ["/", "http://wiki.corp/"] },
  {
    method: "GET",
    target: 'http://wiki.corp/a?q="b\\c",d=1',
    uris: ['/a?q="b\\c",d=1', 'http://wiki.corp/a?q="b\\c",d=1'],
  },
  { method: "POST", target: "http://wiki.corp/", uris: ["/", "http://wiki.corp/"] },
];

describe("a guard's Digest sign-in", () => {
  it("takes an answer only with its password, its nonce and the request the answer was made for", () => {
    const answersFor = REQUESTS.flatMap(({ method, uris }) => uris.map((uri) => ({ method, uri })));
    let cases = 0;
    for (const request of REQUESTS)
      for (const made of answersFor)
        for (const password of [PASSWORD, "a guess", ""])
          for (const username of [USER, "someone"])
            for (const from of ["this guard", "another guard", "nobody"] as const) {
              const guard = new GuardSignIn(USER, PASSWORD);
              const nonce = {
                "this guard": () => nonceIn(guard.challenges().join("\r\n")),
                "another guard": () =>
                  nonceIn(new GuardSignIn(USER, PASSWORD).challenges().join("\r\n")),
                nobody: () => "",
              }[from]();
              const said = guard.judge({
                method: request.method,
                target: request.target,
                header: digestHeader({ ...made, username, password, nonce, count: 1 }),
              });
              const own =
                password === PASSWORD &&
                username === USER &&
                made.method === request.method &&
                request.uris.includes(made.uri);
              expect(said, JSON.stringify({ request, made, password, username, from })).toBe(
                !own ? "refused" : from === "this guard" ? "signed-in" : "stale",
              );
              cases += 1;
            }
    // 5 requests x 8 answers x 3 passwords x 2 names x 3 nonces.
    expect(cases).toBe(5 * 8 * 3 * 2 * 3);
  });

  it("takes each count of a nonce once, in every order of up to 6 answers over 4 counts", () => {
    const COUNTS = [1, 2, 3, 4];
    let orders = 0;
    const guard = new GuardSignIn(USER, PASSWORD);
    const target = "shop.example:443";
    for (let order = 0; order < COUNTS.length ** 6; order += 1) {
      const nonce = nonceIn(guard.challenges().join("\r\n"));
      const taken = new Set<number>();
      for (let at = 0; at < 6; at += 1) {
        const count = COUNTS[Math.floor(order / COUNTS.length ** at) % COUNTS.length] ?? 1;
        const header = digestHeader({
          username: USER,
          password: PASSWORD,
          nonce,
          method: "CONNECT",
          uri: target,
          count,
        });
        const said = guard.judge({ method: "CONNECT", target, header });
        expect(said, `order ${order}, answer ${at}`).toBe(taken.has(count) ? "stale" : "signed-in");
        taken.add(count);
      }
      orders += 1;
    }
    expect(orders).toBe(4 ** 6);
  });

  it("takes no answer with a parameter missing, changed or named twice", () => {
    const guard = new GuardSignIn(USER, PASSWORD);
    const target = "shop.example:443";
    const answer = (over: Partial<DigestAnswer> = {}): string =>
      digestHeader({
        username: USER,
        password: PASSWORD,
        nonce: nonceIn(guard.challenges().join("\r\n")),
        method: "CONNECT",
        uri: target,
        count: 1,
        ...over,
      });
    const judge = (header: string) => guard.judge({ method: "CONNECT", target, header });
    expect(judge(answer())).toBe("signed-in");
    for (const name of [
      "username",
      "realm",
      "nonce",
      "uri",
      "algorithm",
      "response",
      "qop",
      "nc",
      "cnonce",
    ]) {
      const parameter = new RegExp(`\\b${name}=("[^"]*"|[^,]+)(, )?`);
      expect(judge(answer().replace(parameter, "")), `without ${name}`).toBe("refused");
      expect(judge(answer().replace(parameter, `${name}="0", `)), `another ${name}`).toBe(
        "refused",
      );
      expect(judge(`${answer()}, ${parameter.exec(answer())?.[0]}`), `two of ${name}`).toBe(
        "refused",
      );
    }
  });

  // A browser that gives up a request never sends its count, and the kept
  // profile's guard lives as long as the app.
  it("goes on taking new counts past ones that never came, and none of those once far behind", () => {
    const guard = new GuardSignIn(USER, PASSWORD);
    const nonce = nonceIn(guard.challenges().join("\r\n"));
    const target = "shop.example:443";
    const judge = (count: number) =>
      guard.judge({
        method: "CONNECT",
        target,
        header: digestHeader({
          username: USER,
          password: PASSWORD,
          nonce,
          method: "CONNECT",
          uri: target,
          count,
        }),
      });
    for (let count = 2; count <= 3_000; count += 1) {
      if (count % 2 === 0) expect(judge(count), String(count)).toBe("signed-in");
    }
    expect(judge(1)).toBe("stale");
    expect(judge(2_999)).toBe("signed-in");
    expect(judge(2_999)).toBe("stale");
  });
});
