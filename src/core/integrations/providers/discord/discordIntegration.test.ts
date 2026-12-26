import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DISCORD_PERMISSIONS, discordInvite, parseDiscordLink } from "@shared/discord";
import { fencedSpans } from "@shared/outsideData";
import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DISCORD_STAND_IN as S, serveDiscord } from "../../../../../tests/helpers/discordStandIn";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { integrationApprovalCard } from "../../../orchestrator/integrationApprovalCard";
import { lastingYes, scopeOf } from "../../../yeses/integrationYeses";
import { IntegrationSettingsStore, IntegrationsService } from "../..";
import { DISCORD_ACTIONS, discordChannelScope } from "./discordActions";
import { discordIntegration } from "./discordIntegration";

/**
 * Discord through a bot of the person's own (docs/integrations.md,
 * "Discord"; part 1 of the approved plan for a built-in Discord
 * integration): the fixed action table, a send's yes covering one channel,
 * Discord's links, its 429, 401 and 403 answers, the ping rule, and the
 * token kept in Secrets alone and forgotten with the row. The stand-in
 * Discord (`tests/helpers/discordStandIn.ts`) stands at Discord's address,
 * as `INFINITARY_DISCORD_URL` puts it in a run.
 */

vi.setConfig({ testTimeout: 15_000 });

const closing: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

const GENERAL_LINK = `https://discord.com/channels/${S.server.id}/${S.general}`;

async function discordWorld(options: Parameters<typeof serveDiscord>[0] = {}) {
  const discord = await serveDiscord(options);
  closing.push(() => discord.close());
  const secrets = integrationKeys();
  const root = scratchDir("discord-");
  let clock = Date.parse("2026-12-23T18:00:00Z");
  const binding = discordIntegration({
    root,
    keys: secrets.keys,
    now: () => clock,
    changed: () => {},
    version: "0.8.21-test",
    reach: discord.url,
  });
  const caller = { kind: "firstmate" as const };
  const call = (action: string, input: unknown) => {
    const spec = DISCORD_ACTIONS.find((each) => each.name === action);
    if (!spec) throw new Error(`no ${action}`);
    return binding.call("discord", action, spec.input.parse(input), caller);
  };
  const reached = () => discord.requests.length;
  return {
    discord,
    secrets,
    root,
    binding,
    call,
    reached,
    later: (ms: number) => {
      clock += ms;
    },
  };
}

describe("Discord's action table", () => {
  it("offers the plan's reads, sends and changes, with only deleting marked destructive", () => {
    // The approved plan's fixed table, typed from the plan's words.
    expect(
      DISCORD_ACTIONS.map((spec) => [spec.name, spec.effect, spec.destructive ?? false]),
    ).toEqual([
      ["list_servers", "reads", false],
      ["list_channels", "reads", false],
      ["read_messages", "reads", false],
      ["read_message", "reads", false],
      ["search_messages", "reads", false],
      ["list_threads", "reads", false],
      ["read_member", "reads", false],
      ["list_pins", "reads", false],
      ["save_attachment", "reads", false],
      ["send_message", "sends", false],
      ["start_thread", "sends", false],
      ["add_reaction", "changes", false],
      ["edit_message", "changes", false],
      ["delete_message", "changes", true],
    ]);
    expect(DISCORD_ACTIONS.find((spec) => spec.name === "save_attachment")?.delivers).toBe("file");
  });

  it("invites the bot with the plan's eight permissions and no others", () => {
    // View Channels, Send Messages, Embed Links, Attach Files, Read Message History,
    // Add Reactions, Create Public Threads and Send Messages in Threads, by Discord's bits.
    expect(DISCORD_PERMISSIONS).toBe(309237763136n);
    const invite = new URL(discordInvite(S.application));
    expect(invite.origin + invite.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(Object.fromEntries(invite.searchParams)).toEqual({
      client_id: S.application,
      scope: "bot",
      permissions: "309237763136",
    });
  });
});

describe("Discord's links", () => {
  it("reads a message link, a direct message's and a thread's, and refuses any other address", () => {
    expect(parseDiscordLink(`${GENERAL_LINK}/1319876543210987654`)).toEqual({
      server: S.server.id,
      channel: S.general,
      message: "1319876543210987654",
    });
    expect(
      parseDiscordLink(`https://discord.com/channels/@me/${S.direct}/1319876543210987654`),
    ).toEqual({
      server: "@me",
      channel: S.direct,
      message: "1319876543210987654",
    });
    expect(
      parseDiscordLink(`https://ptb.discord.com/channels/${S.server.id}/${S.general}`),
    ).toEqual({
      server: S.server.id,
      channel: S.general,
    });
    for (const other of [
      `http://discord.com/channels/${S.server.id}/${S.general}`,
      `https://discord.com.example/channels/${S.server.id}/${S.general}`,
      `https://discord.com/channels/${S.server.id}`,
      `https://discord.com/channels/general/${S.general}`,
      `https://discord.com/invite/abc123`,
    ])
      expect(parseDiscordLink(other)).toBeUndefined();
  });
});

describe("a send's yes", () => {
  // Formal verification, bounded check: every pair of send inputs built from these
  // forms shares a scope exactly when both name the same channel, or both the
  // person's direct messages (the plan: "A send's yes covers one channel").
  it("covers one channel, read the same from its id or any link to it, and nothing else", () => {
    const channels = [S.general, S.releases, "1300000000000000001"];
    const forms = (channel: string) => [
      channel,
      ` ${channel} `,
      `https://discord.com/channels/${S.server.id}/${channel}`,
      `https://discord.com/channels/${S.server.id}/${channel}/1319876543210987654`,
      `https://canary.discord.com/channels/${S.server.id}/${channel}/1319876543210987655`,
      `https://discord.com/channels/@me/${channel}`,
    ];
    type Case = { input: Record<string, unknown>; place: string };
    const cases: Case[] = [
      ...channels.flatMap((channel) =>
        forms(channel).flatMap((form) => [
          { input: { channel: form, content: "Build is green." }, place: channel },
          {
            input: {
              channel: form,
              content: "Deploying now.",
              reply_to: "1319876543210987654",
              ping: [S.owner.id],
            },
            place: channel,
          },
          { input: { channel: form, name: "1.4 rollout" }, place: channel },
        ]),
      ),
      { input: { direct: true, content: "Your report is ready." }, place: "direct" },
      { input: { direct: true, content: "Second note.", ping: [S.owner.id] }, place: "direct" },
    ];
    let pairs = 0;
    for (const a of cases)
      for (const b of cases) {
        pairs++;
        const same = discordChannelScope(a.input).key === discordChannelScope(b.input).key;
        expect(same, `${JSON.stringify(a.input)} / ${JSON.stringify(b.input)}`).toBe(
          a.place === b.place,
        );
      }
    expect(pairs).toBe(cases.length ** 2);
  });

  it("covers a call whose channel cannot be read, or that names a channel and direct, only as itself", () => {
    const odd = [
      { channel: "general", content: "Hi" },
      { channel: "https://example.com/channels/1/2", content: "Hi" },
      { channel: S.general, direct: true, content: "Hi" },
    ];
    for (const input of odd) {
      const key = discordChannelScope(input).key;
      expect(key).toBe(`exact ${JSON.stringify(input)}`);
      expect(key).not.toBe(discordChannelScope({ channel: S.general, content: "Hi" }).key);
    }
  });

  it("offers no lasting yes to delete: each message's delete is its own call", () => {
    const remove = DISCORD_ACTIONS.find((spec) => spec.name === "delete_message");
    if (!remove) throw new Error("no delete_message");
    const one = scopeOf(remove, { channel: S.general, message: "1319876543210987654" });
    const other = scopeOf(remove, { channel: S.general, message: "1319876543210987655" });
    expect(one.key).not.toBe(other.key);
    expect(lastingYes(remove, one)).toBe("none");
  });
});

/** The Discord binding behind the integrations service, with asks kept in memory as a task's are. */
async function discordService() {
  const world = await discordWorld();
  await world.binding.add({ token: world.discord.token });
  const kept = new Map<string, IntegrationAsk>();
  const allowances = new Map<string, IntegrationAllowance[]>();
  const service = new IntegrationsService({
    bindings: [world.binding],
    store: new IntegrationSettingsStore(scratchDir("discord-settings-")),
    asks: {
      keep: (_taskId, ask) => {
        kept.set(ask.id, ask);
      },
      keepForFirstmate: (ask) => {
        kept.set(ask.id, ask);
        return `integration-ask-${ask.id}`;
      },
      keepForPanel: (ask) => {
        kept.set(ask.id, ask);
        return { card: `integration-ask-${ask.id}` };
      },
      present: () => {},
      take: (_taskId, id) => {
        const ask = kept.get(id);
        if (!ask || ask.sentAt !== undefined) return { refused: "already taken or absent" };
        ask.sentAt = Date.now();
        return { ask };
      },
      record: () => {},
      allow: (taskId, allowance) => {
        allowances.set(taskId, [...(allowances.get(taskId) ?? []), allowance]);
      },
      allowances: (taskId) => allowances.get(taskId) ?? [],
    },
  });
  const call = (task: string, action: string, input: unknown) =>
    service
      .forTask(task)
      .call("Discord", action, input, undefined, "Tell the crew the build is out.");
  const latest = () => {
    const ask = [...kept.values()].at(-1);
    if (!ask) throw new Error("no ask was kept");
    return ask;
  };
  const sent = () =>
    world.discord.requests
      .filter((request) => request.method !== "GET")
      .map((r) => `${r.method} ${r.path}`);
  return { ...world, service, call, latest, kept, sent };
}

describe("Discord through the integrations service", () => {
  it("runs a later send to the same channel under a task's yes, and asks for another channel", async () => {
    const f = await discordService();
    expect(
      (await f.call("task-1", "send_message", { channel: S.general, content: "Build is out." }))
        .refused,
    ).toBe("refused");
    expect((await f.service.sendAsk("task-1", f.latest().id, "task")).outcome).toEqual({
      kind: "ran",
    });
    const asks = f.kept.size;
    expect(
      await f.call("task-1", "send_message", {
        channel: GENERAL_LINK,
        content: "Notes are pinned.",
      }),
    ).not.toHaveProperty("refused");
    expect(f.kept.size).toBe(asks);
    expect(
      (await f.call("task-1", "send_message", { channel: S.releases, content: "Build is out." }))
        .refused,
    ).toBe("refused");
    expect(f.kept.size).toBe(asks + 1);
    expect(f.sent()).toEqual([
      `POST channels/${S.general}/messages`,
      `POST channels/${S.general}/messages`,
    ]);
  });

  it("asks for every delete, and refuses Always allow on one", async () => {
    const f = await discordService();
    await f.call("task-1", "send_message", { channel: S.general, content: "First." });
    await f.service.sendAsk("task-1", f.latest().id, "task");
    await f.call("task-1", "send_message", { channel: S.general, content: "Second." });
    const own = f.discord.messages.filter((m) => m.author.id === S.bot.id).map((m) => m.id);
    expect(own).toHaveLength(2);
    expect(
      (await f.call("task-1", "delete_message", { channel: S.general, message: own[0] })).refused,
    ).toBe("refused");
    expect(f.latest().always).toBe("none");
    const card = integrationApprovalCard(f.latest(), {
      id: "task-1",
      title: "Tidy the test channel",
    });
    expect(card.body).toContain("The same kind of request to this address");
    expect(card.body).not.toContain("Any removal in this project");
    expect(card.body).toContain(`channels/${S.general}/messages/${own[0]}`);
    expect((await f.service.sendAsk("task-1", f.latest().id, "always")).outcome).toEqual({
      kind: "refused",
      why: "The captain's card offered no lasting yes for this call. Nothing ran.",
    });
    await f.call("task-1", "delete_message", { channel: S.general, message: own[0] });
    expect((await f.service.sendAsk("task-1", f.latest().id, "task")).outcome).toEqual({
      kind: "ran",
    });
    expect(
      (await f.call("task-1", "delete_message", { channel: S.general, message: own[1] })).refused,
    ).toBe("refused");
    expect(f.sent().filter((each) => each.startsWith("DELETE"))).toEqual([
      `DELETE channels/${S.general}/messages/${own[0]}`,
    ]);
  });

  it("hands a read's answer to the crew fenced as discord-data", async () => {
    const f = await discordService();
    const look = () =>
      f.service.call(
        { kind: "firstmate" },
        "Discord",
        "read_messages",
        { channel: S.general },
        "Read the channel.",
      );
    await look();
    expect((await f.service.sendAsk("firstmate", f.latest().id, "always")).outcome).toEqual({
      kind: "ran",
    });
    const read = await look();
    expect(read).not.toHaveProperty("refused");
    const span = fencedSpans(read.text).find((each) => each.label === "discord-data");
    expect(span?.words).toContain("the 1.4 build is on the staging box");
    expect(read.text.split(span?.words ?? "")[0]).not.toContain("staging box");
  });
});

describe("a Discord row", () => {
  it("checks the token with Discord, keeps it in Secrets alone, and spends it only toward Discord", async () => {
    const world = await discordWorld();
    const id = await world.binding.add({ token: world.discord.token });
    expect(id).toBe("discord");
    const [row] = world.binding.connections();
    expect(row).toMatchObject({
      account: S.bot.username,
      health: "ok",
      discord: {
        application: S.application,
        messageContent: true,
        servers: [{ id: S.server.id, name: S.server.name }],
      },
    });
    expect(row?.fence).toBeUndefined();
    expect(world.binding.fence).toBe("discord-data");
    expect(world.binding.kept).toBeUndefined();
    const saved = readFileSync(join(world.root, "discord.json"), "utf8");
    expect(saved).not.toContain(world.discord.token);
    const entries = await world.secrets.entries();
    expect(entries.map((entry) => entry.label)).toContain(`${S.bot.username} bot token`);

    const before = world.reached();
    const answer = await world.call("list_servers", {});
    expect(JSON.parse(answer.text)).toEqual([{ id: S.server.id, name: S.server.name }]);
    const sent = world.discord.requests.slice(before);
    expect(sent.map((each) => `${each.method} ${each.path}`)).toEqual(["GET users/@me/guilds"]);
    expect(sent[0]?.authorization).toBe(`Bot ${world.discord.token}`);
    expect(sent[0]?.userAgent).toBe("DiscordBot (https://getinfinitary.com, 0.8.21-test)");
  });

  it("refuses a token Discord refuses, and adds nothing", async () => {
    const world = await discordWorld();
    await expect(world.binding.add({ token: "not-the-bot-token" })).rejects.toThrow(
      /refused that token/,
    );
    expect(world.binding.connections()).toEqual([]);
    expect((await world.secrets.entries()).length).toBe(0);
  });

  it("says when Message Content Intent is off", async () => {
    const world = await discordWorld({ messageContent: false });
    await world.binding.add({ token: world.discord.token });
    expect(world.binding.connections()[0]?.discord?.messageContent).toBe(false);
  });

  it("lists only the channels the bot can see, and names the permission a 403 lacks", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const listed = JSON.parse((await world.call("list_channels", { server: S.server.id })).text);
    expect(listed).toEqual([
      { id: S.general, name: "general", kind: "text", group: "Text Channels" },
      { id: S.releases, name: "releases", kind: "announcement", group: "Text Channels" },
      { id: S.ideas, name: "ideas", kind: "forum" },
    ]);
    world.discord.forbidNext();
    const refused = await world.call("send_message", { channel: S.general, content: "Hello" });
    expect(refused.refused).toBe("refused");
    expect(refused.text).toBe(
      "Discord refused it (403, 50013: Missing Permissions). This needs the bot's View Channels and Send Messages permissions there; someone who manages the server can give them to the bot's role or in the channel's settings.",
    );
  });

  // Formal verification, bounded check: every action that posts words sends Discord
  // `allowed_mentions` that ping only the members it names (the plan: "Posts ping
  // nobody unless named; @everyone, @here, roles never ping").
  it("pings only the members a post names, never @everyone, @here or a role", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const posted = JSON.parse(
      (await world.call("send_message", { channel: S.general, content: "Seed post" })).text,
    ).sent.id as string;
    const words = `@everyone @here <@&${S.botRole}> <@${S.teammate.id}> the build is out`;
    const posts: [string, Record<string, unknown>, string[]][] = [
      ["send_message", { channel: S.general, content: words }, []],
      [
        "send_message",
        { channel: GENERAL_LINK, content: words, ping: [S.owner.id, S.owner.id] },
        [S.owner.id],
      ],
      ["send_message", { channel: S.general, content: words, reply_to: posted }, []],
      ["send_message", { direct: true, content: words, ping: [S.owner.id] }, [S.owner.id]],
      [
        "start_thread",
        { channel: S.general, name: "Rollout", content: words, ping: [S.teammate.id] },
        [S.teammate.id],
      ],
      ["start_thread", { channel: S.ideas, name: "Dark theme", content: words }, []],
      [
        "edit_message",
        { channel: S.general, message: posted, content: words, ping: [S.teammate.id] },
        [S.teammate.id],
      ],
    ];
    for (const [action, input, pinged] of posts) {
      const before = world.reached();
      const answer = await world.call(action, input);
      expect(answer.refused, answer.text).toBeUndefined();
      const bodies = world.discord.requests
        .slice(before)
        .filter((each) => each.method !== "GET" && each.path !== "users/@me/channels")
        .map((each) => each.body as Record<string, unknown>);
      const mentions = bodies.map(
        (body) =>
          (body.allowed_mentions ??
            (body.message as Record<string, unknown> | undefined)?.allowed_mentions) as unknown,
      );
      const withWords = bodies.filter(
        (body) =>
          typeof body.content === "string" ||
          typeof (body.message as Record<string, unknown> | undefined)?.content === "string",
      );
      expect(withWords.length, action).toBeGreaterThan(0);
      for (const [index, body] of bodies.entries())
        if (withWords.includes(body))
          expect(mentions[index], action).toEqual({
            parse: [],
            users: pinged,
            replied_user: false,
          });
    }
  });

  it("holds a route Discord limits, and the whole row on its global limit, without reaching Discord", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    world.discord.limitNext(2.5);
    const limited = await world.call("read_messages", { channel: S.general });
    expect(limited.refused).toBe("refused");
    expect(limited.text).toContain("GET channels/");
    let before = world.reached();
    expect((await world.call("read_messages", { channel: S.general })).refused).toBe("refused");
    expect(world.reached()).toBe(before);
    // Another route still goes.
    expect((await world.call("list_servers", {})).refused).toBeUndefined();
    expect(world.reached()).toBe(before + 1);
    world.later(2_500);
    expect((await world.call("read_messages", { channel: S.general })).refused).toBeUndefined();

    world.discord.limitNext(undefined, true);
    expect((await world.call("list_servers", {})).refused).toBe("refused");
    before = world.reached();
    expect((await world.call("read_messages", { channel: S.releases })).refused).toBe("refused");
    expect(world.reached()).toBe(before);
    // Discord said no wait: a minute.
    world.later(59_000);
    expect((await world.call("list_servers", {})).refused).toBe("refused");
    world.later(1_000);
    expect((await world.call("list_servers", {})).refused).toBeUndefined();
  });

  it("signs the row out on a 401 and sends nothing until a new token for the same bot", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const first = world.discord.token;
    world.discord.resetToken("MTMxMjE1NDQ4NzM2NTUzNzgxMg.Hn4kQa.the-reset-token-for-tests");
    const refused = await world.call("send_message", { channel: S.general, content: "Hello" });
    expect(refused.refused).toBe("refused");
    expect(world.binding.connections()[0]?.health).toBe("needs_reauth");
    const before = world.reached();
    expect((await world.call("list_servers", {})).text).toContain("Reset Token");
    await world.binding.check("discord");
    expect(world.reached()).toBe(before);

    await expect(world.binding.replaceToken("discord", first)).rejects.toThrow(
      /refused that token/,
    );
    await world.binding.replaceToken("discord", world.discord.token);
    expect(world.binding.connections()[0]?.health).toBe("ok");
    expect((await world.call("list_servers", {})).refused).toBeUndefined();
    const labels = (await world.secrets.entries()).map((entry) => entry.label);
    expect(labels.filter((label) => label === `${S.bot.username} bot token`)).toHaveLength(1);
  });

  it("asks which team member is the person before a direct message, and sends it to them", async () => {
    const world = await discordWorld();
    world.discord.teamOwned(true);
    await world.binding.add({ token: world.discord.token });
    expect(
      world.binding.connections()[0]?.discord?.team?.members.map((member) => member.id),
    ).toEqual([S.owner.id, S.teammate.id]);
    const waiting = await world.call("send_message", { direct: true, content: "Done." });
    expect(waiting.refused).toBe("invalid");
    await expect(world.binding.chooseYou("discord", "1300000000000000001")).rejects.toThrow();
    await world.binding.chooseYou("discord", S.teammate.id);
    const before = world.reached();
    expect(
      (await world.call("send_message", { direct: true, content: "Done." })).refused,
    ).toBeUndefined();
    expect(world.discord.requests[before]?.body).toEqual({ recipient_id: S.teammate.id });
  });

  it("saves an attachment from Discord's attachment address without the token", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const note = world.discord.messages.find((each) => each.attachments.length > 0);
    const answer = await world.call("save_attachment", {
      link: `https://discord.com/channels/${S.server.id}/${note?.channel_id}/${note?.id}`,
    });
    expect(answer.file?.name).toBe("release-notes-1.4.md");
    expect(answer.file?.bytes.toString("utf8")).toBe(
      "# 1.4\n\n- Faster sync\n- Fixed the export menu\n",
    );
  });

  it("edits and deletes only the bot's own messages", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const theirs = world.discord.messages[0];
    const before = world.reached();
    const refused = await world.call("delete_message", { channel: S.general, message: theirs?.id });
    expect(refused.refused).toBe("refused");
    expect(world.discord.requests.slice(before).map((each) => each.method)).toEqual(["GET"]);
    expect(world.discord.messages).toContain(theirs);
  });

  it("refuses an attachment Discord says is over 50 MB without fetching it", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const note = world.discord.messages.find((each) => each.attachments.length > 0);
    const file = note?.attachments[0];
    if (!note || !file) throw new Error("the stand-in has no attachment");
    file.size = 60 * 1024 * 1024;
    const answer = await world.call("save_attachment", {
      link: `https://discord.com/channels/${S.server.id}/${note.channel_id}/${note.id}`,
    });
    expect(answer.file).toBeUndefined();
    expect(answer.text).toBe(
      "release-notes-1.4.md is 60 MB, past the 50 MB save_attachment saves, so nothing was saved. Ask the captain to download it from Discord.",
    );
    expect(world.discord.attachmentsServed).toBe(0);
  });

  it("refuses an attachment address outside Discord's attachment host", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const note = world.discord.messages.find((each) => each.attachments.length > 0);
    const file = note?.attachments[0];
    if (!note || !file) throw new Error("the stand-in has no attachment");
    file.url = "https://files.example.com/release-notes-1.4.md";
    await expect(
      world.call("save_attachment", {
        link: `https://discord.com/channels/${S.server.id}/${note.channel_id}/${note.id}`,
      }),
    ).rejects.toThrow(`Infinitary saves attachments only from ${world.discord.url}/attachments/.`);
    expect(world.discord.attachmentsServed).toBe(0);
  });

  it("says what a message link looks like when it is given something else", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const before = world.reached();
    const answer = await world.call("read_message", {
      link: `https://discord.com/channels/${S.server.id}`,
    });
    expect(answer.refused).toBe("invalid");
    expect(answer.text).toContain("https://discord.com/channels/<server>/<channel>/<message>");
    expect(world.reached()).toBe(before);
  });

  // docs/saved-data-compatibility.md, "Discord bots": a bot's row is kept in its file across restarts.
  it("shows a saved bot's row again when the app starts on its file", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    let told: () => void = () => {};
    const read = new Promise<void>((done) => {
      told = done;
    });
    const again = discordIntegration({
      root: world.root,
      keys: integrationKeys().keys,
      now: () => Date.parse("2026-12-23T18:00:00Z"),
      changed: () => told(),
      version: "0.8.21-test",
      reach: world.discord.url,
    });
    await read;
    expect(again.connections().map((row) => [row.id, row.account])).toEqual([
      ["discord", S.bot.username],
    ]);
    expect(again.saved?.()).toBe(true);
  });

  // The review of the bots file kept in memory: a failed write changes neither the rows nor Secrets.
  it("shows no row and keeps no token when Connect cannot write the bots file", async () => {
    const world = await discordWorld();
    const blocked = join(world.root, `discord.json.${process.pid}.tmp`);
    mkdirSync(blocked, { recursive: true });
    await expect(world.binding.add({ token: world.discord.token })).rejects.toThrow();
    expect(world.binding.connections()).toEqual([]);
    expect(world.binding.saved?.()).toBe(false);
    expect(await world.secrets.entries()).toEqual([]);
    rmSync(blocked, { recursive: true });
    expect(await world.binding.add({ token: world.discord.token })).toBe("discord");
  });

  it("keeps the row and its token when Remove cannot write the bots file", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    await world.binding.add({ token: world.discord.otherToken });
    const entries = (await world.secrets.entries()).length;
    const blocked = join(world.root, `discord.json.${process.pid}.tmp`);
    mkdirSync(blocked, { recursive: true });
    await expect(world.binding.remove?.("discord")).rejects.toThrow();
    expect(world.binding.connections().map((row) => row.id)).toEqual(["discord", "discord-2"]);
    expect((await world.secrets.entries()).length).toBe(entries);
    expect(readFileSync(join(world.root, "discord.json"), "utf8")).toContain('"id":"discord"');
  });

  it("never writes over a bots file it cannot read, and keeps no token for a refused Connect", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const file = join(world.root, "discord.json");
    // As a later build might save it: a field this build does not know.
    const later = readFileSync(file, "utf8").replace('"bots":[{', '"bots":[{"voice":true,');
    writeFileSync(file, later);
    // This build starts again on the data the later build left.
    const secrets = integrationKeys();
    const again = discordIntegration({
      root: world.root,
      keys: secrets.keys,
      now: () => Date.parse("2026-12-23T18:00:00Z"),
      changed: () => {},
      version: "0.8.21-test",
      reach: world.discord.url,
    });
    const before = (await secrets.entries()).length;
    await expect(again.add({ token: world.discord.otherToken })).rejects.toThrow(
      "Infinitary could not read its saved Discord bots, so it changed nothing. A newer version of Infinitary may have saved them.",
    );
    expect(again.connections()).toEqual([]);
    expect(again.saved?.()).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(later);
    expect((await secrets.entries()).length).toBe(before);
  });

  it("forgets only the removed bot's token, and keeps a second bot's row and token", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const second = await world.binding.add({ token: world.discord.otherToken });
    expect(world.binding.connections().map((row) => row.account)).toEqual([
      S.bot.username,
      S.otherBot.username,
    ]);
    const kept = async () => (await world.secrets.entries()).map((entry) => entry.label).sort();
    expect(await kept()).toEqual(["Harbor Helper bot token", "Harbor Notes bot token"]);
    await world.binding.remove("discord");
    expect(world.binding.connections().map((row) => [row.id, row.account])).toEqual([
      [second, S.otherBot.username],
    ]);
    expect(await kept()).toEqual(["Harbor Notes bot token"]);
  });

  // A real bot named "Infinitary test bot" was kept as "Infinitary test bot bot token".
  it("names a bot's token once in Secrets when the bot's name already ends in bot", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.otherToken });
    expect((await world.secrets.entries()).map((entry) => entry.label)).toEqual([
      "Harbor Notes bot token",
    ]);
  });

  // Real Discord's messages do not name their server, so a message sent or read by its
  // channel's id was linked under @me, a direct message's address, and opened nothing.
  it("links a message to its channel's server when the call named the channel by its id", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    const sent = JSON.parse(
      (await world.call("send_message", { channel: S.general, content: "Build 1.4 is out." })).text,
    ).sent as { id: string; link: string };
    expect(sent.link).toBe(`https://discord.com/channels/${S.server.id}/${S.general}/${sent.id}`);
    const read = JSON.parse(
      (await world.call("read_messages", { channel: S.general, limit: 1 })).text,
    ) as { link: string }[];
    expect(read.map((each) => each.link)).toEqual([
      `https://discord.com/channels/${S.server.id}/${S.general}/${sent.id}`,
    ]);
    const direct = JSON.parse(
      (await world.call("send_message", { direct: true, content: "Done." })).text,
    ).sent as { id: string; link: string };
    expect(direct.link).toBe(`https://discord.com/channels/@me/${S.direct}/${direct.id}`);
  });

  // The channel's server is read after the send already went, so a failed read must not
  // report a posted message as not sent (INF-17107's review of the link repair).
  it("answers a sent message without its link when Discord fails the channel's read", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    world.discord.failChannelReads();
    const answer = await world.call("send_message", {
      channel: S.general,
      content: "Build 1.4 is out.",
    });
    expect(answer.refused, answer.text).toBeUndefined();
    const sent = JSON.parse(answer.text).sent as { id: string; link?: string; content: string };
    expect(sent.content).toBe("Build 1.4 is out.");
    expect(sent.link).toBeUndefined();
    expect(
      world.discord.messages.filter((each) => each.content === "Build 1.4 is out."),
    ).toHaveLength(1);
  });

  // Real Discord refused the bot's direct message to its owner (403, 50278) while the
  // owner had direct messages from the shared server's members turned off.
  it("says why Discord refuses a direct message, without naming channel permissions", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    world.discord.closeDirect();
    const refused = await world.call("send_message", { direct: true, content: "Done." });
    expect(refused.refused).toBe("refused");
    expect(refused.text).toBe(
      "Discord refused it (403, 50278: Cannot send messages to this user due to having no mutual guilds). Discord would not let the bot message the person directly: they share no server with the bot, or turned off Allow DMs from other members in this server in that server's Privacy Settings in Discord.",
    );
  });

  it("forgets the token in Secrets when the row is removed", async () => {
    const world = await discordWorld();
    await world.binding.add({ token: world.discord.token });
    expect((await world.secrets.entries()).length).toBe(1);
    await world.binding.remove("discord");
    expect(world.binding.connections()).toEqual([]);
    expect((await world.secrets.entries()).length).toBe(0);
  });
});
