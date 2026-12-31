import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { Card } from "@shared/cards";
import { SECRETS_WORDS } from "@shared/secrets";
import { afterEach, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { INPUT } from "../../../tests/helpers/settingsHome";
import { cleanUp } from "../helper/cleanUp";
import { startConversations } from "../helper/conversations";
import { PlacedTasks } from "../helper/placedTasks";
import { SecretUsesThere } from "../helper/secretUses";
import type { SessionHostOptions } from "../helper/sessionHostOptions";
import { TaskService } from "../tasks/taskService";
import type { EndedUseReceipt } from "./requests";
import { homeSecretRunsDir, workSecretRunsDir } from "./runFolder";
import type { SecretsSettings } from "./settings";
import { startSecrets } from "./wiring";

// Intent: outside issue #2307. A script that saves beside itself during a
// Secrets run saves into the run's private folder, so nothing of it stays
// once the run ended. A Mac's data folder is under "Application Support",
// and such a script reached a second folder beside it instead. The scripts,
// their runs and the Secrets owner are real; custody, the confirmation and
// the platform's name are stand-ins, and HOME is a scratch folder.
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  hostPlatform: () => "darwin",
}));
afterEach(() => {
  vi.unstubAllEnvs();
  // The Claude SDK sets it for the whole worker as the conversations load.
  delete process.env.NoDefaultCurrentDirectoryInExePath;
});

/** Takes its own folder from its file address, as many Node scripts do. */
const BY_ADDRESS = `import { mkdirSync, writeFileSync } from "node:fs";
const out = new URL("./out", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
writeFileSync(out + "/result.txt", "done");
`;
/** Leaves its folder unquoted, so a space splits it. */
const UNQUOTED = `out=$(dirname "$0")/out
mkdir -p $out
echo done > $out/result.txt
`;

/** A Mac account's home folder with this app's data folder in its Library, and a project. */
function mac() {
  const home = realpathSync(scratchDir("secret-run-folder-"));
  vi.stubEnv("HOME", home);
  expect(homedir()).toBe(home);
  const userData = join(home, "Library", "Application Support", "infinitary");
  const cwd = join(home, "project");
  mkdirSync(userData, { recursive: true });
  mkdirSync(cwd);
  writeFileSync(join(cwd, "save.mjs"), BY_ADDRESS);
  writeFileSync(join(cwd, "save.sh"), UNQUOTED);
  /** Every file under the home folder but the app's own data. */
  const files = () =>
    readdirSync(home, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => relative(home, join(entry.parentPath, entry.name)))
      .filter((path) => !path.startsWith(relative(home, userData)))
      .sort();
  return { home, userData, cwd, files };
}

const RUNS = [
  { id: "by-address", argv: [process.execPath, "save.mjs"] },
  { id: "unquoted", argv: ["/bin/sh", "save.sh"] },
];

/** The home's Secrets as the app wires them, with its waiting cards and ended uses. */
function secretsOf(userData: string) {
  const cards: Pick<Card, "actions">[] = [];
  const ended: EndedUseReceipt[] = [];
  let decide: ((offer: string) => Promise<void>) | undefined;
  const { secrets } = startSecrets({
    host: {
      custody: disposableCustody(),
      authentication: { available: async () => true, confirm: async () => true },
    },
    userData,
    worktreesDir: join(userData, "worktrees"),
    beforeUse: async () => {},
    supervisor: {
      cards: {
        get: () => undefined,
        values: () => [].values(),
        hostCards: { raiseHostCard: (card) => void cards.push(card), withdrawHostCard: () => {} },
      },
      steer: {
        secretsUseStarted: () => {},
        secretsUseEnded: (_task, receipt) => void ended.push(receipt),
        secretsAnswered: () => {},
      },
      hostOps: {
        setSecretsDecision: (decision) => {
          decide = decision;
        },
      },
    },
    tasks: new TaskService({
      db: freshDatabase(),
      repos: { get: () => undefined },
      strict: true,
    }),
    emit: () => {},
  });
  const once = async () => {
    const effect = cards
      .at(-1)
      ?.actions.find((action) => action.label === SECRETS_WORDS.once)?.effect;
    if (effect?.kind !== "host" || !effect.arg) throw new Error("No Only this time on the card.");
    await decide?.(effect.arg);
  };
  return { secrets, ended, once };
}

type Command = Pick<ReturnType<SecretsSettings["commandFor"]>, "inject">;

/** Runs both scripts through a Secrets command, each allowed once, and answers how they ended. */
async function runBoth(command: Command, cwd: string, home: ReturnType<typeof secretsOf>) {
  for (const { id, argv } of RUNS) {
    const before = home.ended.length;
    const asked = await command.inject({
      id,
      argv,
      cwd,
      reason: "Save a result",
      env: { KEY: INPUT.ref },
    });
    expect(asked.state).toBe("waiting");
    await home.once();
    await vi.waitFor(() => expect(home.ended).toHaveLength(before + 1), { timeout: 20_000 });
  }
  return home.ended.map(({ state, exitCode, filesRemoved }) => ({ state, exitCode, filesRemoved }));
}
const SAVED_AND_REMOVED = { state: "completed", exitCode: 0, filesRemoved: 1 };

function leave(folder: string): string {
  const left = join(folder, "earlier-run", "inputs", "1", "save.mjs");
  mkdirSync(dirname(left), { recursive: true });
  writeFileSync(left, BY_ADDRESS);
  return left;
}

describe.skipIf(process.platform === "win32")("a Secrets run's folder", () => {
  it("a script's files beside it go with its run on a Mac", { timeout: 60_000 }, async () => {
    const at = mac();
    const before = at.files();
    const home = secretsOf(at.userData);
    await home.secrets.put(INPUT);
    expect(await runBoth(home.secrets.commandFor({ task: "save" }), at.cwd, home)).toEqual([
      SAVED_AND_REMOVED,
      SAVED_AND_REMOVED,
    ]);
    expect(at.files()).toEqual(before);
  });

  it("a waiting run's folder is closed to other accounts", { timeout: 60_000 }, async () => {
    const at = mac();
    const home = secretsOf(at.userData);
    await home.secrets.put(INPUT);
    const asked = await home.secrets.commandFor({ task: "save" }).inject({
      ...RUNS[1],
      reason: "Save a result",
      cwd: at.cwd,
      env: { KEY: INPUT.ref },
    } as never);
    const runs = homeSecretRunsDir(at.userData);
    const copy = join(runs, asked.request, "inputs", "1", "save.sh");
    expect(readFileSync(copy, "utf8")).toBe(UNQUOTED);
    for (let folder = dirname(copy); folder !== join(at.home, "Library"); folder = dirname(folder))
      expect(statSync(folder).mode & 0o077).toBe(0);
  });

  it("a script's files beside it go with its run on a Mac that runs work, whose start removes only its own earlier runs", {
    timeout: 60_000,
  }, async () => {
    const at = mac();
    const dataDir = join(at.userData, "work");
    mkdirSync(dataDir);
    const mine = [leave(workSecretRunsDir(dataDir)), leave(join(dataDir, "secret-runs"))];
    const others = leave(workSecretRunsDir(`${at.userData}-dev/work`));
    const work = await startConversations({
      dataDir,
      tasks: new PlacedTasks(dataDir),
      ask: async () => null,
      belowUi: false,
      log: () => {},
    });
    const { options } = work.host as unknown as { options: SessionHostOptions };
    expect(mine.filter(existsSync)).toEqual([]);
    expect(existsSync(others)).toBe(true);

    const before = at.files();
    const home = secretsOf(at.userData);
    await home.secrets.put(INPUT);
    const context = { task: "save", computer: { id: "work-mac-1", label: "Build Mac" } };
    const there = new SecretUsesThere({
      runsDir: options.secretRunsDir ?? "",
      environment: () => ({ PATH: "/usr/bin:/bin" }),
      takesFilesRemoved: () => true,
      home: {
        list: async () => [],
        use: (input) => home.secrets.elsewhere(context, structuredClone(input)),
        take: (request) => home.secrets.take(context, request, `take-${request}`),
      },
    });
    expect(await runBoth(there, at.cwd, home)).toEqual([SAVED_AND_REMOVED, SAVED_AND_REMOVED]);
    await vi.waitFor(() => expect(at.files()).toEqual(before));
  });

  it("Secrets remove only this install's earlier runs as they open", async () => {
    const at = mac();
    const mine = [
      leave(homeSecretRunsDir(at.userData)),
      leave(join(at.userData, "secrets", "runs")),
    ];
    const others = leave(homeSecretRunsDir(`${at.userData}-dev`));
    // What a run left beside the data folder before may be wanted, so it stays.
    const stray = leave(join(at.home, "Library", "Application%20Support", "infinitary"));
    await secretsOf(at.userData).secrets.view();
    expect(mine.filter(existsSync)).toEqual([]);
    expect([others, stray].filter(existsSync)).toEqual([others, stray]);
  });

  it("a computer its home removed keeps no Secrets run", async () => {
    const at = mac();
    const dataDir = join(at.userData, "work");
    mkdirSync(dataDir);
    const left = leave(workSecretRunsDir(dataDir));
    await cleanUp({ dataDir, background: null });
    expect(existsSync(left)).toBe(false);
  });

  it("only a Mac's data folder with a space in its path sends its runs elsewhere", () => {
    const linux = { platform: "linux", home: "/home/ada" } as const;
    expect(homeSecretRunsDir("/home/ada/.config/infinitary", linux)).toBe(
      "/home/ada/.config/infinitary/secrets/runs",
    );
    expect(workSecretRunsDir("/home/ada/My Config/infinitary/work", linux)).toBe(
      "/home/ada/My Config/infinitary/work/secret-runs",
    );
    const mac = { platform: "darwin", home: "/Users/ada" } as const;
    expect(homeSecretRunsDir("/Users/ada/lab/infinitary", mac)).toBe(
      "/Users/ada/lab/infinitary/secrets/runs",
    );
  });
});
