import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { KEY_FORMATS } from "./keyFormats";
import { ON_SCREEN_HINT, onScreenDetails, PrivateDetailFinder } from "./privateDetails";

/**
 * The Share panel finds private details in a card's words and hides them (docs/card-links.md, "The Share panel"). Code
 * and style rules are not addresses, and a path that ends a sentence keeps the sentence's period out of it, so hiding
 * it never takes words the card needs (review of the share panel change).
 */

const finder = new PrivateDetailFinder(["Studio Mac"]);
const found = (text: string) => finder.find(text).map(({ kind, text }) => [kind, text]);

describe("private details in a card's words", () => {
  it.each([
    "Read it with std::fs and build it with Vec::new.",
    "Call self::create from the module.",
    "Call codec::b64 to read the token.",
    ".card::after { content: ''; } a::before { color: red; }",
  ])("finds no network address in code or a style rule: %s", (text) => {
    expect(found(text)).toEqual([]);
  });

  it("still finds IPv6 addresses that stand apart", () => {
    expect(found("The relay answered on fe80::1 and on 2001:db8:85a3:0:0:8a2e:370:7334.")).toEqual([
      ["address", "fe80::1"],
      ["address", "2001:db8:85a3:0:0:8a2e:370:7334"],
    ]);
  });

  it("leaves a sentence's last period or comma out of a path", () => {
    expect(
      found(
        "The log is in /Users/sam/Library/Logs/build.log. The copy is at ~/notes/plan.md, and C:\\Users\\sam\\plan.txt.",
      ),
    ).toEqual([
      ["path", "/Users/sam/Library/Logs/build.log"],
      ["path", "~/notes/plan.md"],
      ["path", "C:\\Users\\sam\\plan.txt"],
    ]);
    expect(found("Open file:///Users/sam/plan.md.")).toEqual([
      ["path", "file:///Users/sam/plan.md"],
    ]);
  });
});

/**
 * The screen hides emails, numbered network addresses and keys, and only those (docs/private-details.md): the
 * captain's words were "only information that when exposed can be used to affect the user. like email, ip address,
 * keys etc. user’s first name, local machine names, user name etc are fine".
 */
const onScreen = (text: string) => onScreenDetails(text).map(({ kind, text }) => [kind, text]);

describe("details hidden on screen", () => {
  it("hides emails, numbered addresses and keys", () => {
    expect(
      onScreen(
        "Write to sam.rivera@example.com from 192.168.1.20 or fd7a:115c:a1e0::1, signed with sk-ant-api03-Zq8rT2vW9xYb4NcLm7Pd.",
      ),
    ).toEqual([
      ["email", "sam.rivera@example.com"],
      ["address", "192.168.1.20"],
      ["address", "fd7a:115c:a1e0::1"],
      ["key", "sk-ant-api03-Zq8rT2vW9xYb4NcLm7Pd"],
    ]);
  });

  it.each([
    "Sam’s MacBook Pro answered.",
    "Connect to sam@studio-mac.local on port 22.",
    "Connect to sam@studio-mac.local.",
    "Open studio-mac.local or nas.lan.",
    "The draft sits in ~/Projects/studio-site and /Users/sam/notes.md.",
    "Version 1.4.2 shipped at 09:05 and 10:30:12.",
    "Read it with std::fs.",
  ])("leaves names, computers, paths, versions and times drawn: %s", (text) => {
    expect(onScreen(text)).toEqual([]);
  });

  // A fork's build of 0.8.21 is named 0.8.21.1 (own-main-build/README.md); the screen hid it as an address.
  it("leaves a four-number version under 0. drawn, and hides the one address there", () => {
    expect(onScreen("Stable 0.8.21.1. It listens on 0.0.0.0, not 10.8.21.1.")).toEqual([
      ["address", "0.0.0.0"],
      ["address", "10.8.21.1"],
    ]);
  });

  it("hides an IPv6 address that a colon follows", () => {
    expect(onScreen("It answered on fd7a:115c:a1e0::1: then stopped.")).toEqual([
      ["address", "fd7a:115c:a1e0::1"],
    ]);
  });

  it("hides an IPv6 address one colon after a word, and an IPv4 address with a leading zero", () => {
    expect(onScreen("It said addr:fe80::1, host:2001:db8::1 and 192.168.01.20.")).toEqual([
      ["address", "fe80::1"],
      ["address", "2001:db8::1"],
      ["address", "192.168.01.20"],
    ]);
  });

  /** One made-up sample in each key format the app knows; the record's type fails the typecheck for a format added without one. */
  const KEY_SAMPLES: Record<keyof typeof KEY_FORMATS, string> = {
    anthropic: "sk-ant-api03-Zq8rT2vW9xYb4NcLm7Pd",
    openai: "sk-proj-Hd72kLq9Wm3xT5vB",
    xai: "xai-Lm4Pq8Rt2Vw6Yz0Bc3Df",
    github: "ghr_A1b2C3d4E5f6G7h8I9j0",
    githubPat: "github_pat_11ABCDEFG0aBcDeFgHiJkL",
    // Joined so the repository host's secret scanning does not take this made-up sample for a real token.
    gitlab: ["glpat", "Xy7Zw3Vu9Ts1Rq5Po2Nm"].join("-"),
    atlassian: "ATATT3xFfGF0Tq9wE8rT7yU6iO5p",
    privateKey:
      "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----",
    awsKeyId: "AKIAIOSFODNN7EXAMPLE",
    slack: "xoxp-1234567890-abcdefghij",
    googleClientSecret: "GOCSPX-Ab3dEf6hIj9kLm2nOp5qRs8t",
    googleApiKey: "AIzaSyD4f8Gh2Jk6Lm0Np4Qr8St2Vw6Xy0Za3Bc",
  };

  it.each(Object.entries(KEY_SAMPLES))("hides a %s key", (_name, key) => {
    expect(ON_SCREEN_HINT.test(key)).toBe(true);
    expect(onScreen(`It printed ${key} in the log.`)).toEqual([["key", key]]);
  });

  /**
   * A follow-up to the listing check found that a whole key headed BEGIN PRIVATE KEY, the form cloud consoles and
   * openssl genpkey write, stayed readable while a typed one was hidden. Keys made here, so no file holds one.
   */
  it("hides a whole private key whose header names no type, on screen and in a shared card", () => {
    const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString()
      .trimEnd();
    // A downloaded service account file holds the same key as one JSON string, its line breaks written as \n.
    for (const key of [pem, JSON.stringify(pem).slice(1, -1)]) {
      expect(key).toMatch(/^-----BEGIN PRIVATE KEY-----/);
      expect(onScreen(`It printed ${key} in the log.`)).toEqual([["key", key]]);
      expect(found(`It printed ${key} in the log.`)).toEqual([["key", key]]);
    }
  });

  it("hides an email inside a path and leaves the rest of the path drawn", () => {
    expect(onScreen("Saved to ~/mail/sam@example.com/inbox")).toEqual([
      ["email", "sam@example.com"],
    ]);
  });
});

/**
 * Formal verification, property test: in any text built from realistic words and planted details, every planted
 * email, numbered address and key lies inside a hidden range, and nothing else is hidden. The planted positions are
 * known from how the text was built, never read back from the code under test. A private key is planted under every
 * header its file may carry, and public keys and certificates, which are no secret, stand among the plain words.
 */
describe("every counted detail lies in a hidden range", () => {
  const SEED = 16015;
  const CASES = 3000;
  function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const next = random(SEED);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const run = (alphabet: string, min: number, max: number) => {
    let out = "";
    const length = min + Math.floor(next() * (max - min + 1));
    for (let i = 0; i < length; i++) out += pick([...alphabet]);
    return out;
  };
  const LOWER = "abcdefghijklmnopqrstuvwxyz";
  const ALNUM = `${LOWER}ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789`;
  const HEX = "0123456789abcdef";
  const octet = () => String(Math.floor(next() * 256));
  // No computer's address starts with 0, so such numbers are drawn as a version.
  const firstOctet = () => String(1 + Math.floor(next() * 255));
  const group = () => run(HEX, 1, 4);
  const PLANTED: Record<string, () => string> = {
    email: () =>
      `${run(`${LOWER}0123456789éü`, 1, 8)}${pick(["", ".", "+", "_"])}${run(LOWER, 1, 6)}@${run(`${LOWER}ü`, 1, 8)}${pick(["", `-${run(LOWER, 1, 4)}`])}.${pick(["com", "io", "de", "co.uk", "example", "studio"])}`,
    ipv4: () => [firstOctet(), octet(), octet(), octet()].join("."),
    ipv6Full: () => Array.from({ length: 8 }, group).join(":"),
    ipv6Short: () => `${group()}:${group()}::${group()}`,
    anthropic: () => `sk-ant-api03-${run(ALNUM, 12, 40)}`,
    openai: () => `sk-proj-${run(ALNUM, 10, 40)}`,
    github: () => `${pick(["ghp_", "gho_", "ghs_"])}${run(ALNUM, 20, 36)}`,
    aws: () => `AKIA${run("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 16, 16)}`,
    slack: () => `xoxb-${run(`${ALNUM}`, 10, 30)}`,
    google: () => `AIza${run(ALNUM, 35, 35)}`,
    // Every header a private key file carries, the one naming no type included, with its line breaks as they are or
    // written as \n in a JSON file.
    privateKey: () => {
      const type = pick(["", "RSA ", "EC ", "DSA ", "OPENSSH ", "ENCRYPTED "]);
      const body = Array.from({ length: 1 + Math.floor(next() * 4) }, () =>
        run(`${ALNUM}+/`, 64, 64),
      );
      return [
        `-----BEGIN ${type}PRIVATE KEY-----`,
        ...body,
        `-----END ${type}PRIVATE KEY-----`,
      ].join(pick(["\n", "\r\n", "\\n"]));
    },
  };
  const FILLER = [
    "Sam’s MacBook Pro",
    "sam@studio-mac.local",
    "nas.lan",
    "~/Projects/studio-site",
    "/Users/sam/notes.md",
    "version 1.4.2",
    "at 09:05",
    "std::fs",
    "Kun",
    "the invoice",
    "Zürich",
    "東京",
    "a::before",
    "3.5",
    "port 22",
    "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE=\n-----END PUBLIC KEY-----",
    "-----BEGIN CERTIFICATE-----\nMIIBtjCCAVugAwIBAgITBmyf1XSXNmY\n-----END CERTIFICATE-----",
  ];
  const SEPARATORS = [" ", ", ", ". ", " (", ") ", "\n", " <", "> ", ": "];

  it(`holds for ${CASES} texts, seed ${SEED}`, () => {
    for (let round = 0; round < CASES; round++) {
      let text = "";
      const planted: { start: number; end: number; text: string }[] = [];
      const pieces = 1 + Math.floor(next() * 6);
      for (let i = 0; i < pieces; i++) {
        text += pick(SEPARATORS);
        if (next() < 0.5) {
          const detail = pick(Object.values(PLANTED))();
          planted.push({ start: text.length, end: text.length + detail.length, text: detail });
          text += detail;
        } else text += pick(FILLER);
      }
      text += pick(SEPARATORS);
      const hidden = onScreenDetails(text).map(({ start, end, text }) => ({ start, end, text }));
      expect(hidden, JSON.stringify(text)).toEqual(planted);
    }
  });
});
