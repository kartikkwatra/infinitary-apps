import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, matchesGlob, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { nameOf } from "../../worker-environments/drivers/container/ledger.ts";
import { scratchDir } from "../helpers/scratchDirs";

/**
 * Intent: the standard's "`--env NAME` passes one variable" and "hands it on
 * unchanged" (worker-environments/README.md, "The exec face"), which
 * INF-18983's review asked a test for: an approved secret arrives as given
 * under whatever name a crewmate chose, or the name is refused. "Values never
 * appear in arguments" is the same section's.
 *
 * Each script runs from a copy of the files the packaged app ships, since the
 * app runs them there and one reads another in place.
 */

const FROM = "worker-environments";
const require = createRequire(import.meta.url);
/** The parser electron-builder reads its own file with. */
const yaml = createRequire(require.resolve("electron-builder/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

/** The packaged app's `worker-environments` folder, by the filter its package is made with. */
function shipped(root: string): string {
  const { extraResources } = yaml.load(readFileSync("electron-builder.yml", "utf8")) as {
    extraResources: { from: string; filter?: string[] }[];
  };
  const filter = extraResources.find(({ from }) => from === FROM)?.filter ?? [];
  const to = join(root, FROM);
  cpSync(FROM, to, {
    recursive: true,
    filter: (path) => {
      const inside = relative(FROM, path);
      return (
        filter.some((one) => matchesGlob(inside, one)) ||
        filter.some((one) => one.startsWith(`${inside}/`)) ||
        inside === ""
      );
    },
  });
  return to;
}

/** Runs the command it is asked to run in a container here, with every variable it was handed. */
const CONTAINER = `#!/bin/sh
printf '%s\\n' "$@" >>"$0.arguments"
shift
while :; do
  case $1 in
    --interactive) shift ;;
    --env | --user) shift 2 ;;
    *) break ;;
  esac
done
shift
WORKENV_WORKSPACE=/
export WORKENV_WORKSPACE
exec "$@"
`;

/** The same for a machine, which is handed no variable. */
const MACHINE = `#!/bin/sh
printf '%s\\n' "$@" >>"$0.arguments"
shift
[ "$1" != -i ] || shift
shift
exec /usr/bin/env -i "$@"
`;

const DRIVERS = [
  { driver: "container", program: CONTAINER },
  { driver: "tart", program: MACHINE },
];

function exec({ driver, program }: (typeof DRIVERS)[number], names: readonly string[]) {
  const root = scratchDir("exec-names-");
  const runtime = join(root, "runtime");
  writeFileSync(runtime, program, { mode: 0o755 });
  const state = join(root, "state");
  // What the Tart driver keeps of a machine.
  const kept = join(state, nameOf("an-environment"));
  mkdirSync(kept, { recursive: true });
  writeFileSync(join(kept, "machine"), "a-machine");
  writeFileSync(join(kept, "workspace"), "/");
  const given = Object.fromEntries(names.map((name) => [name, `given-${name}`]));
  const { status, stdout, stderr } = spawnSync(
    "/bin/sh",
    [
      join(shipped(root), "drivers", driver, "exec.sh"),
      runtime,
      state,
      "exec",
      ...names.flatMap((name) => ["--env", name]),
      "an-environment",
      "--",
      "/usr/bin/env",
    ],
    { encoding: "utf8", env: { PATH: "/usr/bin:/bin:/sbin", ...given } },
  );
  const lines = stdout.split("\n");
  const received = Object.fromEntries(
    names.map((name) => [
      name,
      lines.find((line) => line.startsWith(`${name}=`))?.slice(name.length + 1),
    ]),
  );
  const said = existsSync(`${runtime}.arguments`)
    ? readFileSync(`${runtime}.arguments`, "utf8")
    : "";
  return { status, stderr, given, received, said };
}

describe.skipIf(process.platform === "win32").each(DRIVERS)(
  "the $driver driver's exec",
  (driver) => {
    it("hands on every variable as given, under names a script would use for its own", () => {
      const names =
        "user id name names tag state runtime container client kept code failure_file set_here about found turn process hit SWEEP API_KEY".split(
          " ",
        );
      const { status, given, received, said } = exec(driver, names);
      expect(received).toEqual(given);
      expect(status).toBe(0);
      expect(said).toContain("/usr/bin/env");
      expect(said).not.toContain("given-");
    });

    it.each(["PWD", "IFS", "SHLVL", "PPID", "BASH_VERSION", "WORKENV_TAG", "PATH"])(
      "refuses %s, which would not arrive as given",
      (name) => {
        const { status, stderr } = exec(driver, [name]);
        expect(status).toBe(125);
        expect(JSON.parse(stderr)).toMatchObject({ kind: "spec", field: `env.${name}` });
      },
    );
  },
);
