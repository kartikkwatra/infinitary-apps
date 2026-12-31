import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SHARED_TOOLS } from "../scripts/android-emulator-stop.ts";
import { removeTree, takeTools, toolPackages, UNUSED_MS } from "../scripts/android-tools.ts";
import { scratchDir } from "./helpers/scratchDirs";

// The intent of every test here: crew tasks on one Mac use one shared, read-only copy of the Android tools, each keeps
// its own virtual devices, and an update never changes a copy a running task uses (INF-22967).

const DAY = 24 * 60 * 60 * 1000;
const OLD = ["build-tools;35.0.0", "emulator"];
const NEW = ["build-tools;36.0.0", "emulator"];

const started: ChildProcess[] = [];
const homes: string[] = [];
afterEach(() => {
  // The scratch folders' own cleanup cannot empty the read-only copies.
  for (const home of homes.splice(0)) removeTree(home);
  for (const child of started.splice(0)) child.kill("SIGKILL");
});

/** One Mac: its shared folder, its tasks' own folders, its clock and the programs its tasks run. */
function mac() {
  const home = realpathSync(scratchDir("android-tools-"));
  homes.push(home);
  const root = join(home, "shared");
  const own = (task: string) => join(home, task, "android");
  const running: string[] = [];
  const installs: string[] = [];
  let now = Date.UTC(2026, 11, 29);
  const take = (task: string, contents: readonly string[], fails = false) =>
    takeTools({
      root,
      contents,
      own: own(task),
      now,
      commands: () => running,
      log: () => {},
      install: async (folder) => {
        mkdirSync(join(folder, "sdk/emulator"), { recursive: true });
        const emulator = join(folder, "sdk/emulator/emulator");
        if (fails) {
          writeFileSync(emulator, "half of it");
          throw new Error("the download was cut short");
        }
        writeFileSync(emulator, contents.join(" "));
        installs.push(contents.join(" "));
      },
    });
  return {
    root,
    own,
    running,
    installs,
    take,
    wait: (ms: number) => {
      now += ms;
    },
    close: (task: string) => rmSync(join(home, task), { recursive: true, force: true }),
  };
}

const emulatorIn = (copy: string) => join(copy, "sdk/emulator/emulator");

it("gives two tasks one copy, installed once, that neither can write to", async () => {
  const { take, installs } = mac();

  const [first, second] = await Promise.all([take("a", NEW), take("b", NEW)]);

  expect(second).toBe(first);
  expect(installs).toEqual(["build-tools;36.0.0 emulator"]);
  for (const path of [first, join(first, "sdk/emulator"), emulatorIn(first)]) {
    expect(statSync(path).mode & 0o222, path).toBe(0);
  }
});

it("makes the copy again after an install that was cut short, never handing out half of one", async () => {
  const { take, root } = mac();

  await expect(take("a", NEW, true)).rejects.toThrow("the download was cut short");
  const copy = await take("a", NEW);

  expect(readdirSync(join(root, "copies"))).toEqual([copy.split("/").at(-1)]);
  expect(readFileSync(emulatorIn(copy), "utf8")).toBe("build-tools;36.0.0 emulator");
});

it("removes an older copy once its last task is gone for three days, and not before", async () => {
  const { take, wait, close } = mac();
  const old = await take("a", OLD);
  close("a");

  wait(3 * DAY - 1);
  await take("b", NEW);
  expect(existsSync(old)).toBe(true);
  wait(1);
  await take("b", NEW);

  expect(existsSync(old)).toBe(false);
});

type Event = { name: string; run: (world: ReturnType<typeof mac>, held: Held) => Promise<void> };
/** What each task was given and has not finished with, by task and copy. */
type Held = Map<string, { copy: string; contents: string }[]>;

const takes = (task: string, version: string, contents: string[]): Event => ({
  name: `${task} asks for the ${version} tools`,
  run: async (world, held) => {
    const copy = await world.take(task, contents);
    held.set(task, [...(held.get(task) ?? []), { copy, contents: contents.join(" ") }]);
  },
});

const EVENTS: Event[] = [
  takes("a", "old", OLD),
  takes("a", "new", NEW),
  takes("b", "new", NEW),
  {
    name: "an install of the new tools is cut short",
    run: async (world) => void (await world.take("b", NEW, true).catch(() => {})),
  },
  {
    name: "a starts an emulator and its folder goes while it runs",
    run: async (world, held) => {
      const mine = held.get("a")?.at(-1);
      if (mine) world.running.push(`${mine.copy}/sdk/emulator/qemu/qemu-system-aarch64 -avd lab`);
      world.close("a");
      held.set("a", mine ? [mine] : []);
    },
  },
  {
    name: "b closes",
    run: async (world, held) => {
      world.close("b");
      held.delete("b");
    },
  },
  { name: "the unused days pass", run: async (world) => world.wait(UNUSED_MS) },
];
const LONGEST = 4;

it(`leaves every copy in use whole and unchanged after every order of ${LONGEST} events`, async () => {
  let orders = 0;
  const every = async (order: Event[]): Promise<void> => {
    if (order.length < LONGEST) {
      for (const event of EVENTS) await every([...order, event]);
      return;
    }
    orders++;
    const world = mac();
    const held: Held = new Map();
    for (const event of order) {
      await event.run(world, held);
      for (const { copy, contents } of [...held.values()].flat()) {
        const found = existsSync(emulatorIn(copy))
          ? readFileSync(emulatorIn(copy), "utf8")
          : "gone";
        if (found !== contents) {
          expect.fail(
            `${order.map(({ name }) => name).join(", then ")}: ${copy} holds ${found}, not ${contents}`,
          );
        }
      }
    }
    // One at a time: every order's folders together would outlast the hook that clears them.
    removeTree(homes.pop() as string);
  };

  await every([]);

  expect(orders).toBe(7 ** 4);
}, 60_000);

it("asks for the packages the app's build and the Tailscale library name, for an Apple chip", () => {
  const root = scratchDir("android-tools-packages-");
  mkdirSync(join(root, "android/app"), { recursive: true });
  mkdirSync(join(root, "scripts"));
  writeFileSync(
    join(root, "android/app/build.gradle.kts"),
    "compileSdk {\n        version = release(38) { minorApiLevel = 1 }\n    }\n",
  );
  writeFileSync(join(root, "scripts/build-android-tailscale.sh"), "echo 29.0.1\n");

  const packages = toolPackages(root);

  expect(packages).toContain("platforms;android-38.1");
  expect(packages).toContain("ndk;29.0.1");
  expect(packages).toContain("system-images;android-36;google_apis;arm64-v8a");
});

// android-emulator-stop.ts kills every emulator of the SDK it is given, which on a shared copy are other tasks' too.
it("stops no other task's emulator when the journeys' stop is run on the shared copy", async () => {
  const home = realpathSync(scratchDir("android-tools-stop-"));
  const sdk = join(home, SHARED_TOOLS.slice(SHARED_TOOLS.indexOf("Library/")), "copies/one/sdk");
  mkdirSync(join(sdk, "emulator"), { recursive: true });
  const emulator = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    argv0: join(sdk, "emulator/qemu-system-aarch64"),
    stdio: "ignore",
  });
  started.push(emulator);
  await new Promise((done) => emulator.once("spawn", done));

  const ran = spawnSync(process.execPath, ["scripts/android-emulator-stop.ts"], {
    env: { ...process.env, HOME: home, ANDROID_HOME: sdk },
    encoding: "utf8",
    timeout: 4_000,
  });

  expect(ran.stderr).toContain("so none is stopped");
  expect(ran.status).toBe(1);
  expect(emulator.exitCode ?? emulator.signalCode).toBeNull();
});
