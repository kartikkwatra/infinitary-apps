import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContainerDriver, OWNER } from "../../worker-environments/drivers/container/driver.ts";
import { FileLedger } from "../../worker-environments/drivers/container/ledger.ts";
import { Questions } from "../../worker-environments/drivers/container/runtimes.ts";
import { Tart } from "../../worker-environments/drivers/tart/tart.ts";
import { EnvironmentError, type EnvironmentSpec } from "../../worker-environments/lib/protocol.ts";
import { scratchDir } from "../helpers/scratchDirs";

/**
 * Intent, INF-18978's goal: "Tart has no labels, so the driver keeps the owner
 * in the machine's name", and a request for no network that the computer's
 * Tart cannot meet is one "the driver refuses ... by name".
 *
 * The real driver over a `tart` whose machines are folders and whose guests
 * are this computer. Its answers are Tart 2.43.0's own, as read from it. The
 * kit holds the rest against real guests.
 */

const TART = `#!/bin/sh
machines=$FAKE_TART/machines
absent() { echo "the specified VM \\"$1\\" does not exist" >&2; exit 2; }
verb=$1
shift
if [ -e "$FAKE_TART/silent-$verb" ]; then
  echo $$ >"$FAKE_TART/silent-$verb"
  sleep 600
fi
case $verb in
  --version) cat "$FAKE_TART/version" ;;
  clone)
    mkdir "$machines/$2"
    case $1 in *macos*) echo darwin ;; *) echo linux ;; esac >"$machines/$2/os"
    echo stopped >"$machines/$2/state"
    ;;
  set) [ -d "$machines/$1" ] || absent "$1" ;;
  get)
    [ -d "$machines/$1" ] || absent "$1"
    printf '{"OS": "%s", "State": "%s"}' "$(cat "$machines/$1/os")" "$(cat "$machines/$1/state")"
    ;;
  list)
    comma=
    printf '['
    for one in "$machines"/*; do
      printf '%s{"Name": "%s"}' "$comma" "\${one##*/}"
      comma=,
    done
    printf ']'
    ;;
  run)
    for one in "$@"; do :; done
    if [ -e "$FAKE_TART/full" ]; then
      echo "Error: The number of VMs exceeds the system limit" >&2
      exit 1
    fi
    echo running >"$machines/$one/state"
    while [ "$(cat "$machines/$one/state" 2>/dev/null)" = running ]; do sleep 0.1; done
    ;;
  exec)
    [ "$(cat "$machines/$1/state")" = running ] || { echo "VM is not running" >&2; exit 1; }
    [ ! -e "$FAKE_TART/booting" ] || { echo "the agent does not answer" >&2; exit 1; }
    shift
    exec "$@"
    ;;
  stop) echo stopped 2>/dev/null >"$machines/$3/state" ;;
  delete)
    [ -d "$machines/$1" ] || absent "$1"
    rm -r "$machines/$1"
    ;;
esac
`;

let root: string;
let driver: ContainerDriver;

const machines = () => readdirSync(join(root, "machines"));
const version = (text: string) => writeFileSync(join(root, "version"), `${text}\n`);
const spec = (owner: string, more: Partial<EnvironmentSpec> = {}): EnvironmentSpec => ({
  base: { vmImage: "ghcr.io/example/ubuntu:24.04" },
  network: { egress: "open" },
  workspace: { mode: "inside", path: join(root, "a workspace") },
  labels: { owner },
  ...more,
});
const refusal = (asked: Promise<unknown>) =>
  asked.then(
    () => undefined,
    (error: unknown) => {
      if (!(error instanceof EnvironmentError)) throw error;
      return error.failure;
    },
  );

beforeEach(() => {
  root = scratchDir("tart-");
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "machines"));
  writeFileSync(join(root, "bin", "tart"), TART, { mode: 0o755 });
  version("2.43.0");
  vi.stubEnv("FAKE_TART", root);
  vi.stubEnv("PATH", `${join(root, "bin")}${delimiter}${process.env.PATH}`);
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  vi.spyOn(process, "arch", "get").mockReturnValue("arm64");
  const records = join(root, "records");
  driver = new ContainerDriver(new Tart(records, OWNER), new FileLedger(records));
});

afterEach(async () => {
  for (const owner of ["mine", "theirs"])
    for (const { id } of await driver.list(owner)) await driver.destroy(id, owner);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe.skipIf(process.platform === "win32")("the Tart driver", () => {
  it("knows its machines by the owner in their names, and removes nobody else's", async () => {
    mkdirSync(join(root, "machines", "a-persons-own"));
    await driver.create("one", spec("mine"));
    await driver.create("two", spec("theirs"));
    // A list that knew no owner would have to trust the record beside each machine.
    const prefixes = machines()
      .filter((name) => name !== "a-persons-own")
      .map((name) => name.split("-").slice(0, 2).join("-"));
    expect(new Set(prefixes).size).toBe(2);
    expect((await driver.list("mine")).map(({ id }) => id)).toEqual(["one"]);
    expect(await refusal(driver.destroy("two", "mine"))).toMatchObject({ field: "owner" });
    await driver.destroy("one", "mine");
    expect((await driver.list("theirs")).map(({ id, state }) => [id, state])).toEqual([
      ["two", "ready"],
    ]);
    expect(machines()).toHaveLength(2);
    expect(machines()).toContain("a-persons-own");
  });

  it("refuses no network and offers no pause under a Tart from before 2.42", async () => {
    const claims = async () => {
      const { egress, methods } = (await driver.initialize()).capabilities;
      return { egress, pauses: methods.includes("environment/pause") };
    };
    for (const old of ["2.41.9", "1.99.0"]) {
      version(old);
      expect(await claims(), old).toEqual({ egress: ["open"], pauses: false });
      const none = driver.create("shut", spec("mine", { network: { egress: "none" } }));
      expect(await refusal(none), old).toMatchObject({ kind: "spec", field: "network.egress" });
    }
    expect(machines()).toEqual([]);
    for (const now of ["2.42.0", "3.0.0"]) {
      version(now);
      expect(await claims(), now).toEqual({ egress: ["none", "open"], pauses: true });
    }
  });

  // INF-18978's review: "a task whose only copy is inside cannot open or close" once such a machine reads as ready.
  it("tells a stopped machine from a ready one after a driver that ended while it first booted", async () => {
    const records = join(root, "records");
    const running = () =>
      machines().some(
        (one) => readFileSync(join(root, "machines", one, "state"), "utf8") === "running\n",
      );
    const ends = new Tart(records, OWNER, () => {
      if (running()) throw new Error("this driver has ended");
      return process.env;
    });
    // Else the guest can answer before the driver's next look, which then ends too late.
    writeFileSync(join(root, "booting"), "");
    const cut = new ContainerDriver(ends, new FileLedger(records));
    await expect(cut.create("one", spec("mine"))).rejects.toThrow("this driver has ended");
    expect(running()).toBe(true);
    rmSync(join(root, "booting"));
    expect(await driver.create("one", spec("mine"))).toMatchObject({ state: "ready" });
    // The computer restarts.
    for (const one of machines()) writeFileSync(join(root, "machines", one, "state"), "stopped\n");
    expect(await driver.get("one")).toMatchObject({ state: "stopped" });
    expect(await driver.start("one", "mine")).toMatchObject({ state: "ready" });
  });

  // INF-20896: "so no Podman or dpkg-query process outlives the app". Tart is asked the same questions.
  it.each(["--version", "list", "get"])(
    "ends a question when the app quits, though tart %s never answers",
    async (verb) => {
      await driver.create("one", spec("mine"));
      const questions = new Questions();
      const records = join(root, "records");
      const tart = new Tart(records, OWNER, () => process.env, questions);
      const asking = new ContainerDriver(tart, new FileLedger(records));
      const said = join(root, `silent-${verb}`);
      writeFileSync(said, "");
      const answer = refusal(verb === "--version" ? tart.host() : asking.list("mine"));
      const asked = () => Number(readFileSync(said, "utf8"));
      await vi.waitFor(() => expect(asked()).toBeGreaterThan(0), { timeout: 10_000 });
      const program = asked();
      await questions.end();
      expect(await answer).toMatchObject({ retry: true, message: expect.stringMatching(/ended/) });
      expect(() => process.kill(program, 0)).toThrow("ESRCH");
      rmSync(said);
    },
    20_000,
  );

  it("refuses an image of another system than was asked, and leaves nothing of it", async () => {
    const asked = spec("mine", { platform: { os: "macos" } });
    expect(await refusal(driver.create("one", asked))).toMatchObject({
      kind: "spec",
      field: "platform.os",
    });
    expect(machines()).toEqual([]);
  });

  it("says that both of macOS's places for a macOS guest are taken, and starts it once one is free", async () => {
    const asked = spec("mine", {
      base: { vmImage: "ghcr.io/example/macos:latest" },
      platform: { os: "macos" },
    });
    writeFileSync(join(root, "full"), "");
    expect(await refusal(driver.create("one", asked))).toMatchObject({
      kind: "provider",
      retry: true,
      message: expect.stringContaining("two macOS guests at a time"),
    });
    rmSync(join(root, "full"));
    expect(await driver.create("one", asked)).toMatchObject({ state: "ready" });
    expect(machines()).toHaveLength(1);
  });
});
