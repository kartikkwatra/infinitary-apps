import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import {
  GEMINI,
  GEMMA,
  type GoogleChatServer,
  type GoogleReply,
  signedSteps,
  startGoogleChatServer,
} from "../../../tests/helpers/googleChatServer";
import type { ModelSession, SessionEvent, SessionResume } from "../session/session";
import { boundTool } from "../session/tools";
import { input, vault } from "./customApiAccountsFixture";
import { createPiSessionFactory } from "./session";

/**
 * Outside issue #2667: on a Chat connection to Google's own address a Gemini 3
 * or 4 model did not save, and a turn failed after its first tool, because the
 * thought signature on each tool call was not sent back. Every turn here runs
 * against a stand-in that refuses such a request, as Google does, and ends
 * with the tools' results accepted.
 */

const servers: GoogleChatServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

/** A connection saved through its account owner, its server, and one conversation on it. */
async function connection(reply: (request: { steps: number; model: string }) => GoogleReply) {
  const google = await startGoogleChatServer(reply);
  servers.push(google);
  const world = vault();
  const draft = world.vault.customPrepare({
    ...input(google.baseUrl),
    models: [GEMINI, GEMMA].map((id) => ({ id, context: 1_000_000, output: 64_000 })),
  });
  for (const id of [GEMINI, GEMMA]) await world.vault.customCheck(draft.draftId ?? "", id);
  const account = await world.vault.customSave(draft.draftId ?? "", false);
  const runtime = await world.vault.runtimeFor(account.id);
  const factory = createPiSessionFactory({ agentDir: join(world.paths.userData, "agent") });
  const checked = google.requests.length;
  const events: SessionEvent[] = [];
  const looked: string[] = [];
  let open: { session: ModelSession; model: string } | undefined;
  let resume: SessionResume | undefined;

  const close = async () => {
    resume = open?.session.resume();
    open?.session.dispose();
    await open?.session.closed();
    open = undefined;
  };
  return {
    google,
    events,
    looked,
    close,
    /** What each request of the conversation sent back, Save's check left out. */
    sent: () => google.requests.slice(checked).map(signedSteps),
    say: async (model: string, words: string) => {
      if (open && open.model !== model) await close();
      if (!open) {
        const session = await factory.open({
          machine: "local",
          owner: "synthetic-session",
          cwd: world.paths.userData,
          binding: { backend: "pi", accountId: account.id, runtime },
          model: { provider: account.providerId, id: model },
          thinking: { level: "off" },
          instructions: { base: "Synthetic session instruction" },
          builtins: "none",
          tools: [
            boundTool({
              name: "check_flight",
              label: "Synthetic flight",
              description: "Look up a synthetic flight in memory",
              parameters: Type.Object({ flight: Type.String() }),
              run: ({ flight }) => {
                looked.push(flight);
                return { text: "On time" };
              },
            }),
          ],
          shape: {
            turns: "rolling",
            record: {
              dir: join(world.paths.userData, "sessions"),
              ...(resume ? { resume } : {}),
            },
          },
        });
        session.subscribe((event) => events.push(event));
        open = { session, model };
      }
      await open.session.prompt(words);
    },
  };
}

const call = (flight: string) => ({ name: "check_flight", args: { flight } });

describe("a conversation with a Gemini model at Google's own address", () => {
  it.each([
    { calls: "one call", steps: [["AA100"]] },
    { calls: "two calls in one answer", steps: [["AA100", "AA200"]] },
    { calls: "two calls one after the other", steps: [["AA100"], ["AA200"]] },
  ])("sends each signature back on its call, reopened too: $calls", async ({ steps }) => {
    const chat = await connection(({ steps: done }) => steps[done]?.map(call) ?? "Both fly.");
    await chat.say(GEMINI, "Check my flights.");
    await chat.close();
    await chat.say(GEMINI, "Check them again.");
    await chat.close();

    expect(chat.google.refusals).toEqual([]);
    expect(chat.events.filter((event) => event.type === "turn_failed")).toEqual([]);
    expect(chat.looked).toEqual([...steps.flat(), ...steps.flat()]);
    // Each turn asks once per step and once more with the last results.
    expect(chat.sent()).toHaveLength(2 * (steps.length + 1));
    const last = chat.sent().at(-1) ?? [];
    expect(last.map((step) => step.length)).toEqual(
      [...steps, ...steps].map(({ length }) => length),
    );
    for (const step of last)
      for (const [index, [id, signature]] of step.entries()) {
        expect(signature).toBe(chat.google.issued.get(id));
        if (index === 0) expect(signature).toMatch(/^dGhvdWdodCBm/);
        else expect(signature).toBeUndefined();
      }
  });

  it("goes on after another model's turn stopped between a tool and its answer", async () => {
    const chat = await connection(({ steps, model }) => {
      if (steps === 0) return [call(model === GEMINI ? "AA200" : "AA100")];
      return model === GEMINI ? "Both fly." : { fails: 503 };
    });
    await chat.say(GEMMA, "Check my flights.");
    expect(chat.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
    await chat.say(GEMINI, "Go on.");
    await chat.close();

    expect(chat.google.refusals).toEqual([]);
    expect(chat.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
    expect(chat.looked).toEqual(["AA100", "AA200"]);
    const [unsigned, signed] = chat.sent().at(-1) ?? [];
    expect(unsigned?.map(([, signature]) => signature)).toEqual([undefined]);
    expect(signed).toHaveLength(1);
    const [id = "", signature] = signed?.[0] ?? [];
    expect(signature).toMatch(/^dGhvdWdodCBm/);
    expect(signature).toBe(chat.google.issued.get(id));
  });
});
