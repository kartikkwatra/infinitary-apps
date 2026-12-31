import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../../../../../tests/helpers/deferred";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import {
  closeOpened,
  opened,
  serviceIn,
  task,
} from "../../../../../tests/helpers/mcpIntegrationHome";
import {
  type SignInStandInOptions,
  serveSignInNotes,
} from "../../../../../tests/helpers/mcpSignInStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import type { McpSavedSignIn } from "./store";

vi.setConfig({ testTimeout: 10_000 });

afterEach(closeOpened);

/**
 * A web MCP server's sign-in that was removed, replaced or not kept ends
 * whole, whenever the app closes meanwhile: no key of it stays in Secrets
 * and none the server still renews (INF-23444, what INF-23259 left open and
 * its review INF-23432 found). The stand-in registers one client for each
 * sign-in, so the client a key was issued to says whose it is, and it
 * answers on this computer, where only a request under the class the server
 * was added with (`local`) is let through.
 */

const ID = "mcp-notes";
const EARLIER = "client-1";
const NEW = "client-2";
const CLIENT_AUTHS = ["none", "client_secret_post"] as const;

type Step = { does: string; when: "before" | "after" };

async function notesWorld(options: SignInStandInOptions = {}) {
  const root = scratchDir("mcp-sign-in-ending-");
  const secrets = integrationKeys();
  const standIn = await serveSignInNotes("legacy", options);
  /** Every key Secrets took, by its value: a lasting key among them is one this computer could end. */
  const reached = new Set<string>();
  const hooks: {
    /** Runs before and after each thing the app asks of Secrets, and as each request it sends reaches the server; the app waits for it. */
    at?: (step: Step) => Promise<void> | undefined;
    answers?: NonNullable<typeof standIn.meets>;
  } = {};
  const pages: string[] = [];
  const asked: (string | undefined)[] = [];
  standIn.meets = async (method, client) => {
    // A stream the server may send events on names no method, and the app waits for none.
    if (method) await hooks.at?.({ does: method, when: "before" });
    asked.push(client);
    return hooks.answers?.(method, client);
  };
  const start = (keys = secrets.keys) => {
    let closed = false;
    const reach = (step: Step) => (closed ? new Promise<never>(() => {}) : hooks.at?.(step));
    const step = async <T>(does: string, act: () => Promise<T>): Promise<T> => {
      await reach({ does, when: "before" });
      const answer = await act();
      await reach({ does, when: "after" });
      return answer;
    };
    const { keepHidden, forgetHidden, use } = {
      keepHidden: keys.keepHidden.bind(keys),
      forgetHidden: keys.forgetHidden.bind(keys),
      use: keys.use.bind(keys),
    };
    keys.keepHidden = (input) => {
      const value = input.value.toString("utf8");
      return step("keep", async () => {
        const ref = await keepHidden(input);
        if (ref) reached.add(value);
        return ref;
      });
    };
    keys.forgetHidden = (ref) => step("forget", () => forgetHidden(ref));
    keys.use = (input) => step(String((input.input as { op?: string }).op), () => use(input));
    const run = serviceIn(root, keys, {
      open: async (page) => {
        pages.push(page);
        void standIn.browse(page);
      },
    });
    allowIntegrationReads(run.service);
    const entry = { service: run.service, close: run.close };
    opened.push(entry);
    const end = async () => {
      opened.splice(opened.indexOf(entry), 1);
      await run.service.dispose();
      run.close();
    };
    return {
      ...run,
      end,
      /** From here on nothing this run asks of Secrets goes further, as once its app closed. */
      stop: () => {
        closed = true;
      },
      add: async (name = "Notes") => {
        await run.service.add("mcp", { name, runs: standIn.url }, true);
        allowIntegrationReads(run.service);
      },
      list: () => run.service.call(task, "Notes", "list_notes", {}, "To read the notes."),
    };
  };
  const file = (name: string) => join(root, name);
  return {
    secrets,
    standIn,
    hooks,
    pages,
    asked,
    file,
    start,
    /** The app's next start, over the same files and Secrets, once it has ended what the last one left. */
    restart: async () => {
      const next = start(secrets.restart());
      await next.binding.moveKeys();
      return next;
    },
    saved: (): McpSavedSignIn[] =>
      existsSync(file("mcp-sign-ins.json"))
        ? JSON.parse(readFileSync(file("mcp-sign-ins.json"), "utf8")).signIns
        : [],
    labels: async () => (await secrets.entries()).map((entry) => entry.label).sort(),
    /** Whose lasting keys that reached Secrets the server still renews. */
    renewable: () =>
      [...standIn.lasting]
        .filter((key) => reached.has(key))
        .map((key) => standIn.issuedTo.get(key)),
    close: () => standIn.close(),
  };
}

type World = Awaited<ReturnType<typeof notesWorld>>;
type Run = ReturnType<World["start"]>;

const ENDED = ["before revoke", "after revoke", "before forget", "after forget"];
const TRIED = ["before keep", "after keep", "before tools/list"];

/** What ends a sign-in, or tries one that may not be kept, on a server `added` before it. */
const ENDINGS: Record<
  string,
  {
    options?: SignInStandInOptions;
    added: boolean;
    /** The row the person has left, once this is through. */
    row: boolean;
    /** Points it goes through, among all of them. */
    through: string[];
    run: (world: World, app: Run) => Promise<unknown>;
  }
> = {
  "removing the server": {
    added: true,
    row: false,
    through: ENDED,
    run: (_world, app) => app.service.remove(ID),
  },
  "removing the server while its key is renewed": {
    options: { rotate: true },
    added: true,
    row: false,
    through: ENDED,
    run: async (world, app) => {
      const { hooks, standIn } = world;
      const [renewed, released] = [deferred<void>(), deferred<void>()];
      const { at } = hooks;
      hooks.at = ({ does, when }) => {
        if (does !== "renew" || when !== "after") return undefined;
        renewed.resolve();
        return released.promise;
      };
      standIn.expireAccess();
      const listing = app.list().catch(() => undefined);
      await renewed.promise;
      hooks.at = at;
      const removing = app.service.remove(ID);
      released.resolve();
      await Promise.all([removing, listing]);
    },
  },
  "signing in again": {
    added: true,
    row: true,
    through: [...TRIED, ...ENDED],
    run: (_world, app) => app.service.signInAgain(ID),
  },
  "signing in again where the server then fails its list": {
    added: true,
    row: true,
    through: [...TRIED, ...ENDED],
    run: (world, app) => {
      world.hooks.answers = (method, client) =>
        method === "tools/list" && client === NEW ? 503 : undefined;
      return app.service.signInAgain(ID).catch(() => undefined);
    },
  },
  "adding the server": {
    added: false,
    row: true,
    through: TRIED,
    run: (_world, app) => app.add(),
  },
  "adding a server that then fails its list": {
    added: false,
    row: false,
    through: [...TRIED, ...ENDED],
    run: (world, app) => {
      world.hooks.answers = (method, client) =>
        method === "tools/list" && client === EARLIER ? 503 : undefined;
      return app.add().catch(() => undefined);
    },
  },
};

/**
 * One world whose app closes at the `at`-th step of `ending`: there and from
 * there on nothing it asked goes further. Answers the steps it went through
 * and what the starts after it left, beside what they should have.
 */
async function closedAt(
  ending: string,
  clientAuth: (typeof CLIENT_AUTHS)[number],
  secretsAre: "open" | "locked",
  at: number,
) {
  const { options, added, row, run } = ENDINGS[ending] as (typeof ENDINGS)[string];
  const world = await notesWorld({
    ...options,
    ...(clientAuth === "none" ? {} : { clientAuth }),
  });
  try {
    const app = world.start();
    if (added) await app.add();
    const closed = deferred<void>();
    const steps: string[] = [];
    world.hooks.at = ({ does, when }) => {
      steps.push(`${when} ${does}`);
      if (steps.length <= at) return undefined;
      app.stop();
      closed.resolve();
      return new Promise<never>(() => {});
    };
    await Promise.race([run(world, app), closed.promise]);
    world.hooks.at = undefined;
    world.hooks.answers = undefined;

    if (secretsAre === "locked") {
      // Secrets cannot be opened at one start, and can be at the start after it.
      world.secrets.custody.state = "locked";
      const locked = await world.restart();
      await locked.end();
      world.secrets.custody.state = "open";
    }
    const next = await world.restart();
    const rows = next.service.view().integrations.map((one) => one.id);
    const [client] = world.saved().map((one) => one.clientId);
    const listed = rows.length > 0 ? await next.list() : undefined;
    const left = {
      rows,
      records: world.saved().map((one) => one.id),
      labels: await world.labels(),
      renewable: world.renewable(),
      works: listed && !listed.refused,
    };
    await next.end();
    // An added server's row is there once it is saved, which no step outside the app shows.
    const stays = row && (added || rows.length > 0);
    return {
      steps,
      left,
      right: {
        rows: stays ? [ID] : [],
        records: stays ? [ID] : [],
        labels: stays
          ? ["Notes sign-in", ...(clientAuth === "none" ? [] : ["Notes sign-in app"])]
          : [],
        renewable: stays ? [client] : [],
        works: stays ? true : undefined,
      },
    };
  } finally {
    await world.close();
  }
}

/** `eachOf`'s answers for every case, eight worlds at a time. */
async function eachOf<Case, Answer>(
  cases: readonly Case[],
  answer: (one: Case) => Promise<Answer>,
): Promise<Answer[]> {
  const waiting = [...cases.entries()];
  const answers: Answer[] = [];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift())
        answers[next[0]] = await answer(next[1]);
    }),
  );
  return answers;
}

describe("the app closing while a sign-in ends or is tried", () => {
  it.each(
    Object.keys(ENDINGS).flatMap((ending) =>
      CLIENT_AUTHS.map((clientAuth) => ({ ending, clientAuth })),
    ),
  )(
    "leaves no key in Secrets, and none there the server still renews, at any point of $ending ($clientAuth)",
    async ({ ending, clientAuth }) => {
      const { steps, left, right } = await closedAt(ending, clientAuth, "open", Infinity);
      expect(left).toEqual(right);
      expect(steps).toEqual(expect.arrayContaining(ENDINGS[ending]?.through ?? []));
      const cases = steps.flatMap((_, at) =>
        (["open", "locked"] as const).map((secretsAre) => ({ at, secretsAre })),
      );
      const closed = await eachOf(cases, async ({ at, secretsAre }) => {
        const one = await closedAt(ending, clientAuth, secretsAre, at);
        const where = { closed: one.steps[at], at, secretsAre };
        return { left: { ...where, ...one.left }, right: { ...where, ...one.right } };
      });
      expect(closed.map((one) => one.left)).toEqual(closed.map((one) => one.right));
    },
    60_000,
  );
});

// Review INF-23432's first finding: Remove did not wait for a renewal still
// running, whose answer came to Secrets, or to a server added since, late.
describe("a renewal held as its server is removed", () => {
  async function renewing(when: Step["when"]) {
    const world = await notesWorld({ rotate: true });
    const app = world.start();
    await app.add();
    const [running, released] = [deferred<void>(), deferred<void>()];
    world.hooks.at = (step) => {
      if (step.does !== "renew" || step.when !== when) return undefined;
      world.hooks.at = undefined;
      running.resolve();
      return released.promise;
    };
    world.standIn.expireAccess();
    const listing = app.list().catch(() => undefined);
    await running.promise;
    return { world, app, listing, release: () => released.resolve() };
  }

  it("leaves no key it brought once Remove is through", async () => {
    const { world, app, listing, release } = await renewing("after");
    const removing = app.service.remove(ID);
    // A Remove that waits for no renewal is through by then.
    await Promise.race([removing, new Promise((resolve) => setTimeout(resolve, 200))]);
    release();
    await Promise.all([removing, listing]);
    const { access, lasting } = world.standIn;
    expect({
      labels: await world.labels(),
      records: world.saved(),
      lasting: [...lasting],
      access: [...access],
    }).toEqual({ labels: [], records: [], lasting: [], access: [] });
  });

  it.each([
    { when: "before", spent: [] },
    { when: "after", spent: [EARLIER] },
  ] as const)(
    "leaves a server added since its own account, held $when the server answers",
    async ({ when, spent }) => {
      const { world, app, listing, release } = await renewing(when);
      const removing = app.service.remove(ID);
      await app.add();
      release();
      await Promise.all([removing, listing]);
      // Remove, through only now, dropped what was allowed under this id since.
      allowIntegrationReads(app.service);
      world.asked.length = 0;
      expect((await app.list()).refused).toBeUndefined();
      expect(new Set(world.asked)).toEqual(new Set([NEW]));
      expect(app.service.view().integrations.map((one) => [one.id, one.health])).toEqual([
        [ID, "ok"],
      ]);
      expect(await world.labels()).toEqual(["Notes sign-in"]);
      expect(world.renewable()).toEqual([NEW]);
      expect(world.standIn.renewalsAsked.map((key) => world.standIn.issuedTo.get(key))).toEqual(
        spent,
      );
    },
  );
});

describe("a sign-in Secrets cannot forget or keep yet", () => {
  it("is ended by the next start that can, when Remove found Secrets locked", async () => {
    const world = await notesWorld();
    const app = world.start();
    await app.add();
    world.secrets.custody.state = "locked";
    await app.service.remove(ID);
    expect(app.service.view().integrations).toEqual([]);
    await app.end();
    world.secrets.custody.state = "open";
    await world.restart();
    expect(await world.labels()).toEqual([]);
    expect(world.renewable()).toEqual([]);
    expect(world.saved()).toEqual([]);
  });

  it("is forgotten by the server at once, when its key was never kept", async () => {
    const world = await notesWorld();
    const app = world.start();
    world.hooks.at = async ({ does }) => {
      if (does === "keep") world.secrets.custody.state = "locked";
    };
    await expect(app.add()).rejects.toThrow(/keeps a server's sign-in in Secrets, which is locked/);
    expect(app.service.view().integrations).toEqual([]);
    expect([...world.standIn.lasting, ...world.standIn.access]).toEqual([]);
    await app.end();
    world.secrets.custody.state = "open";
    await world.restart();
    expect(await world.labels()).toEqual([]);
    expect(world.saved()).toEqual([]);
  });

  // Review INF-24119: with either sign-ins file refused, only the access key was revoked.
  it.each(
    ["mcp.json", "mcp-sign-ins-ending.json", "mcp-sign-ins.json"].flatMap((file) =>
      CLIENT_AUTHS.map((clientAuth) => ({ file, clientAuth })),
    ),
  )(
    "is ended at once, when the disk refuses $file as a server is added ($clientAuth)",
    async ({ file, clientAuth }) => {
      const world = await notesWorld(clientAuth === "none" ? {} : { clientAuth });
      const app = world.start();
      // A folder where the file goes: no save can take its place.
      const refuse = () => void mkdirSync(world.file(file), { recursive: true });
      if (file !== "mcp.json") refuse();
      world.hooks.at = async ({ does }) => {
        if (does === "tools/list" && file === "mcp.json") refuse();
      };
      await expect(app.add()).rejects.toThrow();
      expect(app.service.view().integrations).toEqual([]);
      expect(world.standIn.clients.size).toBe(1);
      expect([...world.standIn.lasting]).toEqual([]);
      if (clientAuth === "none") expect([...world.standIn.access]).toEqual([]);
      expect(await world.labels()).toEqual([]);
      rmSync(world.file(file), { recursive: true });
      expect(world.saved()).toEqual([]);
    },
  );

  // A build without sign-ins removed the server and left its sign-in's record as it was.
  it("is never the sign-in of a server added since under the same name", async () => {
    const world = await notesWorld();
    const app = world.start();
    await app.add();
    await app.end();
    writeFileSync(world.file("mcp.json"), '{"servers":[]}\n');
    world.secrets.custody.state = "locked";
    const next = await world.restart();
    world.secrets.custody.state = "open";
    await next.add();
    expect(world.pages).toHaveLength(2);
    await next.end();
    const later = await world.restart();
    expect(await world.labels()).toEqual(["Notes sign-in"]);
    expect(world.saved().map((one) => [one.id, one.clientId])).toEqual([[ID, NEW]]);
    world.asked.length = 0;
    expect((await later.list()).refused).toBeUndefined();
    expect(new Set(world.asked)).toEqual(new Set([NEW]));
    // Nothing says the class that server was added under, so one on this computer is not asked.
    expect(world.standIn.revoked).toEqual([]);
  });
});

// Review INF-24119: a sign-in being tried is saved with its keys' references
// before a key is kept there, so one could name another sign-in's key, which
// a later start then sent to this server's revocation address and forgot.
describe("a sign-in saved before its key was kept", () => {
  /** Another service's own sign-in, kept under the name a server called Google would take. */
  const GOOGLE = "invented-google-lasting-key";
  const keepGoogles = async (world: World) => {
    const label = "Google sign-in";
    expect(
      await world.secrets.keys.keepHidden({ label, value: Buffer.from(GOOGLE) }),
    ).toBeDefined();
  };
  /** Closes the app at the first key it keeps: its record is saved, and Secrets holds nothing under it. */
  const closeBeforeKeep = async (world: World, app: Run, name?: string) => {
    const closed = deferred<void>();
    world.hooks.at = ({ does, when }) => {
      if (does !== "keep" || when !== "before") return undefined;
      app.stop();
      closed.resolve();
      return new Promise<never>(() => {});
    };
    void app.add(name).catch(() => undefined);
    await closed.promise;
    world.hooks.at = undefined;
    expect(world.saved()).toHaveLength(1);
  };
  /** A start that finds Secrets locked, unlocked again while the app runs. */
  const lockedStart = async (world: World) => {
    world.secrets.custody.state = "locked";
    const app = await world.restart();
    world.secrets.custody.state = "open";
    return app;
  };

  it("ends without another service's key, when Secrets was locked as it was made", async () => {
    const world = await notesWorld();
    const app = world.start();
    await keepGoogles(world);
    await app.end();
    world.secrets.custody.state = "locked";
    const locked = await world.restart();
    await expect(locked.add("Google")).rejects.toThrow(/is locked/);
    await locked.end();
    world.secrets.custody.state = "open";
    await world.restart();
    expect(await world.labels()).toEqual(["Google sign-in"]);
    expect(world.standIn.revoked).not.toContain(GOOGLE);
    expect(world.saved()).toEqual([]);
  });

  it("ends without another service's key, kept once its own never was", async () => {
    const world = await notesWorld();
    await closeBeforeKeep(world, world.start(), "Google");
    const app = await lockedStart(world);
    await keepGoogles(world);
    await app.end();
    await world.restart();
    expect(await world.labels()).toEqual(["Google sign-in"]);
    expect(world.standIn.revoked).not.toContain(GOOGLE);
    expect(world.saved()).toEqual([]);
  });

  it("ends without the key of the same server, added again since", async () => {
    const world = await notesWorld();
    await closeBeforeKeep(world, world.start());
    const app = await lockedStart(world);
    await app.add();
    await app.end();
    const later = await world.restart();
    expect(await world.labels()).toEqual(["Notes sign-in"]);
    expect(world.saved().map((one) => [one.id, one.clientId])).toEqual([[ID, NEW]]);
    expect(world.renewable()).toEqual([NEW]);
    expect((await later.list()).refused).toBeUndefined();
  });
});
