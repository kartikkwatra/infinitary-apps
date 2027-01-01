import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo, Socket } from "node:net";
import { join } from "node:path";
import type { Settings } from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { seedAccountRegistry, seedAccountStore } from "../../../tests/e2e/accountFixtures";
import {
  claudeOwnFolderHome,
  sdkBundledClaudeClient,
  writeMockClaudeClient,
} from "../../../tests/e2e/mockClaudeClient";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type Reply,
  type StubApi,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { collectorTlsFixture } from "../../../tests/helpers/collectorTlsFixture";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seatSpec } from "../../../tests/helpers/seatSession";
import { runClientInstaller } from "../accounts/clientSetup";
import { startComputerAccounts } from "../helper/accounts";
import { captureLoginPath, loginPathCapture, resetLoginPathForTests } from "../hostEnv";
import { writeLoginShellStub } from "../loginShellStub";
import { questionSessionSpec } from "../session/questionSession";
import type { SessionEvent, SessionSpec } from "../session/session";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import type { ClaudeCallCost } from "./claudeCallUsage";
import { readClaudeClientVersion, runClaude } from "./claudeCli";
import { ClaudeCostReports } from "./claudeCostReports";
import { claudePersonSetupDeps } from "./claudePersonEnv";
import { resetStoreLeasesForTest } from "./claudeStoreLease";
import { askClaudeUsage, CLAUDE_USAGE_READ } from "./claudeUsageRead";
import { createClaudeSessionFactory } from "./session";

/**
 * Every Claude client the app starts uses the proxy and certificate
 * authority in the person's own Claude Code settings
 * (infinitary-labs/infinitary-apps#1821: a turn went straight to the
 * provider and nothing said so), and the privacy choices they made for
 * Claude Code (the second group below).
 *
 * The client is the real one, boxed by the e2e stub. Its provider is a name
 * that never resolves (`.invalid`, RFC 2606), served over HTTPS under an
 * authority no computer trusts and reachable only through the stand-in
 * proxy, which asks for a password: a turn that finishes went through the
 * proxy and trusted the authority, and one that skips either goes nowhere.
 */
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const PROVIDER = "provider.invalid";
const SITE = "docs.site.invalid";
const PASSWORD = "proxy-password-5e1d";
const SIGN_IN = `dev:${PASSWORD}`;
const MODEL = "claude-haiku-4-5";

/**
 * Every switch Claude Code's data usage page names for what it sends home,
 * with the older names it still reads (checked on 2.1.358).
 */
const PRIVACY_CHOICES = [
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
  "DISABLE_TELEMETRY",
  "DO_NOT_TRACK",
  "DISABLE_ERROR_REPORTING",
  "CLAUDE_CODE_DISABLE_FEATURE_FLAGS",
  "DISABLE_GROWTHBOOK",
  "DISABLE_FEEDBACK_COMMAND",
  "DISABLE_BUG_COMMAND",
  "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY",
  "CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL",
];

let api: StubApi;
let proxy: Awaited<ReturnType<typeof startProxy>>;

/** A company proxy: CONNECT for the provider, plain requests recorded and refused, both signed in. */
async function startProxy(upstream: string) {
  const tls = collectorTlsFixture(scratchDir("infinitary-claude-network-ca-"), PROVIDER);
  const targets: string[] = [];
  const sockets = new Set<Socket>();
  const provider = createHttpsServer(
    { key: tls.serverKey, cert: tls.serverCert, ALPNProtocols: ["http/1.1"] },
    (req: IncomingMessage, res: ServerResponse) => {
      const out = httpRequest(
        new URL(req.url ?? "/", upstream),
        { method: req.method, headers: { ...req.headers, host: new URL(upstream).host } },
        (back) => {
          res.writeHead(back.statusCode ?? 502, back.headers);
          back.pipe(res);
        },
      );
      out.on("error", () => res.destroy());
      req.pipe(out);
    },
  );
  const signedIn = (req: IncomingMessage) =>
    req.headers["proxy-authorization"] === `Basic ${Buffer.from(SIGN_IN).toString("base64")}`;
  const server: Server = createServer((req, res) => {
    targets.push(new URL(req.url ?? "/", "http://no-target").host);
    res.writeHead(403).end();
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  });
  server.on("connect", (req, socket: Socket) => {
    targets.push(req.url ?? "");
    if (!signedIn(req)) socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
    else if (req.url !== `${PROVIDER}:443`) socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    else {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      provider.emit("connection", socket);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const at = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    /** The keys as a person writes them in their settings file's `env`. */
    settings: {
      HTTPS_PROXY: `http://${SIGN_IN}@${at}`,
      HTTP_PROXY: `http://${SIGN_IN}@${at}`,
      NODE_EXTRA_CA_CERTS: tls.caPath,
    },
    targets,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** The client's own report names each call by the provider's request id. */
const sayAye: Reply = (request, res) => {
  res.setHeader("request-id", `req_network_${request.n}`);
  answerText(request, res, "Aye.");
};

beforeAll(async () => {
  api = await startStubApi((body) => (body.system ?? []).length > 0);
  api.answer(sayAye);
  proxy = await startProxy(api.url);
});

afterAll(async () => {
  await proxy.close();
  await api.close();
});

const stores: SessionRecordStore[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  resetLoginPathForTests();
  resetStoreLeasesForTest();
  await Promise.all(stores.splice(0).map((store) => store.flushed()));
});

/**
 * A throwaway HOME whose own Claude Code settings file holds `env` and
 * `others`, and whose login shell exports nothing.
 */
function homeWith(env: Record<string, string> | undefined, others: Settings = {}): string {
  const home = scratchDir("infinitary-claude-network-home-");
  const own = join(home, ".claude");
  mkdirSync(own, { recursive: true });
  if (env) writeFileSync(join(own, "settings.json"), JSON.stringify({ ...others, env }));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", own);
  // A developer's own choice must not stand in for the one under test.
  for (const key of PRIVACY_CHOICES) vi.stubEnv(key, undefined);
  loginShellExporting({});
  return home;
}

/** The person's login shell from here on, not asked yet: it exports `exported` after `seconds`. */
function loginShellExporting(exported: Record<string, string>, seconds = 0): void {
  const { shell } = writeLoginShellStub(scratchDir("infinitary-claude-network-shell-"), {
    interactive: [
      `sleep ${seconds}`,
      ...Object.entries(exported).map(([key, value]) => `export ${key}=${value}`),
    ].join("\n"),
  });
  vi.stubEnv("SHELL", shell);
  resetLoginPathForTests();
}

/** A client in front of `client` that keeps the privacy choices in each start's environment. */
function recordingClient(home: string, client: string) {
  const dir = join(home, "starts");
  mkdirSync(dir);
  const path = join(home, "recording-client");
  // Moved into place whole, since a start may be read while another begins.
  writeFileSync(
    path,
    `#!/bin/sh\nenv > '${home}'/start-$$\nmv '${home}'/start-$$ '${dir}'/$$\nexec '${client}' "$@"\n`,
  );
  chmodSync(path, 0o755);
  return {
    client: path,
    choices: () =>
      readdirSync(dir).map((start) => choicesIn(readFileSync(join(dir, start), "utf8"))),
  };
}

function choicesIn(printed: string): Record<string, string> {
  return Object.fromEntries(
    printed
      .split("\n")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const)
      .filter(([key]) => PRIVACY_CHOICES.includes(key)),
  );
}

type Role = "crewmate" | "first mate" | "question";

function specFor(role: Role, home: string): SessionSpec {
  const binding = { backend: "claude" as const, accountId: "acct_claude_network" };
  const model = { provider: "anthropic-claude", id: MODEL };
  const cwd = join(home, "work");
  mkdirSync(cwd);
  if (role === "crewmate") return codingSpec({ binding, cwd, model });
  if (role === "first mate")
    return seatSpec({ cwd, sessionsDir: join(home, "record"), binding, model, tools: [] });
  return questionSessionSpec({ homeDir: cwd, binding, model, instruction: "Answer aye." });
}

/** One turn of `role`, wired as the home and a computer that runs work wire it. */
async function turn(
  role: Role,
  env: Record<string, string> | undefined,
  {
    address = `https://${PROVIDER}`,
    settings,
    before = () => {},
  }: { address?: string; settings?: Settings; before?: () => void } = {},
) {
  const home = homeWith(env, settings);
  before();
  const started = join(home, "client-arguments");
  const client = join(home, "client");
  writeFileSync(
    client,
    `#!/bin/sh\nprintf '%s\\n' "$@" >> '${started}'\nexec '${sdkBundledClaudeClient()}' "$@"\n`,
  );
  chmodSync(client, 0o755);
  const stub = writeMockClaudeClient(home, { turns: { baseUrl: address, maxRetries: 0, client } });
  const starts = recordingClient(home, stub);
  const launch = { PATH: process.env.PATH ?? "", HOME: home, INFINITARY_CLAUDE_CLI: starts.client };
  const logs: string[] = [];
  const priced: ClaudeCallCost[] = [];
  const receiver = new ClaudeCostReports();
  const factory = createClaudeSessionFactory({
    configDir: join(home, ".claude"),
    env: () => launch,
    clock: { now: () => Date.now(), register: () => () => {} },
    log: (line) => logs.push(line),
    records: (dir) => {
      const store = new SessionRecordStore(dir);
      stores.push(store);
      return store;
    },
    ...claudePersonSetupDeps(),
    costReportingAllowed: async () => true,
    costReports: {
      subscribe: (id, report) =>
        receiver.subscribe(id, (cost) => {
          priced.push(cost);
          report(cost);
        }),
    },
  });
  const reached = api.requests.length;
  const through = proxy.targets.length;
  const events: SessionEvent[] = [];
  const session = await factory.open(specFor(role, home));
  session.subscribe((event) => events.push(event));
  const failure = await session.prompt("Say aye.").then(
    () => undefined,
    (error: unknown) => String(error),
  );
  // The client flushes its reports as it exits.
  session.dispose();
  await session.closed();
  return {
    reached: api.requests.length - reached,
    through: proxy.targets.slice(through),
    arguments: existsSync(started) ? readFileSync(started, "utf8") : "",
    said: JSON.stringify({ logs, events, failure }),
    priced,
    choices: starts.choices(),
  };
}

describe("the proxy and certificate authority in the person's own Claude Code settings", () => {
  it.each<Role>(["crewmate", "first mate", "question"])(
    "carry a %s's turn, with the proxy's password in no log or event",
    async (role) => {
      const ran = await turn(role, proxy.settings);
      expect(ran.reached, ran.said).toBe(1);
      expect(ran.through).toContain(`${PROVIDER}:443`);
      expect(ran.arguments).toContain("--setting-sources");
      expect(ran.arguments).not.toContain(PASSWORD);
      expect(ran.said).not.toContain(PASSWORD);
    },
  );

  // The client quotes a proxy address it cannot parse whole.
  it.each<[Role, string, string]>([
    ["crewmate", "", SIGN_IN],
    ["question", "", SIGN_IN],
    // It drops a control character before it quotes the address.
    ["crewmate", " with a tab in it", SIGN_IN.replace("password", "pass\tword")],
    ["question", " with a C1 control in it", SIGN_IN.replace("password", "pass\u009bword")],
  ])(
    "keep the password of an address the client cannot parse out of a %s's logs and events%s",
    async (role, _with, signIn) => {
      const ran = await turn(role, { HTTPS_PROXY: `http://${signIn}@bad host:1` });
      expect(ran.said).toContain("Invalid proxy URL in HTTPS_PROXY");
      expect(ran.said).not.toContain(PASSWORD);
    },
  );

  // ALL_PROXY reaches a client from the environment the app was started with (docs/helper/carried-proxy.md).
  it.each([
    { name: "HTTPS_PROXY", inSettings: true },
    { name: "ALL_PROXY", inSettings: false },
    { name: "all_proxy", inSettings: false },
  ])(
    "keep the password of a $name out of what a sign-in or status run hands back",
    async ({ name, inSettings }) => {
      const address = `http://${SIGN_IN}@bad host:1`;
      const home = homeWith(inSettings ? { [name]: address } : undefined);
      if (!inSettings) vi.stubEnv(name, address);
      const client = join(home, "client");
      // The real client's own words for HTTPS_PROXY (measured on 2.1.234); run
      // bare, its sign-in status asks the computer's Keychain.
      writeFileSync(
        client,
        `#!/bin/sh\nprintf 'Invalid proxy URL in ${name}: "%s" cannot be parsed as a URL.' "$${name}" >&2\nexit 1\n`,
      );
      chmodSync(client, 0o755);
      vi.stubEnv("INFINITARY_CLAUDE_CLI", client);
      const ran = await runClaude(["auth", "status"], join(home, ".claude"));
      expect(ran.stderr).toBe(
        `Invalid proxy URL in ${name}: "[proxy address]" cannot be parsed as a URL.`,
      );
    },
  );

  it("leave a crewmate's usage reports to the app's own receiver, which no proxy reaches", async () => {
    const ran = await turn("crewmate", { ...proxy.settings, NO_PROXY: "git.example.com" });
    expect(ran.priced.length, "the turn was priced from the client's own report").toBe(1);
    expect(new Set(ran.through)).toEqual(new Set([`${PROVIDER}:443`]));
  });

  it("change nothing for a person who set neither", async () => {
    const ran = await turn("crewmate", { DISABLE_TELEMETRY: "1" }, { address: api.url });
    expect(ran.reached, ran.said).toBe(1);
    expect(ran.through).toEqual([]);
  });

  it("reach the client's sign-in, status and allowance runs", async () => {
    const home = homeWith(proxy.settings);
    const seen = join(home, "seen");
    const client = join(home, "client");
    writeFileSync(
      client,
      `#!/bin/sh\nprintf '%s|%s' "$HTTPS_PROXY" "$NODE_EXTRA_CA_CERTS" > '${seen}'\n`,
    );
    chmodSync(client, 0o755);
    vi.stubEnv("INFINITARY_CLAUDE_CLI", client);
    const expected = `${proxy.settings.HTTPS_PROXY}|${proxy.settings.NODE_EXTRA_CA_CERTS}`;
    await runClaude(["auth", "status"], join(home, ".claude"));
    expect(readFileSync(seen, "utf8")).toBe(expected);
    let idle: NodeJS.ProcessEnv | undefined;
    await askClaudeUsage({
      configDir: join(home, ".claude"),
      factory: ({ options }) => {
        idle = options.env;
        return { [CLAUDE_USAGE_READ]: async () => ({}) as never, close: () => {} };
      },
    });
    expect(`${idle?.HTTPS_PROXY}|${idle?.NODE_EXTRA_CA_CERTS}`).toBe(expected);
  });
});

/**
 * An outside report: a person who turned Claude Code's telemetry and error
 * reports off in their own Claude settings had both on in every client the
 * app started, and only the app's own environment could turn them off.
 */
describe("the privacy choices a person made for Claude Code", () => {
  const OFF = {
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };

  it.each<Role>(["crewmate", "first mate", "question"])(
    "reach every client a %s starts, from their settings file",
    async (role) => {
      const ran = await turn(role, OFF, { address: api.url });
      expect(ran.reached, ran.said).toBe(1);
      expect(ran.choices.length).toBeGreaterThan(0);
      for (const start of ran.choices) expect(start).toEqual(OFF);
    },
  );

  // An app opened from the Dock starts without the shell's variables, and
  // may start a client before the shell it asked has answered.
  it("reach a client from the login shell alone, while the shell is still answering", async () => {
    const exported = Object.fromEntries(PRIVACY_CHOICES.map((key, at) => [key, `${at}`]));
    const ran = await turn("crewmate", undefined, {
      address: api.url,
      before: () => {
        loginShellExporting(exported, 1);
        void captureLoginPath();
        expect(loginPathCapture(), "the shell has not answered yet").toBeUndefined();
      },
    });
    expect(ran.reached, ran.said).toBe(1);
    expect(ran.choices.length).toBeGreaterThan(0);
    for (const start of ran.choices) expect(start).toEqual(exported);
  });

  // The careful review of this change: a computer that runs work loads the
  // sign-ins it keeps as its work starts, before anything there asks the shell.
  it("reach a work computer's own sign-ins from its login shell alone, before anything asked it", async () => {
    const home = homeWith(undefined);
    loginShellExporting(OFF);
    const starts = recordingClient(home, "/usr/bin/true");
    vi.stubEnv("INFINITARY_CLAUDE_CLI", starts.client);
    vi.stubEnv("PI_OFFLINE", "1");
    const dataDir = scratchDir("infinitary-claude-network-computer-");
    const id = "acct_claude_there";
    seedAccountStore(dataDir, CLAUDE_PROVIDER_ID, id);
    seedAccountRegistry(dataDir, [
      {
        id,
        providerId: CLAUDE_PROVIDER_ID,
        kind: "subscription_oauth",
        label: "Mac mini",
        enabled: true,
        createdAt: Date.parse("2026-12-01T00:00:00Z"),
      },
    ]);
    claudeOwnFolderHome(dataDir)(home);
    expect(loginPathCapture(), "nothing has asked the shell yet").toBeUndefined();
    const accounts = await startComputerAccounts({
      dataDir,
      clock: false,
      onAllowance: () => {},
      http: () => Promise.reject(new Error("no provider answers here")),
    });
    try {
      expect(starts.choices().length, "it starts a client as it loads them").toBeGreaterThan(0);
      await accounts.readModels?.(id);
      for (const start of starts.choices()) expect(start).toEqual(OFF);
    } finally {
      accounts.close();
    }
  });

  it("are never made for a person who made none", async () => {
    const ran = await turn("crewmate", { EDITOR: "vim" }, { address: api.url });
    expect(ran.reached, ran.said).toBe(1);
    expect(ran.choices.length).toBeGreaterThan(0);
    for (const start of ran.choices) expect(start).toEqual({});
  });

  it("reach the client's version, sign-in, status and allowance runs and its installer", async () => {
    const home = homeWith(OFF);
    const starts = recordingClient(home, "/usr/bin/true");
    vi.stubEnv("INFINITARY_CLAUDE_CLI", starts.client);
    await readClaudeClientVersion(starts.client);
    await runClaude(["auth", "status"], join(home, ".claude"));
    expect(starts.choices()).toEqual([OFF, OFF]);
    await askClaudeUsage({
      configDir: join(home, ".claude"),
      factory: ({ options }) => {
        expect(options.env).toMatchObject(OFF);
        return { [CLAUDE_USAGE_READ]: async () => ({}) as never, close: () => {} };
      },
    });
    const ran: string[] = [];
    await runClientInstaller("claude", async (program, _args, { env }) => {
      ran.push(program);
      expect(env).toMatchObject(OFF);
    });
    expect(ran.length).toBeGreaterThan(0);
  });

  // The captain's answer to the careful review: a person who told Claude Code
  // not to ask Anthropic about each site before it reads a page there is
  // followed here too. The stand-in proxy refuses both.
  it.each([
    { said: "asked not to", settings: { skipWebFetchPreflight: true }, asks: false },
    { said: "said nothing", settings: {}, asks: true },
  ])("tell Anthropic each site a crewmate reads only where the person $said", async (person) => {
    api.answer((request, res) => {
      if (JSON.stringify(request.body.messages).includes("tool_result")) {
        sayAye(request, res);
        return;
      }
      beginAnthropicStream(res, 42, request.n);
      writeAnthropicToolUse(res, 0, {
        id: `toolu_network_${request.n}`,
        name: "WebFetch",
        args: { url: `https://${SITE}/page`, prompt: "What does it say?" },
      });
      finishAnthropicStream(res, "tool_use", 7);
    });
    try {
      const ran = await turn("crewmate", proxy.settings, {
        address: api.url,
        settings: person.settings,
      });
      const asked = ran.through.includes("api.anthropic.com:443");
      expect(asked, ran.said).toBe(person.asks);
      expect(ran.through.includes(`${SITE}:443`), "the page itself was asked for").toBe(
        !person.asks,
      );
    } finally {
      api.answer(sayAye);
    }
  });

  // The person keeps live Spend: the client reports each call's price to the
  // app's receiver on this computer alone.
  it("leave a crewmate's calls priced as they happen, with nothing more sent out", async () => {
    const ran = await turn("crewmate", { ...proxy.settings, ...OFF });
    expect(ran.priced.length, "the turn was priced from the client's own report").toBe(1);
    expect(new Set(ran.through)).toEqual(new Set([`${PROVIDER}:443`]));
  });
});
