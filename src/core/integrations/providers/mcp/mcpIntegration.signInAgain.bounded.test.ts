import type { IntegrationAsk } from "@shared/writeAsk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../../../../../tests/helpers/deferred";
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
import { NOTES_ADD_TOOL, type StandInEra } from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { MCP_RESOURCE_EVENT } from "./mcpActions";

vi.setConfig({ testTimeout: 10_000 });

afterEach(closeOpened);

/**
 * Signing in again to a web MCP server ends whole (INF-23259, the defect
 * INF-23252 found: a list that failed after the new sign-in was saved left
 * the earlier sign-in's yeses covering it, both sign-ins' keys in Secrets
 * and the earlier one never revoked). The stand-in registers one client for
 * each sign-in, so the client a key was issued to says whose it is.
 */

const EARLIER = "client-1";
const NEW = "client-2";
const REASON = "The week's notes need this line.";
const REFUSED =
  "Notes refused the sign-in you just made. Check that the account you signed in with can use it.";
const NOT_LISTED =
  "Notes accepted your sign-in, then could not list what it offers, so the new sign-in was not kept. Nothing else changed. Try again in a few minutes.";

type Yes = "always" | "task";

/** Where a sign-in again is as it goes, in order, and what a test does there before it goes on. */
const POINTS = [
  "before",
  "probe",
  "page",
  "keep",
  "handshake",
  "tools/list",
  "resources/list",
  "forget",
  "after",
] as const;
type Point = (typeof POINTS)[number];

/** Notes added and signed in to, as Settings does, with the yes `yes` for adding a note, or with a card that asks for it. */
async function signedInWorld(
  era: StandInEra,
  yes: Yes,
  given = true,
  options: SignInStandInOptions = {},
) {
  const secrets = integrationKeys();
  const { keys } = secrets;
  const standIn = await serveSignInNotes(era, options);
  const hooks: {
    /** Runs as the sign-in again reaches each point, which waits for it. */
    at?: (point: Point) => Promise<void>;
    /** What the server answers a request in place of its own. */
    answers?: NonNullable<typeof standIn.meets>;
    /** Holds the answer to a renewal, once it is given, until this ends: the server's own, or one of the sign-in being tried beside it. */
    renewed?: (of: "earlier" | "new") => Promise<void>;
    /** The crewmate's calls are read by a reviewer, which allows each once this ends. */
    reviewed?: () => Promise<void>;
    /** Holds a call or a click, once the server is looked at for it, until this ends. */
    prepared?: () => Promise<void>;
  } = {};
  const world = serviceIn(
    scratchDir("mcp-sign-in-again-"),
    keys,
    {
      open: async (page) => {
        await hooks.at?.("page");
        void standIn.browse(page);
      },
    },
    {
      crew: {
        mode: () => (hooks.reviewed ? "auto" : "full"),
        review: async () => {
          await hooks.reviewed?.();
          return "allow";
        },
      },
    },
  );
  const { service, tasks, binding } = world;
  const prepare = binding.prepare;
  binding.prepare = async (id) => {
    await prepare?.(id);
    await hooks.prepared?.();
  };
  const entry = {
    service,
    close: () => {
      world.close();
      void standIn.close();
    },
  };
  opened.push(entry);
  await service.add("mcp", { name: "Notes", runs: standIn.url }, true);
  /** Whose key carried each note the server was asked to add, in order. */
  const carried: string[] = [];
  standIn.meets = async (method, client) => {
    if (client === undefined) await hooks.at?.("probe");
    if (client === NEW)
      await hooks.at?.(
        method === "tools/list" || method === "resources/list" ? method : "handshake",
      );
    const status = await hooks.answers?.(method, client);
    // A key revoked while its request waited is refused now.
    const taken = [...standIn.access].some((key) => standIn.issuedTo.get(key) === client);
    if (status === undefined && client && taken && method === "tools/call") carried.push(client);
    return status;
  };
  const keep = keys.keepHidden.bind(keys);
  keys.keepHidden = async (input) => {
    await hooks.at?.("keep");
    return keep(input);
  };
  const use = keys.use.bind(keys);
  keys.use = async (input) => {
    const { op, server } = input.input as { op?: string; server?: string };
    if (op === "revoke") await hooks.at?.("forget");
    const used = await use(input);
    if (op === "renew") await hooks.renewed?.(server === "mcp-notes" ? "earlier" : "new");
    return used;
  };
  const add = (text: string) => service.call(task, "Notes", NOTES_ADD_TOOL, { text }, REASON);
  const asks = () =>
    (tasks.get(task.taskId)?.delivery?.writeAsks ?? []).filter(
      (ask): ask is IntegrationAsk => ask.kind === "integration" && ask.sentAt === undefined,
    );
  /** The captain's click on the waiting card: the yes, and the call it lets go. */
  const click = async () => {
    const sent = await service.sendAsk(task.taskId, asks()[0]?.id ?? "", yes);
    return { refused: sent.ok ? undefined : ("refused" as const) };
  };
  if (yes === "always" && given) service.setRule("mcp-notes", NOTES_ADD_TOOL, true);
  else {
    await add("The first line");
    if (given) await click();
    carried.length = 0;
  }
  return {
    service,
    standIn,
    hooks,
    carried,
    add,
    click,
    asks,
    row: () => service.view().integrations.find((one) => one.id === "mcp-notes"),
    /** Whose lasting key each renewal was asked with, in order. */
    renewals: () => standIn.renewals.map((key) => standIn.issuedTo.get(key)),
    /** The earlier sign-in's connection closes, as it does once it is idle. */
    disconnect: () => binding.close?.(),
    rule: () =>
      service
        .view()
        .integrations.flatMap((one) => one.actions)
        .find((action) => action.name === NOTES_ADD_TOOL)?.rule,
    /** The server stops taking the earlier sign-in's access keys, which it still renews. */
    endAccess: () => {
      for (const [key, client] of standIn.issuedTo)
        if (client === EARLIER) standIn.access.delete(key);
    },
    /** What Secrets keeps now: a sign-in's lasting key each. */
    refs: async () => (await secrets.entries()).map((one) => one.ref),
    /** Close this one now, where many are made in one test. */
    end: async () => {
      opened.splice(opened.indexOf(entry), 1);
      await service.dispose();
      entry.close();
    },
  };
}

describe.each(["legacy", "modern"] as const)("signing in again, in the %s era", (era) => {
  describe.each([
    { list: "tools/list", status: 503, says: NOT_LISTED },
    { list: "tools/list", status: 401, says: REFUSED },
    { list: "resources/list", status: 503, says: NOT_LISTED },
    { list: "resources/list", status: 401, says: REFUSED },
  ])("while the first $list answers $status", ({ list, status, says }) => {
    it.each(["always", "task"] as const)(
      "undoes the new sign-in whole and says so, with the yes kept as %s",
      async (yes) => {
        const world = await signedInWorld(era, yes);
        const { standIn, hooks } = world;
        const held = await world.refs();
        const lasting = [...standIn.lasting];
        const access = [...standIn.access];
        const rule = world.rule();
        hooks.answers = (method, client) =>
          client === NEW && method === list ? status : undefined;

        await expect(world.service.signInAgain("mcp-notes")).rejects.toHaveProperty(
          "message",
          says,
        );

        // The sign-in that did not lead to a working server is gone at the server and in Secrets.
        expect(standIn.clients.size).toBe(2);
        expect([...standIn.lasting]).toEqual(lasting);
        expect([...standIn.access]).toEqual(access);
        expect(await world.refs()).toEqual(held);
        // The earlier one serves as it did, on the yes given under it.
        expect(world.row()).toMatchObject({ health: "ok", signIn: true });
        expect(world.rule()).toBe(rule);
        hooks.answers = undefined;
        expect((await world.add("Kept going")).refused).toBeUndefined();
        expect(world.carried).toEqual([EARLIER]);
        expect(world.asks()).toEqual([]);
      },
    );
  });

  it.each(["always", "task"] as const)(
    "ends the yes kept as %s, and forgets the earlier sign-in, once the new one is kept",
    async (yes) => {
      const world = await signedInWorld(era, yes);
      const { standIn } = world;
      const earlier = [...standIn.lasting, ...standIn.access];
      const held = await world.refs();

      await world.service.signInAgain("mcp-notes");

      expect(standIn.revoked.sort()).toEqual(earlier.sort());
      const refs = await world.refs();
      expect(refs).toHaveLength(1);
      expect(refs).not.toEqual(held);
      expect(world.rule()).toBe("ask");
      expect((await world.add("Not yet")).refused).toBe("refused");
      expect(world.carried).toEqual([]);
      expect(world.asks()).toHaveLength(1);
      // The click on that card is a yes given under the new sign-in, which carries it.
      await world.service.sendAsk(task.taskId, world.asks()[0]?.id ?? "");
      expect(world.carried).toEqual([NEW]);
    },
  );
});

/**
 * The rule, checked on every case up to its bound (method bounded):
 *
 * A yes given under one sign-in never lets a call run under another, and a
 * sign-in again, kept or not, ends with one sign-in: its lasting key alone
 * in Secrets and at the server, the yes standing only if it is the earlier
 * one.
 *
 * Bound: one server, one yes of either kind, one sign-in again that is kept
 * or that the handshake, the tools or the resources end with a 503, a 401
 * or Cancel, and one call made at each point it reaches - answered before
 * it goes on; renewing its key on the way, the renewal answered last;
 * connecting first, in the legacy era, its handshake refused and asked again
 * with a key just renewed, which the server refuses too once a sign-in again
 * that is kept is over; read by a reviewer, who allows it once the sign-in
 * again is over; let go, with the yes itself, by a click whose look at the
 * server ends then; or already at the server, which answers it then, with a
 * watch open on the same connection.
 */
type Ending = { at: "handshake" | "tools/list" | "resources/list"; how: 503 | 401 | "cancel" };
const CALLS = ["answered", "renewing", "refused", "reviewed", "clicked", "arrived"] as const;
type Case = {
  yes: Yes;
  ending: Ending | undefined;
  call: (typeof CALLS)[number];
  when: Point;
};

const ENDINGS: (Ending | undefined)[] = [
  undefined,
  ...(["handshake", "tools/list", "resources/list"] as const).flatMap((at) =>
    ([503, 401, "cancel"] as const).map((how) => ({ at, how })),
  ),
];

/** Every case of one yes and one kind of call; a call held on its way starts while the sign-in is still being made. */
function casesOf(yes: Yes, call: Case["call"]): Case[] {
  return ENDINGS.flatMap((ending) => {
    const made = POINTS.slice(0, POINTS.indexOf(ending?.at ?? "resources/list") + 1);
    const points: Point[] = call === "answered" ? [...made, "forget", "after"] : made;
    return points.map((when) => ({ yes, ending, call, when }));
  });
}

type World = Awaited<ReturnType<typeof signedInWorld>>;

/** What is wrong, in words, once a sign-in again that was `kept` or not is over, asking for one more call. */
async function wrongAfter(world: World, kept: boolean): Promise<string[]> {
  const { standIn, carried } = world;
  const wrong: string[] = [];
  const holds = (held: boolean, words: string) => {
    if (!held) wrong.push(words);
  };
  const ran = carried.length;
  holds(!carried.includes(NEW), "the call ran under the new sign-in");
  const last = await world.add("Once it is over");
  holds(!carried.includes(NEW), "the yes covers the new sign-in");
  holds(kept === (last.refused !== undefined), kept ? "the yes stands" : "the yes ended");
  holds(carried.length === ran + (kept ? 0 : 1), "the last call ran or asked wrongly");
  const now = kept ? NEW : EARLIER;
  const whose = [...standIn.lasting].map((key) => standIn.issuedTo.get(key));
  holds(whose.length === 1 && whose[0] === now, `the lasting keys are ${whose.join(" and ")}'s`);
  holds(
    [...standIn.access].every((key) => standIn.issuedTo.get(key) === now),
    "an access key of the other sign-in still works",
  );
  holds((await world.refs()).length === 1, "Secrets keeps another key");
  holds(world.row()?.health === "ok", `the row reads ${world.row()?.health}`);
  // Its access key is good for an hour, so only one let go of has to be renewed.
  holds(!kept || !world.renewals().includes(NEW), "the new sign-in's access key was let go of");
  return wrong;
}

/** What one case broke, in words; none when the rule held. */
async function brokenBy({ yes, ending, call, when }: Case): Promise<string[]> {
  // A modern client answers a refused handshake with the legacy one, which asks for a key anew.
  const era = call === "refused" ? "legacy" : "modern";
  const world = await signedInWorld(era, yes, call !== "clicked");
  const { service, hooks, carried } = world;
  const kept = ending === undefined;
  const over = deferred<void>();
  const arrived = deferred<void>();
  /** A server a tenth of a second slow to renew, counted from the new sign-in's last list. */
  const slow = deferred<void>();
  let calling: Promise<{ refused?: string | undefined }> | undefined;
  const at = async (point: Point) => {
    if (point === when && !calling) {
      if (call === "reviewed") hooks.reviewed = () => over.promise;
      if (call === "renewing") {
        world.endAccess();
        hooks.renewed = async (of) => {
          if (of === "earlier") await Promise.race([over.promise, slow.promise]);
        };
      }
      if (call === "clicked") hooks.prepared = () => over.promise;
      if (call === "refused") await world.disconnect();
      calling = call === "clicked" ? world.click() : world.add("While it signs in");
      if (call === "answered") await calling;
      if (call === "arrived" || call === "refused") await arrived.promise;
    }
    if (point === "resources/list") setTimeout(() => slow.resolve(), 100);
    if (ending?.how === "cancel" && point === ending.at) service.cancelSignIn();
  };
  const fails: typeof hooks.answers = (method, client) =>
    ending &&
    ending.how !== "cancel" &&
    client === NEW &&
    (ending.at === "handshake" || method === ending.at)
      ? ending.how
      : undefined;
  hooks.answers = fails;
  if (call === "arrived") {
    // The watch's end is told to the server before the connection it is on closes.
    await service.look("mcp-notes", MCP_RESOURCE_EVENT, null);
    hooks.answers = async (method, client) => {
      if (method === "notifications/cancelled") await calling;
      if (method === "tools/call" && client === EARLIER) {
        arrived.resolve();
        await over.promise;
      }
      return fails(method, client);
    };
  }
  // Review INF-23432: a key refused under a sign-in since replaced signed the new one out.
  if (call === "refused") {
    let handshakes = 0;
    hooks.answers = async (method, client) => {
      if (method !== "initialize" || client !== EARLIER) return fails(method, client);
      handshakes += 1;
      if (handshakes === 1) {
        world.endAccess();
        return 401;
      }
      arrived.resolve();
      await over.promise;
      return kept ? 401 : undefined;
    };
  }
  await at("before");
  hooks.at = at;
  const failed = await service.signInAgain("mcp-notes").then(
    () => false,
    () => true,
  );
  over.resolve();
  await at("after");
  const first = await calling;
  hooks.answers = undefined;
  hooks.at = undefined;
  hooks.reviewed = undefined;
  hooks.prepared = undefined;
  const ran = carried.length === 1 && first?.refused === undefined;
  const broken = await wrongAfter(world, kept);
  if (failed === kept) broken.push(kept ? "it was not kept" : "it was kept");
  if (!first) broken.push("no call was made");
  // A call answered before the new sign-in is kept runs as it always did, and every one does when it is not.
  if (!ran && (!kept || (call === "answered" && when !== "forget" && when !== "after")))
    broken.push("the call did not run");
  await world.end();
  return broken;
}

/**
 * A yes is read and its call leaves a few steps of the app's own queue
 * later, with nothing outside to wait on between, and the new sign-in is
 * kept in one such step. So two calls are held as the sign-in again is
 * otherwise done: one with the reviewer, and one whose key the server
 * refused, whose renewal the sign-in again waits on. The two waits end
 * `steps` steps apart, the renewal's first when that is above zero.
 */
const STEPS = Array.from({ length: 26 }, (_, at) => at - 5);
async function brokenInStep(
  yes: Yes,
  steps: number,
): Promise<{ broken: string[]; asked: boolean }> {
  const world = await signedInWorld("modern", yes);
  const { service, hooks } = world;
  const [review, renewal, reviewing, renewing] = [
    deferred<void>(),
    deferred<void>(),
    deferred<void>(),
    deferred<void>(),
  ];
  const calls: ReturnType<typeof world.add>[] = [];
  hooks.at = async (point) => {
    if (point !== "resources/list") return;
    hooks.at = undefined;
    hooks.reviewed = () => {
      reviewing.resolve();
      return review.promise;
    };
    calls.push(world.add("With the reviewer"));
    await reviewing.promise;
    hooks.reviewed = undefined;
    hooks.prepared = async () => world.endAccess();
    hooks.renewed = () => {
      renewing.resolve();
      return renewal.promise;
    };
    calls.push(world.add("With a key the server refuses"));
    await renewing.promise;
    // The new sign-in's last list is answered, and it comes to its wait on the renewal, meanwhile.
    setTimeout(async () => {
      const [first, second] = steps < 0 ? [review, renewal] : [renewal, review];
      first.resolve();
      for (let step = 0; step < Math.abs(steps); step += 1) await Promise.resolve();
      second.resolve();
    }, 100);
  };
  await service.signInAgain("mcp-notes");
  const [reviewed] = await Promise.all(calls);
  hooks.prepared = undefined;
  hooks.renewed = undefined;
  const asked = world.asks().length > 0;
  const broken = await wrongAfter(world, true);
  if (!reviewed) broken.push("no call was made");
  await world.end();
  return { broken, asked };
}

/** Each case's answer, eight worlds at a time: each has its own servers, Secrets and record. */
async function eachOf<Case, Answer>(
  cases: readonly Case[],
  answer: (one: Case) => Promise<Answer>,
): Promise<Answer[]> {
  const answers: Answer[] = [];
  const waiting = cases.entries();
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (const [at, one] of waiting) answers[at] = await answer(one);
    }),
  );
  return answers;
}

// Review INF-23432's finding: a renewal of the new sign-in still running as it
// is kept gave its keys to nobody, and its lasting key was spent twice.
it("keeps a new sign-in only once a renewal of its own key is through", async () => {
  const world = await signedInWorld("legacy", "always", true, { rotate: true });
  const { standIn, hooks } = world;
  const [streaming, renewing, listed] = [deferred<void>(), deferred<void>(), deferred<void>()];
  let refuse = () => {};
  // A server of that era may refuse the stream the client opens beside its lists.
  standIn.hold = (bearer, reply) => {
    if (reply.req.method !== "GET" || standIn.issuedTo.get(bearer ?? "") !== NEW) return false;
    standIn.hold = undefined;
    refuse = () => reply.writeHead(401).end();
    streaming.resolve();
    return true;
  };
  hooks.renewed = () => {
    renewing.resolve();
    return listed.promise;
  };
  hooks.at = async (point) => {
    if (point !== "resources/list") return;
    hooks.at = undefined;
    await streaming.promise;
    refuse();
    await renewing.promise;
    // The last list is answered, and the sign-in again comes to its wait on the renewal, meanwhile.
    setTimeout(() => listed.resolve(), 100);
  };

  await world.service.signInAgain("mcp-notes");

  await world.add("Not yet");
  await world.click();
  expect(world.carried).toEqual([NEW]);
  expect(world.renewals()).toEqual([NEW]);
  expect(world.row()?.health).toBe("ok");
});

describe("a yes and the sign-in it was given under", () => {
  it.each((["always", "task"] as const).flatMap((yes) => CALLS.map((call) => ({ yes, call }))))(
    "hold together at every point a call is $call, on a yes kept as $yes",
    async ({ yes, call }) => {
      const cases = casesOf(yes, call);
      const broken = await eachOf(cases, async (one) =>
        (await brokenBy(one)).map((words) => `${JSON.stringify(one)}: ${words}`),
      );

      expect(broken.flat()).toEqual([]);
      expect(cases).toHaveLength(call === "answered" ? 81 : 61);
    },
    60_000,
  );

  it.each(["always", "task"] as const)(
    "hold together whichever of a call and the new sign-in goes first, on a yes kept as %s",
    async (yes) => {
      const ended = await eachOf(STEPS, (steps) => brokenInStep(yes, steps));

      expect(
        ended.flatMap(({ broken }, at) => broken.map((words) => `${STEPS[at]} steps: ${words}`)),
      ).toEqual([]);
      // The steps reach both sides: a call let go under the earlier sign-in, and one that asks under the new.
      expect(ended.at(0)?.asked).toBe(false);
      expect(ended.at(-1)?.asked).toBe(true);
    },
    60_000,
  );
});
