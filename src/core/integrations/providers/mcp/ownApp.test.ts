import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { type IntegrationsView, mcpOwnAppReturn } from "@shared/integrations";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claimedPort } from "../../../../../tests/helpers/claimedPort";
import { deferred } from "../../../../../tests/helpers/deferred";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { serviceIn } from "../../../../../tests/helpers/mcpIntegrationHome";
import { serveSignInNotes } from "../../../../../tests/helpers/mcpSignInStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { openInMemoryDatabase } from "../../../storage/db";
import { seedTask } from "../../../tasks/seedTask";
import { TaskService } from "../../../tasks/taskService";
import { atUtilityQos } from "../../../utilityQos";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import { mcpIntegration } from "./mcpIntegration";
import { exchangeForm, keptAppSignIn, tokenHostToName } from "./ownApp";
import type { McpSavedServer, McpSavedSignIn } from "./store";

/**
 * A web MCP server whose sign-in lets no app register itself, signed in with
 * an app the person registered there by hand: its ID and secret, the secret
 * kept in Secrets. The stand-in's sign-in has no registration address and
 * knows that one app, which returns to one fixed address.
 */

vi.setConfig({ testTimeout: 10_000 });

vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const task = { kind: "task", taskId: "task-1" } as const;
const APP_ID = "1234567890.0987654321";
const APP_SECRET = "own-app-secret-5f1c9e";
const closing: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

async function ownAppWorld(
  app: {
    secret?: string;
    clientAuth?: "client_secret_basic" | "client_secret_post";
    token?: string;
    tokenElsewhere?: boolean;
    /** Secrets gave the app's secret to this server's address before any sign-in there. */
    given?: boolean;
  } = {},
) {
  const port = await claimedPort();
  const root = scratchDir("mcp-own-app-");
  const secrets = integrationKeys();
  const standIn = await serveSignInNotes("modern", {
    register: false,
    ...(app.clientAuth ? { clientAuth: app.clientAuth } : {}),
    ...(app.token ? { endpoints: { token: app.token } } : {}),
    ...(app.tokenElsewhere ? { tokenElsewhere: true } : {}),
    ownApp: {
      id: APP_ID,
      redirect: mcpOwnAppReturn(port),
      ...(app.secret ? { secret: app.secret } : {}),
    },
  });
  const pages: string[] = [];
  const waits: IntegrationsView["signingIn"][] = [];
  let browsed: Promise<string> | undefined;
  if (app.given) {
    const clientKey = await secrets.keys.keepHidden({
      label: "Notes sign-in app",
      value: Buffer.from(app.secret ?? "", "utf8"),
    });
    const apps = [
      {
        address: new URL(standIn.url).href,
        issuer: standIn.issuer,
        resource: new URL(standIn.url).href,
        token: standIn.tokenAddress,
        clientId: APP_ID,
        clientAuth: app.clientAuth ?? "none",
        clientKey,
        givenAt: Date.now(),
      },
    ];
    writeFileSync(join(root, "mcp-given-apps.json"), JSON.stringify({ apps }));
  }
  const db = openInMemoryDatabase();
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, { id: task.taskId, title: "Keep the week's notes", status: "idle" });
  let service: IntegrationsService | undefined;
  const binding = mcpIntegration({
    root,
    env: () => hostEnv(),
    belowUi: (file, args) => atUtilityQos(file, args),
    cwd: () => root,
    version: "0.0.0-test",
    changed: () => service?.changed(),
    keys: secrets.keys,
    open: async (page) => {
      pages.push(page);
      browsed = (async () => {
        // The binding says which page it opened once this answers; the
        // next turn of the loop reads the wait the view shows meanwhile.
        await new Promise((resolve) => setImmediate(resolve));
        waits.push(service?.view().signingIn);
        return standIn.browse(page);
      })();
    },
    ownAppPort: port,
  });
  const integrations = new IntegrationsService({
    bindings: [binding],
    store: new IntegrationSettingsStore(root),
    asks: {
      keep: (taskId, ask) => tasks.delivery.keepWriteAsk(taskId, ask),
      take: (taskId, askId) => tasks.delivery.takeWriteAsk(taskId, askId),
      record: (taskId, askId, outcome) =>
        tasks.delivery.recordWriteAskOutcome(taskId, askId, outcome),
    },
  });
  service = integrations;
  closing.push(
    () => standIn.close(),
    () => {
      db.close();
    },
    () => integrations.dispose(),
  );
  return {
    service: integrations,
    root,
    port,
    secrets,
    standIn,
    pages,
    waits,
    browsed: () => browsed,
    add: async (typed?: { clientId: string; clientSecret?: string }) => {
      const added = await integrations.add(
        "mcp",
        { name: "Notes", runs: standIn.url },
        true,
        undefined,
        typed,
      );
      await browsed;
      return added;
    },
    list: () =>
      integrations.call(task, "Notes", "list_notes", {}, "To perform the task’s requested action."),
    row: () => integrations.view().integrations.find((one) => one.id === "mcp-notes"),
  };
}

describe("an MCP server that signs in only with the person's own app", () => {
  it("signs in with the app's ID alone, returning to the fixed address, with no registration", async () => {
    const world = await ownAppWorld();
    const { view } = await world.add({ clientId: ` ${APP_ID} ` });
    const page = new URL(world.pages[0] ?? "");
    expect(page.searchParams.get("client_id")).toBe(APP_ID);
    expect(page.searchParams.get("redirect_uri")).toBe(`http://localhost:${world.port}/callback`);
    expect(await world.browsed()).toContain("Signed in to Notes.");
    // The only client the sign-in knows is the person's own: nothing registered itself.
    expect([...world.standIn.clients.keys()]).toEqual([APP_ID]);
    expect(view.integrations.find((one) => one.id === "mcp-notes")?.health).toBe("ok");
    const entries = await world.secrets.entries();
    expect(entries.map((entry) => entry.label)).toEqual(["Notes sign-in"]);
    expect(JSON.parse(readFileSync(join(world.root, "mcp-sign-in-apps.json"), "utf8"))).toEqual({
      servers: ["mcp-notes"],
    });
    allowIntegrationReads(world.service);
    expect((await world.list()).refused).toBeUndefined();
  });

  it.each(["client_secret_basic", "client_secret_post"] as const)(
    "keeps the app's secret in Secrets alone and renews with it (%s)",
    async (clientAuth) => {
      const world = await ownAppWorld({ secret: APP_SECRET, clientAuth });
      await world.add({ clientId: APP_ID, clientSecret: APP_SECRET });
      const entries = await world.secrets.entries();
      expect(entries.map((entry) => entry.label).sort()).toEqual([
        "Notes sign-in",
        "Notes sign-in app",
      ]);
      expect(entries.every((entry) => !entry.discoverable)).toBe(true);
      const reads = [
        readFileSync(join(world.root, "mcp.json"), "utf8"),
        readFileSync(join(world.root, "mcp-sign-ins.json"), "utf8"),
        readFileSync(join(world.root, "mcp-sign-in-apps.json"), "utf8"),
        JSON.stringify(world.service.view()),
        JSON.stringify(world.service.show("Notes")),
      ];
      for (const read of reads) expect(read).not.toContain(APP_SECRET);
      // The sign-ins file keeps only fields an earlier build reads, so it still renews this one.
      const saved = JSON.parse(reads[1] ?? "") as { signIns: Record<string, unknown>[] };
      expect(saved.signIns[0]).not.toHaveProperty("ownApp");
      expect(saved.signIns[0]).toMatchObject({ clientId: APP_ID, clientAuth });

      allowIntegrationReads(world.service);
      world.standIn.expireAccess();
      expect((await world.list()).refused).toBeUndefined();
      expect(world.standIn.renewals).toHaveLength(1);
      expect(world.secrets.cards).toEqual([]);
    },
  );

  it.each(["client_secret_basic", "client_secret_post"] as const)(
    "signs in again with the same app, its secret added inside Secrets with no card (%s)",
    async (clientAuth) => {
      const world = await ownAppWorld({ secret: APP_SECRET, clientAuth });
      await world.add({ clientId: APP_ID, clientSecret: APP_SECRET });
      const app = (await world.secrets.entries()).find(
        (entry) => entry.label === "Notes sign-in app",
      );
      world.standIn.signOutThere();
      allowIntegrationReads(world.service);
      expect((await world.list()).refused).toBe("refused");
      expect(world.row()?.health).toBe("needs_reauth");

      const view = await world.service.signInAgain("mcp-notes");
      expect(await world.browsed()).toContain("Signed in to Notes.");
      expect(view.integrations.find((one) => one.id === "mcp-notes")?.health).toBe("ok");
      expect(new URL(world.pages[1] ?? "").searchParams.get("client_id")).toBe(APP_ID);
      // The app's secret keeps its one entry; the lasting key is the new sign-in's.
      const entries = await world.secrets.entries();
      expect(entries).toHaveLength(2);
      expect(entries.find((entry) => entry.label === "Notes sign-in app")?.ref).toBe(app?.ref);
      expect((await world.secrets.keys.view()).history.map((item) => item.reason)).toContain(
        m.integrationsMcpSignInReason({ name: "Notes" }),
      );
      expect(world.secrets.cards).toEqual([]);
      allowIntegrationReads(world.service);
      expect((await world.list()).refused).toBeUndefined();

      await world.service.remove("mcp-notes");
      expect(await world.secrets.entries()).toEqual([]);
      expect(existsSync(join(world.root, "mcp-sign-in-apps.json"))).toBe(false);
    },
  );

  // Review INF-23432: the app closing while the server was asked to end a
  // sign-in left its lasting key in Secrets, on no row that could forget it.
  it.each([
    { ending: "signing in again", left: ["Notes sign-in", "Notes sign-in app"] },
    { ending: "removing the server", left: [] },
  ])(
    "forgets at the next start the keys of a sign-in $ending was ending as the app closed",
    async ({ ending, left }) => {
      const world = await ownAppWorld({ secret: APP_SECRET, clientAuth: "client_secret_post" });
      await world.add({ clientId: APP_ID, clientSecret: APP_SECRET });
      const { keys } = world.secrets;
      const use = keys.use.bind(keys);
      const [asked, answered] = [deferred<void>(), deferred<void>()];
      keys.use = async (input) => {
        if ((input.input as { op?: string }).op === "revoke") {
          asked.resolve();
          await answered.promise;
        }
        return use(input);
      };
      const running =
        ending === "removing the server"
          ? world.service.remove("mcp-notes")
          : world.service.signInAgain("mcp-notes");
      await asked.promise;
      expect(await world.secrets.entries()).toHaveLength(left.length + (left.length ? 1 : 2));

      const next = serviceIn(world.root, world.secrets.restart());
      closing.push(next.close, () => next.service.dispose());
      await next.binding.moveKeys();

      const entries = await world.secrets.entries();
      expect(entries.map((entry) => entry.label).sort()).toEqual(left);
      expect(world.standIn.lasting.size).toBe(left.length ? 1 : 0);
      const saved = JSON.parse(readFileSync(join(world.root, "mcp-sign-ins.json"), "utf8"));
      expect(saved.signIns.map((one: McpSavedSignIn) => one.id)).toEqual(
        left.length ? ["mcp-notes"] : [],
      );
      // The app's secret, which both sign-ins shared, still renews the one that is left.
      if (left.length) {
        allowIntegrationReads(next.service);
        const list = await next.service.call(task, "Notes", "list_notes", {}, "To read the notes.");
        expect(list.refused).toBeUndefined();
        expect(world.standIn.renewals).toHaveLength(1);
      }
      answered.resolve();
      await running;
    },
  );

  // INF-23444: a sign-in being tried is saved before its server, and one that
  // is not kept takes nothing of the person's with it.
  it("keeps an app given before its first sign-in while that sign-in is not kept", async () => {
    const world = await ownAppWorld({
      secret: APP_SECRET,
      clientAuth: "client_secret_post",
      given: true,
    });
    const labels = async () => (await world.secrets.entries()).map((entry) => entry.label).sort();
    const meets = vi.fn((method?: string) => (method === "tools/list" ? 503 : undefined));
    world.standIn.meets = meets;
    await expect(world.add()).rejects.toThrow();
    expect(meets).toHaveReturnedWith(503);
    expect(world.row()).toBeUndefined();
    expect(await labels()).toEqual(["Notes sign-in app"]);
    expect(world.standIn.lasting.size).toBe(0);

    world.standIn.meets = undefined;
    await world.add();
    expect(world.row()?.health).toBe("ok");
    expect(await labels()).toEqual(["Notes sign-in", "Notes sign-in app"]);
  });

  // The captain's answer to question 1 of the X integration plan: "Any pair;
  // the waiting form names the token host" (docs/integrations.md, "An app of
  // the person's own").
  it("signs in where the token address is on another host than the page, the wait naming that host", async () => {
    const world = await ownAppWorld({
      secret: APP_SECRET,
      clientAuth: "client_secret_post",
      tokenElsewhere: true,
    });
    const page = new URL(world.standIn.issuer).host;
    const tokenHost = new URL(world.standIn.tokenAddress).host;
    expect(tokenHost).not.toBe(page);
    const { view } = await world.add({ clientId: APP_ID, clientSecret: APP_SECRET });
    expect(new URL(world.pages[0] ?? "").host).toBe(page);
    expect(world.waits).toEqual([
      { name: "Notes", attempt: expect.any(String), page: world.pages[0], tokenHost },
    ]);
    // The code and secret went only to the token address the documents named.
    expect(world.standIn.tokenHosts).toEqual([tokenHost]);
    expect(view.integrations.find((one) => one.id === "mcp-notes")?.health).toBe("ok");
    expect(JSON.parse(readFileSync(join(world.root, "mcp-sign-ins.json"), "utf8"))).toMatchObject({
      signIns: [{ token: world.standIn.tokenAddress }],
    });
    expect(view.signingIn).toBeUndefined();

    // Renewal sends to the saved token address too.
    allowIntegrationReads(world.service);
    world.standIn.expireAccess();
    expect((await world.list()).refused).toBeUndefined();
    expect(world.standIn.tokenHosts).toEqual([tokenHost, tokenHost]);
  });

  it("names no other host while waiting when the page and token address are on one host", async () => {
    const world = await ownAppWorld();
    await world.add({ clientId: APP_ID });
    expect(world.waits).toEqual([
      { name: "Notes", attempt: expect.any(String), page: world.pages[0] },
    ]);
  });

  it("names the port when the fixed return port is taken", async () => {
    const world = await ownAppWorld();
    const taken: Server = createServer();
    await new Promise<void>((resolve) => taken.listen(world.port, "127.0.0.1", resolve));
    closing.push(() => new Promise<void>((resolve) => taken.close(() => resolve())));
    await expect(world.add({ clientId: APP_ID })).rejects.toThrow(
      `Port ${world.port} on this computer, where Notes's sign-in returns, is in use by another program or sign-in. Close it, then connect again.`,
    );
    expect(world.pages).toEqual([]);
    expect(world.service.view().integrations).toEqual([]);
    expect(await world.secrets.entries()).toEqual([]);
  });
});

// A second account's sign-in may use another row's app only when that row
// signed in with the person's own app at the same server address (the X plan,
// "a second X row may reuse the X app"), since the app's secret then goes to
// that address's saved token address alone.
describe("the kept app a second account's sign-in may use", () => {
  const row = (id: string, runs: string, ownApp: boolean) => ({
    server: { id, runs } satisfies Pick<McpSavedServer, "id" | "runs">,
    signIn: {
      id,
      issuer: "https://x.com",
      resource: runs,
      token: "https://api.x.com/2/oauth2/token",
      clientId: APP_ID,
      clientAuth: "client_secret_basic",
      clientKey: `secret-ref-${id}`,
      signedInAt: 1,
      ...(ownApp ? { ownApp: true as const } : {}),
    } satisfies McpSavedSignIn,
  });
  const rows = [
    row("mcp-x", "https://api.x.com/mcp", true),
    row("mcp-notes", "https://notes.example/mcp", true),
    row("mcp-registered", "https://api.x.com/mcp", false),
    row("mcp-program", "node /opt/notes/server.mjs", true),
  ];
  const signIns = rows.map((entry) => entry.signIn);
  const servers = rows.map((entry) => entry.server);

  it("is a row's own app at the same address, written either way", () => {
    expect(keptAppSignIn("mcp-x", "https://api.x.com/mcp", signIns, servers)?.id).toBe("mcp-x");
    expect(keptAppSignIn("mcp-x", "HTTPS://API.X.COM:443/mcp", signIns, servers)?.id).toBe("mcp-x");
  });

  it("is none for a row at another address, a registered client, a program or no row", () => {
    expect(keptAppSignIn("mcp-notes", "https://api.x.com/mcp", signIns, servers)).toBeUndefined();
    expect(
      keptAppSignIn("mcp-registered", "https://api.x.com/mcp", signIns, servers),
    ).toBeUndefined();
    expect(keptAppSignIn("mcp-program", "https://api.x.com/mcp", signIns, servers)).toBeUndefined();
    expect(keptAppSignIn("mcp-gone", "https://api.x.com/mcp", signIns, servers)).toBeUndefined();
    expect(keptAppSignIn("mcp-x", "not an address", signIns, servers)).toBeUndefined();
  });
});

/**
 * The rule the Secrets broker's `exchange` keeps (docs/integrations.md, "An
 * app of the person's own"): the kept app secret is added only to a trade of
 * a code for keys for that app and its resource, back to the fixed return
 * address, carrying no field such a trade does not send, and sent only to
 * the token address saved with the sign-in. Every case below: each of the
 * trade's six fields absent, right or wrong, with no, one or another
 * foreign field, for a sign-in with and without a kept secret, sent to the
 * saved token address, the same written another way, or one the server's
 * documents name in its place.
 */
describe("the trade a kept app secret is added to", () => {
  const returnTo = mcpOwnAppReturn(47613);
  const signIn: McpSavedSignIn = {
    id: "mcp-notes",
    issuer: "https://sign-in.example",
    resource: "https://notes.example/",
    token: "https://sign-in.example/token",
    clientId: APP_ID,
    clientAuth: "client_secret_post",
    clientKey: "secret-ref-1",
    signedInAt: 1,
    ownApp: true,
  };
  const fields: [name: string, right: string, wrong: unknown][] = [
    ["grant_type", "authorization_code", "refresh_token"],
    ["code", "code-7f3a", ""],
    ["code_verifier", "verifier-9c1d", 42],
    ["redirect_uri", returnTo, "https://elsewhere.example/callback"],
    ["client_id", APP_ID, "another-app"],
    ["resource", "https://notes.example/", "https://elsewhere.example/"],
  ];
  // Fields that may be left out of a trade; the others must be there and right.
  const optional = new Set(["code_verifier", "client_id", "resource"]);

  // Where the trade is sent: the saved token address, the same written another way, or another.
  const destinations: [to: string, saved: boolean][] = [
    ["https://sign-in.example/token", true],
    ["HTTPS://SIGN-IN.EXAMPLE:443/token", true],
    ["https://elsewhere.example/token", false],
  ];

  it("is added only to a whole trade back to the fixed return address, at the saved token address, for every case", () => {
    let cases = 0;
    let accepted = 0;
    for (let combo = 0; combo < 3 ** fields.length; combo++) {
      for (const foreign of [undefined, ["client_secret", "x"], ["scope", "chat:write"]] as const) {
        for (const kept of [true, false]) {
          for (const [to, saved] of destinations) {
            const sent: Record<string, unknown> = {};
            let whole = kept && foreign === undefined && saved;
            let state = combo;
            for (const [name, right, wrong] of fields) {
              const pick = state % 3;
              state = Math.floor(state / 3);
              if (pick === 1) sent[name] = right;
              if (pick === 2) {
                sent[name] = wrong;
                whole = false;
              }
              if (pick === 0 && !optional.has(name)) whole = false;
            }
            if (foreign) sent[foreign[0]] = foreign[1];
            const form = exchangeForm(
              sent,
              kept ? signIn : { ...signIn, clientKey: undefined },
              returnTo,
              to,
            );
            cases++;
            if (!whole) {
              expect(form, JSON.stringify({ sent, kept, to })).toBeUndefined();
              continue;
            }
            accepted++;
            const { client_id: _id, ...rest } = sent;
            expect(form, JSON.stringify({ sent, to })).toEqual(rest);
          }
        }
      }
    }
    // 3^6 field cases, three foreign-field cases, kept or not, three destinations;
    // 2^3 field cases are whole trades, each at two ways of writing the saved address.
    expect(cases).toBe(729 * 3 * 2 * 3);
    expect(accepted).toBe(16);
  });
});

/**
 * The rule the sign-in keeps for an app of your own (docs/integrations.md,
 * "An app of the person's own"; the captain's answer to question 1 of the X
 * integration plan, "Any pair; the waiting form names the token host"): any
 * token address the documents name may take the app's code and secret, and
 * while the browser is open the form names its host whenever it is not the
 * host of the page the person approves the app on, port included. Every
 * ordered pair of the address shapes below, each labelled with the host a
 * browser reads in it.
 */
describe("the token host the wait names for an app of your own", () => {
  const shapes: [address: string, host: string][] = [
    ["https://slack.com/oauth/v2_user/authorize", "slack.com"],
    ["https://SLACK.COM/api/oauth.v2.user.access", "slack.com"],
    ["https://slack.com:443/api/oauth.v2.user.access", "slack.com"],
    ["https://user:pass@slack.com/api/token", "slack.com"],
    ["https://slack.com:8443/api/token", "slack.com:8443"],
    ["https://api.slack.com/token", "api.slack.com"],
    ["https://slack.com.other.example/token", "slack.com.other.example"],
    ["https://slack.com@other.example/token", "other.example"],
    ["https://other.example/token", "other.example"],
    ["https://x.com/i/oauth2/authorize", "x.com"],
    ["https://api.x.com/2/oauth2/token", "api.x.com"],
    ["https://accounts.google.com/o/oauth2/v2/auth", "accounts.google.com"],
    ["https://oauth2.googleapis.com/token", "oauth2.googleapis.com"],
    ["https://bücher.example/token", "xn--bcher-kva.example"],
    ["not an address", "none"],
  ];

  it("names the token host exactly when the two hosts differ, for every pair", () => {
    let named = 0;
    for (const [page, pageHost] of shapes)
      for (const [token, tokenHost] of shapes) {
        const one = pageHost !== "none" && pageHost === tokenHost;
        const expected = one ? undefined : tokenHost === "none" ? token : tokenHost;
        expect(tokenHostToName(page, token), `${page} -> ${token}`).toBe(expected);
        if (!one) named++;
      }
    // 15 shapes make 225 pairs. One host in 28: slack.com four ways (16
    // pairs), other.example two ways (4), and eight hosts alone (8).
    expect(named).toBe(197);
  });
});
