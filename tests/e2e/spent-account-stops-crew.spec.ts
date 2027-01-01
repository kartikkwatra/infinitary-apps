import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import { creditsOfferCardId } from "../../src/core/orchestrator/hostCards";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  beginAnthropicStream,
  finishAnthropicStream,
  writeAnthropicText,
  writeAnthropicToolUse,
} from "../helpers/anthropicDialect";
import { CLAUDE_CREW_ACCOUNT, launchClaudeCrew } from "./claudeCrew";
import { say } from "./claudeSeat";
import type { LaunchedApp } from "./launch";
import {
  CLAUDE_CREWMATE_MARKER,
  type MockProviderServer,
  SPAWN_PROMPT_MARKER,
  STEER_PROMPT_MARKER,
  startMockProvider,
} from "./mockProvider";
import { readSavedData } from "./savedData";

/**
 * An account that takes no turn (outside issues #2612 and #2372; docs/quota.md,
 * "An account that takes no turn"): a crewmate's Claude account crosses its
 * session allowance, or is paused, in the middle of a long turn. The turn
 * stops at its next safe point, later messages wait, and they go out once the
 * person turns Keep going on credits on, or ends the pause.
 *
 * Claude's service stands behind a proxy that answers as an account with extra
 * usage on does: past the allowance every request still succeeds and is paid,
 * so only the app can stop the spending.
 */

const TITLE = `rivet audit ${CLAUDE_CREWMATE_MARKER}`;
/** Commands in the long turn; its last words come after them. */
const LONG_TURN = 10;
/** Long enough that the app hears of a crossing or a pause while the command runs. */
const COMMAND_SECONDS = 3;

type CrewRequest = { paid: boolean; body: string };

type ExtraUsage = {
  provider: MockProviderServer;
  usageUrl: string;
  /** The crewmate's requests, in the order they came. */
  requests: CrewRequest[];
  /** Crosses the allowance on the crewmate's request of this number; none until set. */
  crossAt: number;
  /** Commands a turn runs before its last words. */
  commands: number;
  close(): Promise<void>;
};

/** How many commands the turn has run: the tool results since its own message. */
function commandsRun(messages: { role: string; content: unknown }[]): number {
  let run = 0;
  for (const message of [...messages].reverse()) {
    if (message.role !== "user") continue;
    const parts = Array.isArray(message.content) ? (message.content as { type?: string }[]) : [];
    if (!parts.some((part) => part.type === "tool_result")) break;
    run += 1;
  }
  return run;
}

async function startExtraUsage(mock: MockProviderServer): Promise<ExtraUsage> {
  const resetsAt = Math.floor(Date.now() / 1000) + 2 * 3600;
  let crossed = false;
  const headers = (): Record<string, string> => ({
    "anthropic-ratelimit-unified-status": crossed ? "rejected" : "allowed",
    "anthropic-ratelimit-unified-reset": String(resetsAt),
    "anthropic-ratelimit-unified-representative-claim": "five_hour",
    "anthropic-ratelimit-unified-5h-status": crossed ? "rejected" : "allowed",
    "anthropic-ratelimit-unified-5h-reset": String(resetsAt),
    "anthropic-ratelimit-unified-5h-utilization": crossed ? "1.0" : "0.6",
    "anthropic-ratelimit-unified-overage-status": "allowed",
    "anthropic-ratelimit-unified-overage-reset": String(resetsAt + 20 * 86_400),
    ...(crossed ? { "anthropic-ratelimit-unified-overage-in-use": "true" } : {}),
  });
  const forward = (req: IncomingMessage, raw: Buffer, res: ServerResponse): void => {
    const out = httpRequest(
      {
        host: "127.0.0.1",
        port: mock.port,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: `127.0.0.1:${mock.port}` },
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    out.on("error", () => res.destroy());
    res.on("close", () => out.destroy());
    out.end(raw);
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url?.startsWith("/api/oauth/usage")) {
        const at = new Date(resetsAt * 1000).toISOString();
        const percent = crossed ? 100 : 60;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            five_hour: { utilization: percent, resets_at: at },
            extra_usage: { is_enabled: true, utilization: 12 },
            limits: [{ kind: "session", group: "session", percent, resets_at: at }],
          }),
        );
        return;
      }
      const raw = Buffer.concat(chunks);
      const body = raw.toString("utf8");
      const crewTurn =
        req.headers["user-agent"]?.startsWith("claude-cli/") === true &&
        req.url?.includes("/messages") === true &&
        !req.url.includes("count_tokens") &&
        body.includes(CLAUDE_CREWMATE_MARKER);
      const sent = crewTurn
        ? (JSON.parse(body) as {
            tools?: unknown[];
            messages?: { role: string; content: unknown }[];
          })
        : undefined;
      // The client's own side questions carry no tools and are no part of the turn.
      if (!sent?.tools?.length) return forward(req, raw, res);
      if (stand.requests.length + 1 >= stand.crossAt) crossed = true;
      stand.requests.push({ paid: crossed, body });
      const n = stand.requests.length;
      const run = commandsRun(sent.messages ?? []);
      beginAnthropicStream(res, 42, 9000 + n, headers());
      if (run < stand.commands) {
        writeAnthropicToolUse(res, 0, {
          id: `toolu_rivet_${n}`,
          name: "Bash",
          args: {
            command: `sleep ${COMMAND_SECONDS}; echo rivet ${n} counted`,
            description: "Count rivets",
          },
        });
        finishAnthropicStream(res, "tool_use", 17);
        return;
      }
      writeAnthropicText(res, 0, "Counted this part.");
      finishAnthropicStream(res, "end_turn", 7);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const stand: ExtraUsage = {
    provider: { ...mock, port },
    usageUrl: `http://127.0.0.1:${port}/api/oauth/usage`,
    requests: [],
    crossAt: Number.POSITIVE_INFINITY,
    commands: LONG_TURN,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return stand;
}

async function crewOnExtraUsage(
  journey: (launched: LaunchedApp, stand: ExtraUsage) => Promise<void>,
): Promise<void> {
  const mock = await startMockProvider();
  const stand = await startExtraUsage(mock);
  let launched: LaunchedApp | undefined;
  try {
    launched = await launchClaudeCrew({
      reuseMockProvider: stand.provider,
      claudeTurns: { credential: "subscription", maxRetries: 0 },
      // No fixture: the allowance is the one the stand-in's own answers carry.
      env: { INFINITARY_CLAUDE_USAGE_URL: stand.usageUrl, INFINITARY_QUOTA_FIXTURE_DIR: "" },
    });
    await journey(launched, stand);
  } finally {
    await launched?.close();
    await stand.close();
    await mock.close();
  }
}

async function taskOf(page: Page) {
  const board = await page.evaluate(() => window.infinitary.tasks.board());
  return board.tasks.find((task) => task.title === TITLE);
}

/** The dot of a Claude crewmate at rest reads `unknown` until its client has named its background work. */
async function turnEnds(page: Page): Promise<void> {
  await expect
    .poll(async () => (await taskOf(page))?.workPosture?.state, { timeout: 90_000 })
    .toMatch(/idle|paused|unknown/);
}

/** Asks the first mate to pass `words` to the crewmate, and waits until they are on its lane. */
async function steer({ page, userDataDir }: LaunchedApp, words: string): Promise<void> {
  await say(page, `${STEER_PROMPT_MARKER}${TITLE}: ${words}`);
  const taskId = (await taskOf(page))?.id;
  await expect
    .poll(
      () =>
        readSavedData(userDataDir, (db) =>
          db
            .prepare("SELECT COUNT(*) FROM inbox WHERE recipient = ? AND payload LIKE ?")
            .pluck()
            .get(taskId, `%${words}%`),
        ),
      { timeout: 30_000 },
    )
    .toBe(1);
}

const told = (stand: ExtraUsage, words: string) =>
  stand.requests.some((request) => request.body.includes(words));

test("a spent allowance stops a crewmate's turn and keeps its messages until credits are allowed", async () => {
  test.setTimeout(5 * 60_000);
  await crewOnExtraUsage(async (launched, stand) => {
    const { page } = launched;
    const paid = () => stand.requests.filter((request) => request.paid).length;
    stand.crossAt = 5;
    await say(page, `${SPAWN_PROMPT_MARKER} ${TITLE}`);
    await expect.poll(paid, { timeout: 90_000 }).toBeGreaterThan(0);
    await turnEnds(page);
    // The request that crossed the allowance was already sent; nothing follows it.
    expect(paid()).toBe(1);

    const offer = creditsOfferCardId(CLAUDE_CREW_ACCOUNT);
    const offerShown = () =>
      page.evaluate(
        async (id) => (await window.infinitary.cards.list()).some((card) => card.id === id),
        offer,
      );
    await expect.poll(offerShown, { timeout: 30_000 }).toBe(true);

    stand.commands = 1;
    await steer(launched, "check the port hatch");
    await page.getByRole("button", { name: m.cardCreditsKeepWaiting() }).click();
    await expect.poll(offerShown).toBe(false);
    await steer(launched, "check the stern hatch");
    expect(paid()).toBe(1);

    await page.evaluate(
      (id) => window.infinitary.accounts.keepGoing(id, true),
      CLAUDE_CREW_ACCOUNT,
    );
    await expect
      .poll(() => told(stand, "check the port hatch") && told(stand, "check the stern hatch"), {
        timeout: 60_000,
      })
      .toBe(true);
    // With the switch on the account is still spent, and a whole turn runs to its last words.
    const resumed = paid();
    await expect.poll(paid, { timeout: 60_000 }).toBeGreaterThan(resumed);
    await turnEnds(page);
  });
});

test("a paused account stops a crewmate's turn and keeps its messages until the pause ends", async () => {
  test.setTimeout(5 * 60_000);
  await crewOnExtraUsage(async (launched, stand) => {
    const { page } = launched;
    const setEnabled = (enabled: boolean) =>
      page.evaluate(([id, on]) => window.infinitary.accounts.setEnabled(id, on), [
        CLAUDE_CREW_ACCOUNT,
        enabled,
      ] as const);
    await say(page, `${SPAWN_PROMPT_MARKER} ${TITLE}`);
    await expect.poll(() => stand.requests.length, { timeout: 90_000 }).toBeGreaterThanOrEqual(3);
    await setEnabled(false);
    const sent = stand.requests.length;
    await turnEnds(page);
    expect(stand.requests.length).toBe(sent);

    stand.commands = 1;
    await steer(launched, "check the port hatch");
    await steer(launched, "check the stern hatch");
    expect(stand.requests.length).toBe(sent);

    await setEnabled(true);
    await expect
      .poll(() => told(stand, "check the port hatch") && told(stand, "check the stern hatch"), {
        timeout: 60_000,
      })
      .toBe(true);
    await turnEnds(page);
  });
});
