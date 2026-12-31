import { existsSync, readFileSync } from "node:fs";
import { Writable } from "node:stream";
import type { AdminOffer, AdminResult } from "@shared/adminStep";
import { afterEach, expect, it, vi } from "vitest";
import type { OwnKey } from "../devices/ownKey";
import type { runSsh } from "../devices/ssh";
import { sshStep } from "./sshStep";

/**
 * Who hears the typed password, over every order of answers
 * (docs/required-actions.md, "Running from another computer"): it signs in
 * only where every key was refused and passwords are taken, once, over a
 * connection that checks the first mate's own host key, and is erased. The
 * exchange with a real SSH server is `sshStepSignIn.integration.test.ts`.
 */
const platform = vi.hoisted(() => ({ is: "darwin" }));
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  hostPlatform: () => platform.is,
}));
const run = vi.hoisted(() => vi.fn<typeof runSsh>());
vi.mock("../devices/ssh", async (original) => ({
  ...(await original<typeof import("../devices/ssh")>()),
  runSsh: run,
}));
afterEach(() => run.mockReset());

const PASSWORD = "invented-pw-91be";
const HOST_KEY = "AAAAC3NzaC1lZDI1NTE5AAAAIK0e7+7n5s0Q3m3v7wq1s9k1o3Yd0V5lqS0nq8o0k0aQ";
const own: OwnKey = { privatePath: "/own/id_ed25519", publicLine: "ssh-ed25519 AAAA infinitary" };
const offer: AdminOffer = {
  deviceId: "laptop",
  name: "Studio",
  address: "sam@studio.local",
  step: {
    source: { kind: "updates" },
    terminal: { command: "true", on: ["this-mac"] },
    platform: "darwin",
    user: "sam",
    key: { type: "ssh-ed25519", publicKey: HOST_KEY, line: "" },
  },
};

// What OpenSSH 10 says at LogLevel=ERROR when each of these ends a connection.
const SAID = {
  refused: "sam@studio.local: Permission denied (publickey,password,keyboard-interactive).\n",
  "keys-only": "sam@studio.local: Permission denied (publickey).\n",
  "too-many":
    "Received disconnect from 192.0.2.7 port 22:2: Too many authentication failures\nDisconnected from 192.0.2.7 port 22\n",
  "other-host":
    "No ED25519 host key is known for studio.local and you have requested strict checking.\nHost key verification failed.\n",
  offline: "ssh: connect to host studio.local port 22: Connection refused\n",
  closed: "Connection closed by 192.0.2.7 port 22\n",
  stalled: "",
} as const;
type Answer = keyof typeof SAID | "in";
const KEY_ANSWERS: Answer[] = [...(Object.keys(SAID) as (keyof typeof SAID)[]), "in"];
/** The password connection asks once unless `unasked`; `second-question` asks again, as for a code. */
const PASSWORD_ANSWERS = [...KEY_ANSWERS, "second-question", "unasked"] as const;
type PasswordAnswer = (typeof PASSWORD_ANSWERS)[number];

const LETS_NEXT_TRY: Answer[] = ["refused", "keys-only", "too-many"];
const REASON: Record<Exclude<Answer, "in" | "refused" | "keys-only" | "too-many">, AdminResult> = {
  "other-host": "host-key",
  offline: "offline",
  closed: "timeout",
  stalled: "timeout",
};

type Case = {
  ownKey: Answer | null;
  person: Answer;
  password: PasswordAnswer;
  typed: boolean;
  windows: boolean;
};

function* cases(): Generator<Case> {
  for (const ownKey of [null, ...KEY_ANSWERS])
    for (const person of KEY_ANSWERS)
      for (const password of PASSWORD_ANSWERS)
        for (const typed of [true, false])
          for (const windows of [true, false]) yield { ownKey, person, password, typed, windows };
}

/** Worked out from the rule, by which connection decides. */
function expected(each: Case): { signIns: string[]; result: AdminResult } {
  const signIns: string[] = [];
  let last: Answer | undefined;
  for (const [name, answer] of [
    ["own", each.ownKey],
    ["person", each.person],
  ] as const) {
    if (!answer) continue;
    signIns.push(name);
    if (answer === "in") return { signIns, result: "done" };
    if (!LETS_NEXT_TRY.includes(answer)) {
      const reason = REASON[answer as keyof typeof REASON];
      return { signIns, result: last && reason === "offline" ? "timeout" : reason };
    }
    last = answer;
  }
  if (last === "keys-only") return { signIns, result: "no-passwords" };
  if (!each.typed || each.windows) return { signIns, result: "refused" };
  signIns.push("password");
  const result: Record<PasswordAnswer, AdminResult> = {
    in: "done",
    refused: "password",
    "too-many": "password",
    "keys-only": "no-passwords",
    "second-question": "no-passwords",
    unasked: "no-passwords",
    "other-host": "host-key",
    offline: "no-passwords",
    closed: "timeout",
    stalled: "timeout",
  };
  return { signIns, result: result[each.password] };
}

it("types the password to sign in only after every key was refused, once, to the pinned computer", async () => {
  let tried = 0;
  for (const each of cases()) {
    tried++;
    platform.is = each.windows ? "win32" : "darwin";
    const signIns: string[] = [];
    const typedToSignIn: string[] = [];
    const typedToSudo: string[] = [];
    const sent: Buffer[] = [];
    const folders: string[] = [];
    run.mockReset();
    run.mockImplementation(async ({ options = [], env, command, stdin, onStderr, onLine }) => {
      const name = options.includes("PubkeyAuthentication=no")
        ? "password"
        : options.includes(own.privatePath)
          ? "own"
          : "person";
      signIns.push(name);
      expect(options).toContain("StrictHostKeyChecking=yes");
      const known = options.find((option) => option.startsWith("UserKnownHostsFile="))!;
      const file = known.split('"')[1]!;
      folders.push(file);
      expect(readFileSync(file, "utf8")).toContain(HOST_KEY);
      expect(!!env?.SSH_ASKPASS).toBe(name === "password");

      let hears: string[] = [];
      const sink = new Writable({
        write(chunk: Buffer, _encoding, done) {
          if (chunk.toString().startsWith(PASSWORD)) sent.push(chunk);
          hears.push(chunk.toString());
          done();
        },
      });
      const input = stdin!(
        sink,
        Object.assign(() => {}, { end: () => {} }),
      );
      let stderr = "";
      const say = (text: string) => {
        stderr += text;
        onStderr?.(stderr);
      };
      const answer =
        name === "own" ? each.ownKey! : name === "person" ? each.person : each.password;
      if (name === "password" && !["unasked", "offline", "other-host", "closed"].includes(answer)) {
        const line = /infinitary:askpass=[0-9a-f]+/.exec(readFileSync(env!.SSH_ASKPASS!, "utf8"))!;
        hears = typedToSignIn;
        say(`${line[0]}\n`);
        if (answer === "second-question") say(`${line[0]}\n`);
      }
      const ends = async (code: number | null, stopped?: "inactive") => {
        sink.destroy();
        await input;
        return { code, stdout: "", stderr, ...(stopped ? { stopped } : {}) };
      };
      if (answer === "stalled") return ends(null, "inactive");
      if (answer !== "in") {
        say(SAID[answer === "second-question" || answer === "unasked" ? "refused" : answer]);
        return ends(255);
      }
      const activity = Object.assign(() => {}, { end: () => {} });
      const id = /ready:([0-9a-f-]+)/.exec(command!.at(-1)!)![1]!;
      if (each.typed) {
        onLine?.(`verifying:${id}`, activity);
        hears = typedToSudo;
        say(`password:${id}`);
      }
      hears = [];
      onLine?.(`ready:${id}`, activity);
      await input;
      onLine?.(`running:${id}`, activity);
      return { code: 0, stdout: "", stderr };
    });

    const bytes = Buffer.from(each.typed ? PASSWORD : "");
    const { result } = await sshStep(
      { program: "ssh", args: [] },
      offer,
      bytes,
      async () => true,
      each.ownKey ? [own] : [],
    );
    const should = expected(each);
    const where = JSON.stringify(each);
    expect({ signIns, result }, where).toEqual(should);
    const asked =
      signIns.includes("password") &&
      !["unasked", "offline", "other-host", "closed"].includes(each.password);
    expect(typedToSignIn, where).toEqual(asked ? [`${PASSWORD}\n`] : []);
    expect(typedToSudo, where).toEqual(each.typed && result === "done" ? [`${PASSWORD}\n`] : []);
    expect(
      [bytes, ...sent].every((held) => held.every((byte) => byte === 0)),
      where,
    ).toBe(true);
    expect(folders.some(existsSync), where).toBe(false);
  }
  // Nine answers for the own key (none held included), eight for the person's, ten for the password.
  expect(tried).toBe(9 * 8 * 10 * 2 * 2);
});
