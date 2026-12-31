import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AT_FIRST_LAUNCH, fakeHost, serveConnection } from "../../tests/helpers/bootedCore";
import { type ConnectionClient, connectClient } from "../../tests/helpers/connectionClient";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { claimLink } from "./devices/dial";
import {
  loginAgentFile,
  type RunAgentContext,
  runAgentAtLogin,
  setRunAgentAtLogin,
} from "./helper/runAgent";
import { type Core, startCore } from "./index";
import { appPathsFor } from "./paths";
import { folderLinkType } from "./platform";
import { openDatabase } from "./storage/db";
import { SettingsStore } from "./storage/settingsStore";

// docs/view.md, Settings on a view: the command has no window, not even for recovery.
describe("a paired window controls the first mate's settings after a safe-mode boot", () => {
  let core: Core;
  let connection: Awaited<ReturnType<typeof serveConnection>>["connection"];
  let view: ConnectionClient;
  let entry: RunAgentContext;
  let windowLogin: () => boolean;

  beforeAll(async () => {
    process.env.PI_OFFLINE = "1";
    const dataDir = scratchDir("infinitary-command-settings-");
    const homeDir = scratchDir("infinitary-command-user-");
    entry = {
      label: "com.infinitary.app.dev.run",
      dataDir,
      homeDir,
      uid: 501,
      unitsDir: join(homeDir, "units"),
      launcher: { executable: "/Applications/Infinitary.app/Contents/MacOS/Infinitary", args: [] },
      env: {},
      proxy: {},
      launchctl: async () => {
        throw new Error("Changing the entry must not start the command.");
      },
    };
    cpSync(
      "tests/fixtures/personal-skills/tokyo-clock",
      join(appPathsFor(dataDir).personalWorkspaceDir, "clock"),
      { recursive: true },
    );
    const db = openDatabase(dataDir);
    new SettingsStore(db).setLaunchRecord({ pending: true, earlyCrashes: 1 });
    db.close();
    const { host, loginItem } = fakeHost(dataDir);
    windowLogin = loginItem;
    core = await startCore(
      {
        ...host,
        app: { ...host.app, platform: "darwin" },
        presence: {
          ...host.presence,
          commandLogin: {
            get: () => runAgentAtLogin(entry),
            set: (on) => setRunAgentAtLogin(entry, on),
          },
        },
      },
      { startedByCommand: true },
    );
    const served = await serveConnection(core);
    connection = served.connection;
    const { link } = await core.dispatch("inf:devices:invite", [{ kind: "mac", at: served.at }]);
    await connection.settled();
    const grant = await claimLink(link, { ...AT_FIRST_LAUNCH, name: "Notebook" });
    view = await connectClient(grant, { changes: ["home-settings"] });
  }, 60_000);

  afterAll(async () => {
    await view?.close();
    await connection?.close();
    await core?.dispose();
  });

  // docs/orchestrator-contract.md, Settled runs: a change gets one Activity line, a no-op none.
  it("records a login change from a paired window exactly once in Activity", async () => {
    await setRunAgentAtLogin(entry, false);
    const operations = () => core.services.tasks.list().filter((task) => task.kind === "operation");
    const before = new Set(operations().map((task) => task.id));
    await view.invoke("inf:home-login:set", [true]);
    await view.invoke("inf:home-login:set", [true]);
    expect(
      operations()
        .filter((task) => !before.has(task.id))
        .map((task) => task.title),
    ).toEqual(["start at login on"]);
  });

  it("reads the actual start entry and changes only that entry for both login and Dock values", async () => {
    for (const dock of [false, true]) {
      core.services.settings.setShowInDock(dock);
      for (const before of [false, true]) {
        for (const next of [false, true]) {
          await setRunAgentAtLogin(entry, before);
          expect(await view.invoke("inf:home-login:get", [])).toEqual({
            startAtLogin: before,
            platform: "darwin",
          });
          expect((await view.invoke("inf:home-login:set", [next])).startAtLogin).toBe(next);
          expect(existsSync(loginAgentFile(entry))).toBe(next);
          expect(windowLogin()).toBe(false);
          expect(await core.dispatch("inf:presence:get", [])).toEqual({
            startAtLogin: next,
            showInDock: dock,
          });
        }
      }
    }
  });

  it("lets the captain recover panels but never the first mate, even on the captain's own words", async () => {
    expect((await core.dispatch("inf:shell:preferences", [])).panels).toEqual({
      enabled: false,
      offReason: "safe-mode",
    });
    expect(await view.invoke("inf:plugins:off-panels", [])).toMatchObject([
      { id: "clock", title: "Tokyo", source: "yours" },
    ]);
    const active = async () =>
      (await view.invoke("inf:plugins:personal:list", [])).extensions.map(({ id }) => id);
    expect(await active()).toEqual([]);
    for (const enabled of [true, false]) {
      for (const wake of ["captain", "captain-choice", "scheduled", "other"] as const) {
        await expect(
          core.dispatch("inf:settings:panels:set", [enabled], {
            kind: "firstmate",
            wake,
            action: "panels-switch",
            evidence: "Turn my panels back on",
          }),
        ).rejects.toThrow("stays with the captain");
        expect((await core.dispatch("inf:shell:preferences", [])).panels.enabled).toBe(!enabled);
      }
      expect((await view.invoke("inf:settings:panels:set", [enabled])).enabled).toBe(enabled);
      // A saved switch precedes seeding and mounting; don't switch off or dispose during that work.
      await expect.poll(active, { timeout: 30_000 }).toEqual(enabled ? ["clock"] : []);
    }
  }, 60_000);

  it("opens only plain files inside the selected runbook folder, even after the listing changes", async () => {
    const personal = { kind: "personal" } as const;
    const builtin = { kind: "builtin", id: "programs" } as const;
    const root = join(core.paths.personalWorkspaceDir, "runbooks");
    const notes = join(root, "field-notes", "guides");
    mkdirSync(notes, { recursive: true });
    const inside = join(notes, "notes.md");
    const other = scratchDir("infinitary-private-");
    const outside = join(core.paths.personalWorkspaceDir, "notes.md");
    writeFileSync(join(other, "notes.md"), "Another folder");
    writeFileSync(inside, "Group observations by date.\n");
    writeFileSync(outside, "Private notes");
    const file = "field-notes/guides/notes.md";
    expect(await view.invoke("inf:runbooks:files", [personal])).toEqual([file]);
    expect(await view.invoke("inf:runbooks:files", [builtin])).toContain("runbook.json");
    symlinkSync(other, join(root, "elsewhere"), folderLinkType());
    linkSync(join(other, "notes.md"), join(root, "alias.md"));
    expect(await view.invoke("inf:runbooks:files", [personal])).toEqual([file]);
    // Every path through two levels of this tree, including links, dot segments and empty names.
    const segments = ["field-notes", "guides", "elsewhere", "..", ".", ""];
    const prefixes = [
      "",
      ...segments.flatMap((a) => [`${a}/`, ...segments.map((b) => `${a}/${b}/`)]),
    ];
    for (const prefix of prefixes) {
      for (const leaf of ["notes.md", "alias.md"]) {
        const name = prefix + leaf;
        const read = view.invoke("inf:runbooks:read", [personal, name, 0]);
        if (name === file)
          expect(Buffer.from((await read).data, "base64")).toEqual(readFileSync(inside));
        else await expect(read, name).rejects.toThrow();
      }
    }
    for (const name of ["..\\notes.md", outside, "field-notes/../../notes.md"]) {
      await expect(view.invoke("inf:runbooks:read", [personal, name, 0])).rejects.toThrow();
    }
    await expect(view.invoke("inf:runbooks:read", [builtin, file, 0])).rejects.toThrow();
    await expect(
      view.invoke("inf:runbooks:files", [{ kind: "builtin", id: "../field-notes" }]),
    ).rejects.toThrow();
  }, 30_000);
});
