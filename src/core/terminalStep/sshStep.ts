import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import {
  type AdminOffer,
  type AdminResult,
  type AdminStep,
  singlePassword,
} from "@shared/adminStep";
import { REMOTE_LOGIN_TIME_LIMIT_MS } from "@shared/remoteLogin";
import { hostTrustSshOptions, knownHostsLine } from "../devices/hostTrust";
import { type OwnKey, ownKeySshOptions } from "../devices/ownKey";
import { runSsh, SSH_FAILED, SSH_OPTIONS, type SshProgram, type SshResult } from "../devices/ssh";
import { passwordMethods, passwordSshOptions, writeAskpass } from "../devices/sshPassword";
import { sshRefusal } from "../devices/sshRefusal";
import { writeSecret } from "../devices/ubuntuPackage";
import { hostPlatform } from "../platform";
import { refuseUnprintable, shellQuote } from "./wrapper";

/**
 * sudo -v and the reviewed command must have the same parent for sudo's
 * non-tty timestamp. eval takes exactly one quoted word. No command, even
 * one that reads stdin itself, inherits the password or permission pipe.
 */
function script({ terminal, user }: AdminStep, password: boolean, id: string): string {
  refuseUnprintable(terminal);
  const { command, folder, version } = terminal;
  // i18n-exempt: shell syntax and private protocol markers
  return [
    `test "$(id -un)" = ${shellQuote(user)} || exit 1`,
    ...(password
      ? [
          // NixOS installs its setuid wrapper outside /usr/bin. Never search the login PATH for the password reader.
          "if test -x /usr/bin/sudo; then verifier=/usr/bin/sudo; else verifier=/run/wrappers/bin/sudo; fi",
          `printf '%s\\n' verifying:${id}`,
          `"$verifier" -k </dev/null || exit 1`,
          `trap '"$verifier" -k </dev/null' EXIT`,
          `LC_ALL=C "$verifier" -S -p 'password:'${shellQuote(id)} -v || exit 1`,
        ]
      : []),
    `printf '%s\\n' ready:${id}`,
    `IFS= read -r permit && test "$permit" = run:${id} || exit 1`,
    "exec </dev/null",
    ...(folder ? [`cd ${shellQuote(folder)} || exit 1`] : []),
    ...(version
      ? [
          `test "$(git rev-parse HEAD)" = ${shellQuote(version)} || exit 1`,
          `edits=$(git status --porcelain) && test -z "$edits" || exit 1`,
        ]
      : []),
    `printf '%s\\n' running:${id}`,
    `eval ${shellQuote(command)} >/dev/null 2>&1`,
    `exit "$?"`,
  ].join("\n");
}

type Outcome = { result: AdminResult; exit: number | null };

/** How one connection asks to be let in. */
type SignIn = { options: readonly string[]; askpass?: ReturnType<typeof writeAskpass> };

/** What a connection that never signed in says about why, read from SSH's own fixed messages. */
function unanswered(ran: SshResult): AdminResult {
  if (ran.stopped) return "timeout";
  const refusal = sshRefusal(ran.stderr);
  // A computer that holds none of the pinned key's kind is not the one that key belongs to.
  if (
    refusal === "host-changed" ||
    refusal === "host-unknown" ||
    /no matching host key type found/.test(ran.stderr)
  )
    return "host-key";
  if (/Permission denied \(|Too many authentication failures/.test(ran.stderr)) return "refused";
  if (
    /ssh: connect to host |Could not resolve hostname|open failed: connect failed/.test(ran.stderr)
  )
    return "offline";
  return "timeout";
}

/**
 * Runs the step over the person's own SSH, signed in with the first of these
 * that computer takes: Infinitary's own keys here, whatever address they were
 * let in at; the person's own; then, only once it refused every key, the
 * typed password. An own key takes its own connection, since `-i` keeps ssh
 * from the person's default keys. Every connection checks the first mate's
 * host key before anything is typed. The password answers one sign-in and one
 * sudo prompt at most, and SSH's own words never leave this function.
 */
export async function sshStep(
  ssh: SshProgram,
  offer: AdminOffer,
  password: Uint8Array,
  authorize: () => Promise<boolean>,
  ownKeys: readonly OwnKey[] = [],
): Promise<Outcome> {
  const { step, address } = offer;
  const { key } = step;
  const secret = Buffer.from(password.buffer, password.byteOffset, password.length);
  let dir: string | undefined;
  let permitted = false;
  const ended = (result: AdminResult): Outcome => ({
    result: permitted ? "unknown" : ssh.remoteAccessSignal?.().aborted ? "changed" : result,
    exit: null,
  });
  try {
    if (!key || step.platform === "win32" || !singlePassword(secret))
      return { result: "changed", exit: null };
    dir = await mkdtemp(join(tmpdir(), "infinitary-step-"));
    const file = join(dir, "known_hosts");
    await writeFile(file, `${knownHostsLine(address, key)}\n`, { mode: 0o600 });
    const pinned = hostTrustSshOptions(file, address, key);

    const connect = async ({
      options,
      askpass,
    }: SignIn): Promise<Outcome | { refused: string }> => {
      const id = randomUUID();
      const prompt = `password:${id}`;
      let sink: Writable | undefined;
      let typed = false;
      let askedMore = false;
      let verifying = false;
      let sent = false;
      let ready = false;
      let running = false;
      let changed = false;
      let close = () => {};
      const ran = await runSsh({
        ssh,
        address,
        // Verbose SSH repeats the command, including the prompt, on stderr. A
        // multiplexed socket would skip the host key check on this connection.
        options: [
          ...options.filter((option) => option !== "-v"),
          "-o",
          "ControlPath=none",
          "-o",
          "LogLevel=ERROR",
          ...pinned,
        ],
        ...(askpass ? { env: askpass.env } : {}),
        command: ["/bin/sh", "-c", script(step, !!secret.length, id)],
        idleTimeoutMs: 30_000,
        timeoutMs: step.source.kind === "terminal" ? REMOTE_LOGIN_TIME_LIMIT_MS : 150_000,
        stdin: (input) =>
          new Promise<void>((resolve) => {
            sink = input;
            close = resolve;
            input.once("close", resolve);
          }),
        onStderr: (text) => {
          if (!sink || ready || !secret.length) return;
          if (askpass && !verifying && !sent) {
            const asked = text.split(`${askpass.line}\n`).length - 1;
            // A second question, such as a one-time code, is never the password's to answer.
            if (asked > 1) {
              askedMore = true;
              return close();
            }
            if (asked && !typed) {
              typed = true;
              void writeSecret(secret, sink).catch(close);
              return;
            }
          }
          if (sent) {
            if (text.indexOf(prompt) !== text.lastIndexOf(prompt)) close();
            return;
          }
          // sudo-rs keeps PAM's question. Matching just the nonce could answer a
          // different challenge if the stream split immediately before the bracket.
          const line = text.slice(text.lastIndexOf("\n") + 1);
          // i18n-exempt: sudo-rs's C-locale password prompt, never displayed
          if (line !== prompt && line !== `[sudo: ${prompt}] Password: `) return;
          sent = true;
          void writeSecret(secret, sink).catch(close);
          secret.fill(0);
        },
        onLine: (line, activity) => {
          if (line === `verifying:${id}`) verifying = true;
          if (line === `running:${id}` && permitted) running = true;
          if (!ready && line === `ready:${id}`) {
            activity.end();
            ready = true;
            secret.fill(0);
            void authorize()
              .then((ok) => {
                if (!ok) changed = true;
                else if (sink?.writable) {
                  permitted = true;
                  sink.write(`run:${id}\n`);
                }
              })
              .catch(() => {
                changed = true;
              })
              .finally(close);
          }
          return false;
        },
      });
      if (changed) return { result: "changed", exit: null };
      const signedIn = verifying || sent || ready;
      if (verifying && !ready && ran.stopped === "inactive") return ended("password");
      if (ran.stopped || ran.code === null || ran.code === SSH_FAILED) {
        if (signedIn) return ended("timeout");
        const why = unanswered(ran);
        if (why !== "refused" || permitted) return ended(why);
        if (!typed) return { refused: ran.stderr };
        // Still offering a password after one means it was the wrong one; a question
        // after it, or only other ways in left, asks for more than a password.
        const more = askedMore || passwordMethods(ran.stderr)?.length === 0;
        return ended(more ? "no-passwords" : "password");
      }
      // A shell that ends before sudo's check or the go-ahead is another account's.
      if (!running) return ended(signedIn && !ready ? "password" : "changed");
      return { result: ran.code === 0 ? "done" : "failed", exit: ran.code };
    };

    const keys: SignIn[] = [
      ...(ownKeys.length
        ? [
            {
              options: [
                ...SSH_OPTIONS,
                ...ownKeys.flatMap(ownKeySshOptions),
                "-o",
                "IdentityAgent=none",
                "-o",
                "PubkeyAuthentication=yes",
                "-o",
                "PreferredAuthentications=publickey",
              ],
            },
          ]
        : []),
      { options: SSH_OPTIONS },
    ];
    let said = "";
    for (const signIn of keys) {
      const outcome = await connect(signIn);
      if ("result" in outcome) {
        // One that refused a key a moment ago is not off, whatever stands in the way now.
        return said && outcome.result === "offline" ? ended("timeout") : outcome;
      }
      said = outcome.refused;
    }
    const methods = passwordMethods(said);
    if (methods?.length === 0) return ended("no-passwords");
    // On Windows no program of the app's own can hand ssh.exe a password.
    if (!secret.length || hostPlatform() === "win32") return ended("refused");
    const outcome = await connect({
      options: passwordSshOptions(methods),
      askpass: writeAskpass(dir),
    });
    if ("result" in outcome && outcome.result !== "offline") return outcome;
    // Never asked for it, or reachable only through the proxy a typed password never takes.
    return ended("no-passwords");
  } catch {
    return ended("timeout");
  } finally {
    secret.fill(0);
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
