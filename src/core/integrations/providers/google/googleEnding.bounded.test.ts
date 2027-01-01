import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NOTICE_ACCEPTED } from "@shared/integrations";
import { afterEach, describe, expect, it } from "vitest";
import { deferred } from "../../../../../tests/helpers/deferred";
import {
  OWN_CLIENT_ID,
  OWN_CLIENT_SECRET,
  SECOND_ACCOUNT,
  SECOND_CLIENT_ID,
  SECOND_CLIENT_SECRET,
} from "../../../../../tests/helpers/googleStandIn";
import { type GoogleWorld, googleWorld } from "../../../../../tests/helpers/googleWorld";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

/**
 * A Google sign-in that was removed or replaced ends whole, whenever the app
 * closes meanwhile (INF-24117, as INF-23444 settled it for MCP servers): the
 * next start that finds Secrets open leaves no key of it there, and none that
 * Google still renews.
 */

// Secrets zero-fills a value once it keeps it, so each keep gets its own copy.
const client = (id: string, secret: string) => ({ id, secret: Buffer.from(secret, "utf8") });
const own = () => client(OWN_CLIENT_ID, OWN_CLIENT_SECRET);
const second = () => client(SECOND_CLIENT_ID, SECOND_CLIENT_SECRET);

type Step = "revoke" | "before use" | "after use" | "before forget" | "after forget";

/** One account signed in with the person's own client, over a Secrets whose steps a test can stop at. */
async function signedIn() {
  const world = await googleWorld(cleanup, undefined, false, undefined, undefined, false);
  await world.binding.keepClient(own());
  await world.integrations.signIn("google", NOTICE_ACCEPTED);
  return world;
}

/** The app's next start, once it has ended what the last one left. */
async function nextStart(world: GoogleWorld) {
  await world.restart();
  await world.binding.moveKeys();
}

/** Runs `at` at each step an ending goes through; what it answers holds that step. */
function watch(world: GoogleWorld, at: (step: Step) => Promise<void> | undefined) {
  const keys = world.keys.keys;
  const forgetHidden = keys.forgetHidden.bind(keys);
  const use = keys.use.bind(keys);
  keys.forgetHidden = async (ref) => {
    await at("before forget");
    const gone = await forgetHidden(ref);
    await at("after forget");
    return gone;
  };
  keys.use = async (input) => {
    // A code exchange belongs to the new sign-in, not to the one that ends.
    if ("exchange" in (input.input as object)) return use(input);
    await at("before use");
    const used = await use(input);
    await at("after use");
    return used;
  };
  world.google.knobs.onRevoke = () => void at("revoke");
}

const labels = async (world: GoogleWorld) =>
  (await world.keys.entries()).map((entry) => entry.label).sort();
const accounts = (world: GoogleWorld) =>
  world.integrations.view().integrations.map((row) => row.account);

const ENDINGS: Record<
  string,
  {
    arrange?: (world: GoogleWorld) => Promise<unknown>;
    run: (world: GoogleWorld) => unknown;
    through: Step[];
    labels: string[];
    rows: number;
  }
> = {
  "removing the connection": {
    run: (world) => world.integrations.remove("google"),
    through: ["revoke", "before forget", "after forget"],
    labels: [],
    rows: 0,
  },
  "removing the connection with no access key in memory": {
    arrange: (world) => world.restart(),
    run: (world) => world.integrations.remove("google"),
    through: ["before use", "after use", "revoke", "before forget", "after forget"],
    labels: [],
    rows: 0,
  },
  "removing a further account": {
    arrange: async (world) => {
      world.google.knobs.account = SECOND_ACCOUNT;
      await world.binding.keepClient(second(), { add: true });
      await world.integrations.signIn("google", NOTICE_ACCEPTED, { add: true });
    },
    run: (world) => {
      const row = world.integrations
        .view()
        .integrations.find((one) => one.account === SECOND_ACCOUNT);
      return world.integrations.remove(row?.id ?? "");
    },
    through: ["revoke", "before forget", "after forget"],
    labels: ["Google client", "Google sign-in"],
    rows: 1,
  },
  "signing in again": {
    run: (world) => world.integrations.signIn("google", NOTICE_ACCEPTED, { connection: "google" }),
    through: ["before forget", "after forget"],
    labels: ["Google client", "Google sign-in"],
    rows: 1,
  },
  "setting up another client": {
    run: (world) => world.binding.keepClient(second()),
    through: ["before forget", "after forget"],
    labels: ["Google client", "Google sign-in"],
    rows: 1,
  },
};

/** One world whose app closes at the `at`-th step of `ending`, and what the starts after it left. */
async function closedAt(ending: string, secretsAre: "open" | "locked", at: number) {
  const { arrange, run, labels: kept, rows } = ENDINGS[ending] as (typeof ENDINGS)[string];
  const world = await signedIn();
  await arrange?.(world);
  const grants = world.google.lasting().length;
  const steps: Step[] = [];
  const closed = deferred<void>();
  const through = deferred<void>();
  watch(world, (step) => {
    steps.push(step);
    if (steps.length <= at) return undefined;
    closed.resolve();
    return new Promise<never>(() => {});
  });
  void Promise.resolve(run(world)).then(() => through.resolve());
  if (at === Number.POSITIVE_INFINITY) {
    await through.promise;
    // A removal that renews to have a key to revoke with answers before it is through.
    await expect.poll(() => labels(world)).toEqual(kept);
  } else await closed.promise;
  world.google.knobs.onRevoke = undefined;
  if (secretsAre === "locked") {
    world.keys.custody.state = "locked";
    await nextStart(world);
    world.keys.custody.state = "open";
  }
  await nextStart(world);
  const where = { closed: steps[at], at, secretsAre };
  const removed = ending.startsWith("removing");
  return {
    steps,
    left: {
      ...where,
      labels: await labels(world),
      rows: accounts(world).length,
      grants: removed ? world.google.lasting().length : undefined,
      record: existsSync(join(world.dir, "google-ending.json")),
    },
    right: {
      ...where,
      labels: kept,
      rows,
      grants: removed ? grants - 1 : undefined,
      record: false,
    },
  };
}

describe("the app closing while a Google sign-in ends", () => {
  it.each(Object.keys(ENDINGS))(
    "leaves no key of it in Secrets, and none Google renews, at any point of %s",
    async (ending) => {
      const { steps, left, right } = await closedAt(ending, "open", Number.POSITIVE_INFINITY);
      expect(left).toEqual(right);
      expect(steps).toEqual(expect.arrayContaining(ENDINGS[ending]?.through ?? []));
      const closed = await Promise.all(
        steps.flatMap((_, at) =>
          (["open", "locked"] as const).map((secretsAre) => closedAt(ending, secretsAre, at)),
        ),
      );
      expect(closed.map((one) => one.left)).toEqual(closed.map((one) => one.right));
    },
  );
});

describe("a Google sign-in removed while Secrets is locked", () => {
  it("is ended by the next start that finds Secrets open", async () => {
    const world = await signedIn();
    world.keys.custody.state = "locked";
    await world.integrations.remove("google");
    expect(accounts(world)).toEqual([]);
    await nextStart(world);
    world.keys.custody.state = "open";
    expect(await labels(world)).toEqual(["Google client", "Google sign-in"]);
    await nextStart(world);
    expect(await labels(world)).toEqual([]);
    expect(world.google.lasting()).toEqual([]);
  });

  it("leaves the same account's new sign-in working, made before that start", async () => {
    const world = await signedIn();
    // With no access key in memory and Secrets locked, Google is not told: the removed key still renews.
    await world.restart();
    world.keys.custody.state = "locked";
    await world.integrations.remove("google");
    await nextStart(world);
    world.keys.custody.state = "open";
    expect(world.google.lasting()).toHaveLength(1);
    await world.binding.keepClient(own());
    await world.integrations.signIn("google", NOTICE_ACCEPTED);
    const revoked = world.google.revoked.length;
    await nextStart(world);
    expect(await labels(world)).toEqual(["Google client", "Google sign-in"]);
    // One grant holds both sign-ins at Google, so telling it to forget either would end the new one.
    expect(world.google.revoked).toHaveLength(revoked);
    allowIntegrationReads(world.integrations);
    const listed = await world.integrations
      .forTask("task-1")
      .call("google", "search_mail", { max: 1 }, undefined, "To read the mail.");
    expect(listed.refused).toBeUndefined();
  });

  it("is not ended at Google while the sign-in made since cannot be read", async () => {
    const world = await signedIn();
    await world.restart();
    world.keys.custody.state = "locked";
    await world.integrations.remove("google");
    await nextStart(world);
    world.keys.custody.state = "open";
    await world.binding.keepClient(own());
    await world.integrations.signIn("google", NOTICE_ACCEPTED);
    const file = join(world.dir, "google.json");
    const record = readFileSync(file, "utf8");
    const revoked = world.google.revoked.length;
    writeFileSync(file, '{"later":true}');
    await nextStart(world);
    expect(world.google.revoked).toHaveLength(revoked);
    writeFileSync(file, record);
    await nextStart(world);
    expect(world.google.revoked).toHaveLength(revoked);
    expect(await labels(world)).toEqual(["Google client", "Google sign-in"]);
  });

  it("ends beside another removed with it that shares its client", async () => {
    const world = await signedIn();
    // Signed in again as another account and added: both rows keep one client's secret.
    world.google.knobs.account = SECOND_ACCOUNT;
    await world.integrations.signIn("google", NOTICE_ACCEPTED, { connection: "google" });
    const { id } = await world.integrations.answerOtherAccount("google", true);
    expect(await labels(world)).toEqual(["Google client", "Google sign-in", "Google sign-in"]);
    await world.restart();
    world.keys.custody.state = "locked";
    await world.integrations.remove("google");
    await world.integrations.remove(id ?? "");
    world.keys.custody.state = "open";
    await nextStart(world);
    expect(await labels(world)).toEqual([]);
    expect(world.google.lasting()).toEqual([]);
  });

  it("goes with a sign-in held as another account that was never added", async () => {
    const world = await signedIn();
    world.google.knobs.account = SECOND_ACCOUNT;
    await world.integrations.signIn("google", NOTICE_ACCEPTED, { connection: "google" });
    world.keys.custody.state = "locked";
    await nextStart(world);
    world.keys.custody.state = "open";
    expect(await labels(world)).toEqual(["Google client", "Google sign-in", "Google sign-in"]);
    await nextStart(world);
    expect(await labels(world)).toEqual(["Google client", "Google sign-in"]);
    expect(accounts(world)).toHaveLength(1);
  });

  it("keeps every key while a saved Google file cannot be read whole", async () => {
    const world = await signedIn();
    world.keys.custody.state = "locked";
    await world.integrations.remove("google");
    world.keys.custody.state = "open";
    const file = join(world.dir, "google-client.json");
    writeFileSync(file, '{"id":"later","later":true}');
    await nextStart(world);
    expect(await labels(world)).toEqual(["Google client", "Google sign-in"]);
    writeFileSync(file, JSON.stringify({ id: "gone", secret: "none" }));
    await nextStart(world);
    expect(await labels(world)).toEqual([]);
  });
});

it("the same account signing in again while its removed key renews keeps its new sign-in", async () => {
  const world = await signedIn();
  await world.restart();
  const [renewed, released] = [deferred<void>(), deferred<void>()];
  watch(world, (step) => {
    if (step !== "after use") return undefined;
    renewed.resolve();
    return released.promise;
  });
  const removing = world.integrations.remove("google");
  await renewed.promise;
  await world.binding.keepClient(own());
  await world.integrations.signIn("google", NOTICE_ACCEPTED);
  const revoked = world.google.revoked.length;
  released.resolve();
  await removing;
  await expect.poll(() => existsSync(join(world.dir, "google-ending.json"))).toBe(false);
  expect(world.google.revoked).toHaveLength(revoked);
  expect(await labels(world)).toEqual(["Google client", "Google sign-in"]);
});

// As INF-23444 found for MCP servers: a renewal still running kept the key it brought after Remove forgot it.
it("a renewal held as its connection is removed leaves no key it brought", async () => {
  const world = await signedIn();
  await world.restart();
  const keys = world.keys.keys;
  const [renewed, released] = [deferred<void>(), deferred<void>()];
  const use = keys.use.bind(keys);
  keys.use = async (input) => {
    keys.use = use;
    await use(input);
    renewed.resolve();
    await released.promise;
    // Google may hand a new lasting key with a renewal.
    const body = { access_token: "ya29.late", expires_in: 3599, refresh_token: "1//0g-late" };
    return { state: "completed", result: Response.json(body) };
  };
  const checking = world.integrations.check("google");
  await renewed.promise;
  const removing = world.integrations.remove("google");
  // A Remove that waits for no renewal has forgotten the key by then.
  await Promise.race([
    expect
      .poll(() => labels(world), { timeout: 300 })
      .toEqual([])
      .catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 300)),
  ]);
  released.resolve();
  await Promise.all([checking, removing]);
  await expect.poll(() => labels(world)).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await labels(world)).toEqual([]);
});
