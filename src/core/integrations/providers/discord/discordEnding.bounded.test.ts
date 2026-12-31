import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deferred } from "../../../../../tests/helpers/deferred";
import { serveDiscord } from "../../../../../tests/helpers/discordStandIn";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { discordIntegration } from "./discordIntegration";

const closing: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

/**
 * A Discord bot's token that was removed or replaced leaves Secrets, whenever
 * the app closes meanwhile (INF-24117, as INF-23444 settled it for MCP
 * servers): the next start that finds Secrets open forgets it.
 */
async function botWorld() {
  const discord = await serveDiscord();
  closing.push(() => discord.close());
  const secrets = integrationKeys();
  const root = scratchDir("discord-ending-");
  const start = (keys = secrets.keys) =>
    discordIntegration({
      root,
      keys,
      now: () => Date.parse("2026-12-23T18:00:00Z"),
      changed: () => {},
      version: "0.8.24-test",
      reach: discord.url,
    });
  const binding = start();
  await binding.add({ token: discord.token });
  return {
    discord,
    secrets,
    binding,
    file: (name: string) => join(root, name),
    nextStart: async () => {
      const next = start(secrets.restart());
      await next.moveKeys();
      return next;
    },
    labels: async () => (await secrets.entries()).map((entry) => entry.label),
  };
}

type World = Awaited<ReturnType<typeof botWorld>>;

const TOKEN = "Harbor Helper bot token";
const ENDINGS: Record<string, { run: (world: World) => Promise<unknown>; labels: string[] }> = {
  "removing the bot": { run: async (world) => world.binding.remove?.("discord"), labels: [] },
  "giving it a new token": {
    run: (world) => world.binding.replaceToken("discord", world.discord.token),
    labels: [TOKEN],
  },
};

describe("the app closing while a Discord bot's token ends", () => {
  it.each(
    Object.keys(ENDINGS).flatMap((ending) =>
      (["before", "after"] as const).flatMap((when) =>
        (["open", "locked"] as const).map((secretsAre) => ({ ending, when, secretsAre })),
      ),
    ),
  )(
    "leaves no token of it in Secrets, closed $when it is forgotten by $ending, next start $secretsAre",
    async ({ ending, when, secretsAre }) => {
      const world = await botWorld();
      const { run, labels } = ENDINGS[ending] as (typeof ENDINGS)[string];
      const { keys } = world.secrets;
      const forgetHidden = keys.forgetHidden.bind(keys);
      const closed = deferred<void>();
      keys.forgetHidden = async (ref) => {
        if (when === "after") await forgetHidden(ref);
        closed.resolve();
        return new Promise<never>(() => {});
      };
      void run(world);
      await closed.promise;
      if (secretsAre === "locked") {
        world.secrets.custody.state = "locked";
        await world.nextStart();
        world.secrets.custody.state = "open";
      }
      const next = await world.nextStart();
      expect(await world.labels()).toEqual(labels);
      expect(next.connections()).toHaveLength(labels.length);
      expect(existsSync(world.file("discord-ending.json"))).toBe(false);
    },
  );
});

it("keeps the bot's earlier token alone when its new one cannot be saved", async () => {
  const world = await botWorld();
  const file = world.file("discord.json");
  rmSync(file);
  mkdirSync(join(file, "in-the-way"), { recursive: true });
  await expect(world.binding.replaceToken("discord", world.discord.token)).rejects.toThrow();
  expect(await world.labels()).toEqual([TOKEN]);
  await world.binding.check("discord");
  expect(world.binding.connections()).toMatchObject([{ account: "Harbor Helper" }]);
});

describe("a Discord bot removed while Secrets is locked", () => {
  const removedLocked = async () => {
    const world = await botWorld();
    world.secrets.custody.state = "locked";
    await world.binding.remove?.("discord");
    expect(world.binding.connections()).toEqual([]);
    world.secrets.custody.state = "open";
    return world;
  };

  it("has its token forgotten by the next start that finds Secrets open", async () => {
    const world = await removedLocked();
    expect(await world.labels()).toEqual([TOKEN]);
    await world.nextStart();
    expect(await world.labels()).toEqual([]);
  });

  it("leaves the same bot's new token, connected again before that start", async () => {
    const world = await removedLocked();
    await world.binding.add({ token: world.discord.token });
    const next = await world.nextStart();
    expect(await world.labels()).toEqual([TOKEN]);
    await next.check("discord");
    expect(next.connections().map((row) => row.health)).toEqual(["ok"]);
  });

  it("keeps every token while the saved bots cannot be read whole", async () => {
    const world = await removedLocked();
    await world.binding.add({ token: world.discord.token });
    const file = world.file("discord.json");
    const saved = readFileSync(file, "utf8");
    // As a later build might save it: a field this build does not know.
    writeFileSync(file, saved.replace('"bots":[{', '"bots":[{"voice":true,'));
    await world.nextStart();
    expect(await world.labels()).toEqual([TOKEN, TOKEN]);
    writeFileSync(file, saved);
    await world.nextStart();
    expect(await world.labels()).toEqual([TOKEN]);
  });
});
