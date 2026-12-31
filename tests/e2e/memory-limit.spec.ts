import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { joinHome } from "../../src/core/helper/join";
import { macMemory } from "../../src/core/silence/macMemory";
import { MEMORY_STOPS_FILE } from "../../src/core/silence/memoryStops";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import {
  seedAccountAuth,
  seedAccountRegistry,
  seedAccountStore,
  seedMockModelCatalog,
  seedWorkModelCatalog,
} from "./accountFixtures";
import { launchClaudeCrew } from "./claudeCrew";
import { endCommands, run, runEnv, waitForRunListener } from "./commandRun";
import { BUILDER } from "./deviceFixtures";
import { launchApp } from "./launch";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import {
  CLAUDE_CREWMATE_MARKER,
  type MockProviderServer,
  SPAWN_PROMPT_MARKER,
  startMockProvider,
} from "./mockProvider";
import { measured, PERF_TAG } from "./perf";
import { promptInput } from "./prompt";
import { activityFrame, expandDock } from "./rails";
import { endRunWork, user, work } from "./runWork";
import {
  MEMORY_COMMAND_MARKER,
  MEMORY_COMMAND_MIB,
  MEMORY_COMMAND_PLACE,
  memoryCommand,
} from "./scenarios/memoryCommand";
import { starterFor } from "./starters";
import { MAC_ONLY_TAG } from "./tags";

/**
 * The hard memory limit (docs/run.md): "immediately stop the process group
 * using the most memory if it is outside the line or far over its declared
 * size, then tell its crewmate. Do this from a process that still works when
 * the main server is stalled" (the captain, behind INF-24056's plan).
 * Fixture: the built app, its own guard and a crewmate's own shell command,
 * which holds 100 MiB; only the Mac's memory is a set reading
 * (`INFINITARY_MEMORY_READING`), so nothing here makes a Mac short of memory.
 * Signal: the command's process, the crewmate's next model request and
 * Activity.
 */

test.describe.configure({ mode: "default" });
test.skip(process.platform !== "darwin", "the limit works on a Mac only");

const MIB = 1024 ** 2;
/** What the server is stalled for, longer than a stop may take. */
const STALL_MS = 8_000;
const COMPUTER = "Studio Mac";
const STOPPED = "Infinitary stopped your command on";
/** The whole message, to the end of its text in the request. */
const TOLD = new RegExp(`${STOPPED}[^"]*`, "g");

const providers: MockProviderServer[] = [];
/** Ends each command the limit left running, as where the test failed. */
const leftovers: (() => void)[] = [];
test.afterEach(async () => {
  for (const end of leftovers.splice(0)) end();
  endCommands();
  await endRunWork();
  await Promise.all(providers.splice(0).map((provider) => provider.close()));
});

/** A stand-in provider whose crewmate runs the command, and the Mac's memory as the test sets it. */
async function fixture() {
  const dir = scratchDir("infinitary-memory-limit-");
  const pidFile = join(dir, "command.pid");
  const reading = join(dir, "reading.json");
  const set = (critical: boolean) =>
    // e2e-fixture: input -- the Mac's memory as a development run reads it; a sixteenth of it is 64 MiB.
    writeFileSync(reading, JSON.stringify({ critical, installedBytes: 1024 * MIB }));
  set(false);
  const provider = await startMockProvider({ scenarios: [memoryCommand(pidFile)] });
  providers.push(provider);
  const memory = macMemory();
  let command: { pid: number; birth: string } | undefined;
  const running = () => {
    const now = command && memory.program(command.pid);
    return !!now && !now.ended && now.birth === command?.birth;
  };
  return {
    provider,
    set,
    running,
    env: { INFINITARY_SILENCE_GUARD: "1", INFINITARY_MEMORY_READING: reading },
    /** The crewmate's command holds what it was asked to. */
    holds: async () => {
      await expect
        .poll(() => existsSync(pidFile) && Number(readFileSync(pidFile, "utf8")), {
          timeout: 90_000,
        })
        .toBeGreaterThan(1);
      const pid = Number(readFileSync(pidFile, "utf8"));
      await expect
        .poll(() => memory.programs()?.find((row) => row.pid === pid)?.bytes ?? 0, {
          timeout: 30_000,
        })
        .toBeGreaterThan(MEMORY_COMMAND_MIB * MIB);
      command = { pid, birth: memory.program(pid)?.birth ?? "" };
      leftovers.push(() => {
        if (running()) process.kill(pid, "SIGKILL");
      });
      return { ...command, bytes: memory.programs()?.find((row) => row.pid === pid)?.bytes ?? 0 };
    },
    program: memory.program,
    /** Every program above this one, nearest first. */
    above: (pid: number) => {
      const rows = new Map(memory.programs()?.map((row) => [row.pid, row]));
      const found = [];
      for (let at = rows.get(rows.get(pid)?.parent ?? 0); at; at = rows.get(at.parent))
        found.push(at);
      return found;
    },
    /** Makes the reading critical; how long the command went on, once it ended. */
    ends: async () => {
      const at = performance.now();
      set(true);
      await expect.poll(running, { timeout: 30_000, intervals: [50] }).toBe(false);
      const ms = Math.round(performance.now() - at);
      set(false);
      return ms;
    },
    /**
     * Each time the crewmate's newest request holds the message, whoever it is from there: Claude's
     * client gives one that comes in the middle of a turn as the system's.
     */
    told: () => {
      const crew = provider
        .requestBodies()
        .filter((body) => body.includes(STOPPED))
        .at(-1);
      return (crew ?? "").match(TOLD) ?? [];
    },
  };
}

const stoppedLines = async (page: Page) =>
  (await page.evaluate(() => window.infinitary.feed.recent()))
    .map((line) => line.text)
    .filter((text) => text.includes("almost out of memory"));

async function commission(page: Page, words = `${SPAWN_PROMPT_MARKER} ${MEMORY_COMMAND_MARKER}`) {
  const input = promptInput(page);
  await expect(input).toBeEnabled({ timeout: 60_000 });
  await input.fill(words);
  await input.press("Enter");
}

async function picture(page: Page, name: string) {
  await expandDock(page, "activity");
  await expect(activityFrame(page).locator("[data-feed-row]").last()).toBeVisible();
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

test("a window's own first mate is stalled: the crewmate's command is stopped meanwhile, and the crewmate hears it once", {
  tag: [PERF_TAG, MAC_ONLY_TAG],
}, async () => {
  test.setTimeout(240_000);
  const mac = await fixture();
  const userDataDir = scratchDir("infinitary-memory-limit-window-");
  const app = await launchApp({ userDataDir, reuseMockProvider: mac.provider, env: mac.env });
  try {
    await app.page.evaluate(() => window.infinitary.devices.setScheduler(null, true));
    await commission(app.page);
    await mac.holds();
    let answered = false;
    const stalled = app.app
      .evaluate((_electron, ms) => {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      }, STALL_MS)
      .then(() => {
        answered = true;
      });
    // The approved plan: the command is gone within 3 seconds, while the server is still blocked.
    measured("a shortage to the command's end", [await mac.ends()], 3_000);
    expect(answered).toBe(false);
    await stalled;

    await expect.poll(() => mac.told().length, { timeout: 60_000 }).toBe(1);
    expect(mac.told()[0]).toContain("most of it in one `perl");
    expect(mac.told()[0]).toContain("it was outside the heavy-run line");
    await expect.poll(() => stoppedLines(app.page), { timeout: 60_000 }).toHaveLength(1);
    // The guard of a window guards memory alone.
    const notes = readFileSync(join(userDataDir, "guard.log"), "utf8");
    expect(notes.match(/the memory limit stopped/g)).toHaveLength(1);
    expect(notes).not.toMatch(/is woken|is ended/);
    await picture(app.page, "stopped-in-activity");
  } finally {
    await app.close();
  }
});

/** "Never stop Infinitary itself or the claude sessions": the client here is the real one, before a stand-in model. */
test("a Claude crewmate's command is stopped, and its client, which holds more, goes on and hears it once", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.setTimeout(240_000);
  const mac = await fixture();
  const app = await launchClaudeCrew({
    userDataDir: scratchDir("infinitary-memory-limit-claude-"),
    reuseMockProvider: mac.provider,
    env: mac.env,
  });
  try {
    await commission(
      app.page,
      `${SPAWN_PROMPT_MARKER} ${MEMORY_COMMAND_MARKER} ${CLAUDE_CREWMATE_MARKER}`,
    );
    const command = await mac.holds();
    const client = mac.above(command.pid).find(({ name }) => name === "claude");
    if (!client) throw new Error("the command runs under no Claude client");
    expect(client.bytes).toBeGreaterThan(command.bytes);

    await mac.ends();
    await expect.poll(() => mac.told().length, { timeout: 60_000 }).toBe(1);
    expect(mac.told()[0]).toContain("most of it in one `perl");
    await expect.poll(() => stoppedLines(app.page), { timeout: 60_000 }).toHaveLength(1);
    expect(mac.program(client.pid)).toMatchObject({ birth: client.birth, ended: false });
  } finally {
    await app.close();
  }
});

test("a first mate that ends between the stop and its telling tells it once when it starts again", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.setTimeout(300_000);
  const mac = await fixture();
  const userDataDir = scratchDir("infinitary-memory-limit-run-");
  seedMockModelCatalog(userDataDir, mockModelsJson(mac.provider.port));
  const env = await runEnv(userDataDir, mac.env);
  const first = run(env);
  await first.started();
  await waitForRunListener(userDataDir);
  const app = await launchApp({ userDataDir });
  try {
    await commission(app.page);
    await mac.holds();
    // Stopped by a signal, the server does nothing at all, and its guard leaves it alone.
    first.child.kill("SIGSTOP");
    await mac.ends();
    await expect
      .poll(() => existsSync(join(userDataDir, MEMORY_STOPS_FILE)), { timeout: 10_000 })
      .toBe(true);
    first.child.kill("SIGKILL");
    await first.exited;
    expect(mac.told()).toEqual([]);

    for (const start of ["the next start", "the one after it"])
      await test.step(start, async () => {
        const next = run(env);
        await next.started();
        await waitForRunListener(userDataDir);
        await expect.poll(() => mac.told().length, { timeout: 90_000 }).toBe(1);
        // The System resource scheduler is off here, as on a fresh install, so there is no line to name.
        expect(mac.told()[0]).not.toContain("heavy-run line");
        await expect
          .poll(() => stoppedLines(app.page).catch(() => []), { timeout: 60_000 })
          .toHaveLength(1);
        await expect
          .poll(() => JSON.parse(readFileSync(join(userDataDir, MEMORY_STOPS_FILE), "utf8")))
          .toEqual({ version: 1, untold: [] });
        next.child.kill("SIGTERM");
        await next.exited;
      });
  } finally {
    await app.close();
  }
});

test("a computer that runs work stops the command while its home is out of reach, and the crewmate hears it once the home is back", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.setTimeout(300_000);
  const mac = await fixture();
  const userDataDir = scratchDir("infinitary-memory-limit-home-");
  // Each computer has a key of its own, which the stand-in model answers.
  const model = starterFor("xai", "medium");
  const catalog = JSON.parse(mockModelsJson(mac.provider.port));
  catalog.providers.xai = {
    ...catalog.providers[MOCK_PROVIDER_ID],
    models: [{ id: model, name: "Mock Grok", input: ["text", "image"] }],
  };
  const modelsJson = JSON.stringify(catalog);
  const me = user();
  for (const [dir, id] of [
    [userDataDir, "acct_home"],
    [me.dataDir, "acct_there"],
  ] as const) {
    seedAccountStore(dir, "xai", id);
    seedAccountAuth(dir, "xai", id, { xai: { type: "api_key", key: `disposable-${id}` } });
    seedAccountRegistry(dir, [
      { id, providerId: "xai", kind: "api_key", label: id, enabled: true, createdAt: 1 },
    ]);
  }
  seedWorkModelCatalog(me.dataDir, modelsJson);
  const env = { INFINITARY_CONNECTION_LOOPBACK_PORT: String(await claimedPort()) };
  const home = () =>
    launchApp({ userDataDir, reuseMockProvider: mac.provider, modelsJson: () => modelsJson, env });

  let app = await home();
  try {
    const { link } = await app.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "work" }),
    );
    const joined = await joinHome({
      text: link,
      dataDir: me.dataDir,
      io: { say: () => {}, ask: async () => "yes" },
      device: { name: COMPUTER, user: BUILDER },
      timeoutMs: 20_000,
    });
    if (!joined.ok) throw new Error(joined.reason);
    work(["run"], { ...me.env, ...mac.env });
    await expect
      .poll(
        async () =>
          (await app.page.evaluate(() => window.infinitary.devices.list())).find(
            (device) => device.name === COMPUTER,
          )?.inReach,
        { timeout: 60_000 },
      )
      .toBe(true);
    await commission(app.page, `${MEMORY_COMMAND_MARKER} ${MEMORY_COMMAND_PLACE}`);
    await mac.holds();

    await app.close();
    await mac.ends();
    const untold = () =>
      JSON.parse(readFileSync(join(me.dataDir, MEMORY_STOPS_FILE), "utf8")).untold.length;
    expect(untold()).toBe(1);
    expect(mac.told()).toEqual([]);

    app = await home();
    await expect.poll(() => mac.told().length, { timeout: 90_000 }).toBe(1);
    expect(mac.told()[0]).toContain(`${STOPPED} `);
    await expect.poll(untold, { timeout: 30_000 }).toBe(0);
    await expect.poll(() => stoppedLines(app.page), { timeout: 60_000 }).toHaveLength(1);
    await picture(app.page, "stopped-on-another-computer");
  } finally {
    await app.close();
  }
});
