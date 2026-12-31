import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { afterEach, expect, it } from "vitest";
import {
  type BindingMessagesServer,
  type BindingRequest,
  boundRefusal,
  startBindingMessages,
} from "../../../tests/helpers/bindingClaudeMessages";
import type { SessionEvent, SessionSpec } from "../session/session";
import { boundTool } from "../session/tools";
import { input, vault } from "./customApiAccountsFixture";
import { THINKING_REFUSED_ENTRY } from "./customCompactedThinking";
import { createPiSessionFactory } from "./session";

/**
 * Outside issue #3133: on a custom Anthropic Messages connection, a session
 * whose instructions, tools or staged skill folder changed since its earlier
 * turns was refused on every later request, since Claude binds each thinking
 * block to all of them. The conversation must go on.
 */

const servers: BindingMessagesServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const MODEL = "claude-opus-5-5";

const read = (description = "Read one part of a document", name = "session_read") =>
  boundTool({
    name,
    label: "Read",
    description,
    parameters: Type.Object({ part: Type.Number() }),
    run: ({ part }) => ({ text: `Part ${part}: the migration check passed.` }),
  });

async function connection(model = MODEL) {
  const lab = await startBindingMessages({ tool: "session_read", calls: 2 });
  servers.push(lab);
  const world = vault();
  const draft = world.vault.customPrepare({
    ...input(lab.baseUrl, "anthropic-messages"),
    models: [
      { id: model, context: 64_000, output: 16_000, reasoningProfile: `anthropic/${model}` },
    ],
  });
  await world.vault.customCheck(draft.draftId ?? "", model);
  const account = await world.vault.customSave(draft.draftId ?? "", false);
  const runtime = await world.vault.runtimeFor(account.id);
  const factory = createPiSessionFactory({ agentDir: join(world.paths.userData, "agent") });
  const events: SessionEvent[] = [];
  let resume: ReturnType<Awaited<ReturnType<typeof factory.open>>["resume"]>;
  /** One opening of the one conversation: a prompt, then closed as the app closes it. */
  const prompt = async (text: string, over: Partial<SessionSpec> = {}) => {
    const from = lab.requests.length;
    const session = await factory.open({
      machine: "local",
      owner: "changed-prefix",
      cwd: world.paths.userData,
      binding: { backend: "pi", accountId: account.id, runtime },
      model: { provider: account.providerId, id: model },
      thinking: { level: "medium" },
      instructions: { base: "Work on the document." },
      builtins: "none",
      tools: [read()],
      ...over,
      shape: {
        turns: "rolling",
        record: { dir: join(world.paths.userData, "sessions"), ...(resume ? { resume } : {}) },
      },
    });
    session.subscribe((event) => events.push(event));
    try {
      await session.prompt(text);
      resume = session.resume();
    } finally {
      session.dispose();
      await session.closed();
    }
    return lab.requests.slice(from);
  };
  const file = () => (resume?.backend === "pi" ? resume.sessionFile : "");
  return { lab, account, runtime, events, prompt, file };
}

const failed = (events: SessionEvent[]) => events.filter((event) => event.type === "turn_failed");
const statuses = (requests: BindingRequest[]) => requests.map((request) => request.status);

const changes: Record<string, Partial<SessionSpec>> = {
  "a line added to its instructions": {
    instructions: { base: "Work on the document. One line more." },
  },
  "a tool reworded": { tools: [read("Read one part of a long document")] },
  "a tool added": { tools: [read(), read("Count the parts", "session_count")] },
};
// The two are opened by different functions, and each has to resend.
const openers = { "a first mate": "none", "a crewmate": "coding" } as const;
const cases = Object.entries(openers).flatMap(([who, builtins]) =>
  Object.entries(changes).map(([change, changed]) => ({ who, builtins, change, changed })),
);
for (const { who, builtins, change, changed } of cases)
  it(`goes on for ${who} after ${change}, refused once and never again`, async () => {
    const { events, prompt } = await connection();
    const over = { ...changed, builtins };
    const before = await prompt("Read the parts.", { builtins });
    expect(statuses(before)).toEqual([200, 200, 200]);

    const after = await prompt("Read them again.", over);
    expect(statuses(after)).toEqual([400, 200, 200, 200]);
    expect(after[1]?.thinking).toEqual([]);
    // Thinking produced since goes back to Claude, so only the earlier turns lose theirs.
    expect(after.at(-1)?.thinking.map((block) => block.issuedBy)).toEqual([
      after[1]?.n,
      after[2]?.n,
    ]);

    // Reopened from its file with nothing more changed, it knows the point.
    const reopened = await prompt("And once more.", over);
    expect(statuses(reopened)).toEqual([200, 200, 200]);
    const old = new Set(before.map((request) => request.n));
    expect(reopened[0]?.thinking.length).toBe(3);
    expect(reopened[0]?.thinking.some((block) => old.has(block.issuedBy ?? 0))).toBe(false);
    expect(failed(events)).toEqual([]);
  }, 60_000);

it("frees a conversation an earlier version left refused", async () => {
  const { account, events, prompt, file } = await connection();
  await prompt("Read the parts.");
  const record = SessionManager.open(file());
  for (const k of [1, 2, 3]) {
    record.appendMessage({
      role: "user",
      content: `Read them again, ${k}.`,
      timestamp: Date.now(),
    });
    record.appendMessage({
      role: "assistant",
      api: "anthropic-messages",
      provider: account.providerId,
      model: MODEL,
      content: [],
      stopReason: "error",
      errorMessage: "The server refused the request (400).",
      diagnostics: [
        {
          type: "custom_api_refusal",
          timestamp: Date.now(),
          details: { reason: boundRefusal("messages.1.content.0") },
        },
      ],
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      timestamp: Date.now(),
    });
  }
  const freed = await prompt("Read them again, 4.", changes["a tool added"]);
  expect(statuses(freed)).toEqual([400, 200, 200, 200]);
  expect(failed(events)).toEqual([]);
}, 60_000);

it("asks a crewmate's reopened session with runbook skills nothing twice", async () => {
  const { events, prompt } = await connection();
  const over: Partial<SessionSpec> = {
    builtins: "coding",
    runbookSkills: [
      {
        name: "care",
        files: {
          "SKILL.md": Buffer.from(
            "---\nname: care\ndescription: What a careful change takes.\n---\n\nRead this first.\n",
          ).toString("base64"),
        },
      },
    ],
  };
  const before = await prompt("Read the parts.", over);
  expect(JSON.stringify(before[0]?.body.system)).toContain("<name>care</name>");
  const reopened = await prompt("Read them again.", over);
  expect(statuses(reopened)).toEqual([200, 200, 200]);
  expect(reopened[0]?.thinking.length).toBe(3);
  expect(failed(events)).toEqual([]);
}, 60_000);

it("sends budget thinking back even past a saved refusal, since its last tool turn must start with it", async () => {
  const { events, prompt, file } = await connection("claude-opus-4-5");
  await prompt("Read the parts.");
  // The mark an adaptive reasoning profile left before the line was changed to a budget one.
  SessionManager.open(file()).appendCustomEntry(THINKING_REFUSED_ENTRY);
  const after = await prompt("Read them again.", changes["a tool added"]);
  expect(after[0]?.body.thinking).toMatchObject({ type: "enabled" });
  expect(statuses(after)).toEqual([200, 200, 200]);
  expect(after[0]?.thinking.length).toBe(3);
  expect(failed(events)).toEqual([]);
}, 60_000);

it("marks a model that reasons during its check as reading pictures", async () => {
  const { lab, account, runtime } = await connection();
  const pictures = lab.requests.filter((request) =>
    JSON.stringify(request.body.messages).includes('"type":"image"'),
  );
  expect(statuses(pictures)).toEqual([400, 200]);
  expect(runtime.getModel(account.providerId, MODEL)?.input).toContain("image");
}, 60_000);
