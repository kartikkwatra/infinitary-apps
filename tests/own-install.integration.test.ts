import { execFile, execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { SOURCE_RUN_COPY_FILES } from "../src/core/storage/sourceRunCopy";
import { scratchDir } from "./helpers/scratchDirs";

// INA-202: the crew installs each build of our own copy with no password and
// nobody there (own-main-build/install-patched.sh). The real script runs on a
// throwaway HOME and system root; systemd, pacman and the app are stand-ins.

const repo = join(__dirname, "..");
const script = join(repo, "own-main-build/install-patched.sh");
const linux = process.platform === "linux";

type Kind = "run" | "work";
type Package = {
  version: string;
  stays?: boolean;
  connects?: boolean;
  edit?: (root: string) => void;
};

const put = (path: string, text: string, mode = 0o644) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
};
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");

/** The package's tree, with the real launcher and a program that only waits. */
function packageTree(root: string, { version, stays = true, connects = true, edit }: Package) {
  const app = join(root, "opt/infinitary");
  const launcher = readFileSync(join(repo, "packaging/linux/launcher/infinitary"), "utf8");
  put(join(app, "resources/launcher/infinitary"), launcher.replace("@VERSION@", version), 0o755);
  put(join(app, "version"), version);
  if (!stays) put(join(app, "does-not-stay"), "");
  if (!connects) put(join(app, "does-not-connect"), "");
  copyFileSync(realpathSync("/usr/bin/sleep"), join(app, "infinitary"));
  chmodSync(join(app, "infinitary"), 0o755);
  mkdirSync(join(root, "usr/bin"), { recursive: true });
  symlinkSync("/opt/infinitary/resources/launcher/infinitary", join(root, "usr/bin/infinitary"));
  put(
    join(root, "usr/share/applications/infinitary.desktop"),
    "[Desktop Entry]\nExec=/opt/infinitary/resources/launcher/infinitary %U\n",
  );
  const policy = "app.infinitary.secrets.approve.policy";
  put(
    join(root, "usr/share/polkit-1/actions", policy),
    readFileSync(join(repo, "packaging/linux/polkit", policy), "utf8"),
  );
  put(join(root, ".PKGINFO"), `pkgname = infinitary-bin\npkgver = ${version}.1-1\ndepend = gtk3\n`);
  edit?.(root);
}

function build(spec: Package) {
  const folder = scratchDir("own-install-package-");
  packageTree(join(folder, "tree"), spec);
  const file = join(folder, "infinitary-bin.pkg.tar");
  // Named as a package names them, with no leading "./".
  const tree = join(folder, "tree");
  execFileSync("tar", ["-cf", file, "-C", tree, ...readdirSync(tree)]);
  return file;
}

const SYSTEMCTL = `#!/usr/bin/env bash
# One service, whose start runs the program its unit names.
PATH=$W/stubs:/usr/bin:/bin
shift
[[ $1 != --quiet ]] || shift
echo "$*" >>"$W/systemctl.log"
stop() {
  # What the run could read of who asks it to stop, as the signal arrives.
  [[ ! -s $W/pid ]] || echo "$(cat "$W/pid") $(cat "$DATA_DIR/run-stop-for.json" 2>/dev/null)" >>"$W/stopped"
  rm -f "$DATA_DIR/run-stop-for.json"
  [[ ! -s $W/pid ]] || { kill "$(cat "$W/pid")" 2>/dev/null; while [[ -e /proc/$(cat "$W/pid")/exe ]]; do :; done; }
  : >"$W/pid"
}
case $1 in
is-active) [[ $2 == "$SERVICE_NAME" && -s $W/pid ]] ;;
show)
  case $4 in
  FragmentPath) echo "$UNIT_PATH" ;;
  MainPID) if [[ -s $W/pid ]]; then cat "$W/pid"; else echo 0; fi ;;
  ActiveState) if [[ -s $W/pid ]]; then echo active; else echo inactive; fi ;;
  NRestarts) echo 0 ;;
  esac
  ;;
stop) stop ;;
start)
  [[ ! -s $W/pid ]] || exit 0
  program=$(sed -n 's/^ExecStart="\\([^"]*\\)".*/\\1/p' "$UNIT_PATH")
  # A run's unit names the launcher, a work computer's the program itself.
  if [[ $program == */resources/launcher/infinitary ]]; then
    folder=\${program%/resources/launcher/infinitary}
  else
    folder=\${program%/infinitary}
  fi
  version=$(cat "$folder/version")
  echo "started $version" >>"$W/systemctl.log"
  # A newer version moves what is saved to its own format as it starts.
  if [[ $version != "$OLD_VERSION" ]]; then
    for file in $SAVED; do echo "written by $version" >"$DATA_DIR/$file"; done
  fi
  [[ ! -e $folder/does-not-stay ]] || exit 0
  "$program" 300 </dev/null >/dev/null 2>&1 &
  pid=$!
  echo $pid >>"$W/spawned"
  for ((i = 0; i < 2000; i++)); do [[ $(readlink /proc/$pid/exe) == "$folder/infinitary" ]] && break; done
  echo $pid >"$W/pid"
  step=connected
  [[ ! -e $folder/does-not-connect ]] || step=starting
  if [[ $SERVICE_NAME == *.run.* ]]; then
    echo "{\\"pid\\":$pid,\\"startedAt\\":\\"start-$pid\\",\\"progress\\":{\\"step\\":\\"$step\\"},\\"agent\\":true}" >"$DATA_DIR/run.json"
  else
    echo '{"version":1,"inReach":true}' >"$DATA_DIR/work/home-reach.json"
  fi
  ;;
esac
`;

const SYSTEMD_RUN = `#!/usr/bin/env bash
# Runs the unit at once, with the failing commands first on its PATH. A unit
# with no name is the window opened again, which is only noted.
unit= given=
while [[ $1 == --* ]]; do
  [[ $1 != --unit=* ]] || unit=$1
  [[ $1 != --setenv=* ]] || { export "\${1#--setenv=}"; given+="\${1#--setenv=} "; }
  shift
done
[[ -n $unit ]] || { echo "$given$*" >>"$W/windows"; exit 0; }
PATH=$W/failing:$PATH "$@" || true
`;

/** Fails the FAIL_AT-th command of the install that changes something. */
const failing = (name: string, real: string) => `#!/usr/bin/env bash
n=$(($(cat "$W/calls" 2>/dev/null || echo 0) + 1))
echo $n >"$W/calls"
if ((n == FAIL_AT)); then echo "${name} $*" >"$W/failed"; exit 1; fi
${
  // coreutils before 9.5, as on Ubuntu 24.04, has no --exchange.
  name === "mv"
    ? `if [[ $1 == --exchange ]] && ! ${real} --help | grep -q -- --exchange; then
  ${real} "$3" "$4.exchanging" && ${real} "$4" "$3" && exec ${real} "$4.exchanging" "$4"
  exit 1
fi`
    : ""
}
exec ${real} "$@"
`;

/** One computer with the old version installed as a system package and running. */
async function computer(kind: Kind = "run") {
  const w = scratchDir("own-install-computer-");
  const home = join(w, "home");
  const system = join(w, "system");
  const data = join(home, ".config/infinitary");
  const root = join(home, ".local/share/infinitary-app");
  const service = `com.getinfinitary.infinitary.${kind}.service`;
  const unit = join(home, ".config/systemd/user", service);
  packageTree(system, { version: "0.8.24" });

  const saved: string[] =
    kind === "run"
      ? [...SOURCE_RUN_COPY_FILES]
      : ["work/computer.json", "work/outbox.json", "work/tasks/one"];
  for (const file of saved) put(join(data, file), "written by 0.8.24\n");
  if (kind === "work") put(join(data, "work/home-reach.json"), '{"version":1,"inReach":true}\n');

  const program =
    kind === "run"
      ? `"${system}/opt/infinitary/resources/launcher/infinitary" "--ozone-platform=x11" "run"`
      : `"${system}/opt/infinitary/infinitary" "--ozone-platform=x11" "work" "run" "--background"`;
  put(unit, `[Service]\nExecStart=${program}\n`);

  put(join(w, "stubs/systemctl"), SYSTEMCTL, 0o755);
  put(join(w, "stubs/systemd-run"), SYSTEMD_RUN, 0o755);
  put(join(w, "stubs/unshare"), "#!/bin/sh\nexit 0\n", 0o755);
  put(
    join(w, "stubs/pacman"),
    '#!/bin/sh\n[ ! -e "$W/missing" ] || { cat "$W/missing"; exit 127; }\n',
    0o755,
  );
  for (const name of ["cp", "mv", "rm", "mkdir", "ln", "sed", "touch"]) {
    put(join(w, "failing", name), failing(name, `/usr/bin/${name}`), 0o755);
  }
  put(join(w, "failing/systemctl"), failing("systemctl", join(w, "stubs/systemctl")), 0o755);

  const env = {
    W: w,
    HOME: home,
    PATH: `${join(w, "stubs")}:/usr/bin:/bin`,
    SERVICE_NAME: service,
    UNIT_PATH: unit,
    DATA_DIR: data,
    OLD_VERSION: "0.8.24",
    SAVED: saved.join(" "),
    FAIL_AT: "0",
    INFINITARY_INSTALL_SYSTEM_ROOT: system,
    INFINITARY_INSTALL_DELAY: "0",
    INFINITARY_INSTALL_POLL: "1",
    INFINITARY_INSTALL_START_WAIT: "0",
    INFINITARY_INSTALL_STABLE: "0",
  };
  const run = (command: string, args: string[], extra: Record<string, string> = {}) =>
    new Promise<{ code: number; output: string }>((done) => {
      execFile(command, args, { env: { ...env, ...extra } }, (error, stdout, stderr) => {
        done({ code: error ? 1 : 0, output: stdout + stderr });
      });
    });
  await run(join(w, "stubs/systemctl"), ["--user", "start", service]);
  // A work computer's start says it is in reach again; the old one already was.
  put(join(w, "systemctl.log"), "");

  const pid = () => read(join(w, "pid")).trim();
  return {
    w,
    home,
    system,
    data,
    root,
    unit,
    saved,
    install: (file: string, extra?: Record<string, string>) => run("bash", [script, file], extra),
    /** The version whose program the service runs now, or "nothing". */
    running: () => {
      if (!pid()) return "nothing";
      return read(join(dirname(readlinkSync(`/proc/${pid()}/exe`)), "version"));
    },
    savedBy: (folder = data) => [
      ...new Set(saved.map((file) => read(join(folder, file)).trim().replace("written by ", ""))),
    ],
    result: () => read(join(root, "install-result")).trim(),
    log: () => read(join(w, "systemctl.log")),
    /** Each stopped process with the stop request it could read. */
    stops: () => read(join(w, "stopped")).split("\n").filter(Boolean),
    windows: () => read(join(w, "windows")).split("\n").filter(Boolean),
    dispose: () => {
      for (const process_ of read(join(w, "spawned")).split("\n").filter(Boolean)) {
        try {
          process.kill(Number(process_), "SIGKILL");
        } catch {
          // Already gone: the stand-in stopped it.
        }
      }
    },
  };
}

type Case = { kind: Kind; installedBefore: boolean; stays: boolean };

/** One install with its `failAt`-th changing command failing (0: none). */
async function attempt(c: Case, packages: { before: string; next: string }, failAt: number) {
  const box = await computer(c.kind);
  try {
    let before = "0.8.24";
    if (c.installedBefore) {
      await box.install(packages.before);
      expect(box.result()).toBe("installed 0.8.25.1-1");
      before = "0.8.25";
    }
    const dataBefore = box.savedBy();
    expect(dataBefore).toEqual([before]);
    put(join(box.w, "calls"), "0");
    await box.install(packages.next, { FAIL_AT: String(failAt) });
    const next = c.installedBefore ? "0.8.26" : "0.8.25";
    const what = `${JSON.stringify(c)} failing command ${failAt}: ${read(join(box.w, "failed"))}${read(join(box.root, "install.log"))}`;
    const installed = box.result() === `installed ${next}.1-1`;

    expect(box.result(), what).toMatch(/^(installed|rolled back|not installed)/);
    expect(box.running(), what).toBe(installed ? next : before);
    expect(box.savedBy(), what).toEqual(installed ? [next] : dataBefore);
    if (installed) {
      expect(c.stays, what).toBe(true);
    } else if (box.log().includes(`started ${next}`)) {
      expect(box.savedBy(join(box.root, "data-failed")), what).toEqual([next]);
    }
    return { installed, calls: Number(read(join(box.w, "calls"))) };
  } finally {
    box.dispose();
  }
}

describe.runIf(linux)("installing our own copy into the home folder", () => {
  const cases: Case[] = [
    { kind: "run", installedBefore: false, stays: true },
    { kind: "run", installedBefore: false, stays: false },
    { kind: "run", installedBefore: true, stays: true },
    { kind: "run", installedBefore: true, stays: false },
    { kind: "work", installedBefore: false, stays: true },
    { kind: "work", installedBefore: true, stays: false },
  ];

  it.each(cases)(
    "ends on a copy that runs with its own data whichever one command fails: %o",
    async (c) => {
      const packages = {
        before: build({ version: "0.8.25" }),
        next: build({ version: c.installedBefore ? "0.8.26" : "0.8.25", stays: c.stays }),
      };
      const clean = await attempt(c, packages, 0);
      expect(clean.installed).toBe(c.stays);
      const points = Array.from({ length: clean.calls }, (_, i) => i + 1);
      for (let i = 0; i < points.length; i += 4) {
        await Promise.all(points.slice(i, i + 4).map((n) => attempt(c, packages, n)));
      }
    },
    240_000,
  );

  it("points the service, the menu and the command at the copy in the home folder", async () => {
    const box = await computer();
    try {
      await box.install(build({ version: "0.8.25" }));
      const app = join(box.root, "app");
      expect(read(box.unit)).toContain(`ExecStart="${app}/resources/launcher/infinitary"`);
      expect(read(join(box.home, ".local/share/applications/infinitary.desktop"))).toContain(
        `Exec=${app}/resources/launcher/infinitary %U`,
      );
      expect(readlinkSync(join(box.home, ".local/bin/infinitary"))).toBe(
        `${app}/resources/launcher/infinitary`,
      );
    } finally {
      box.dispose();
    }
  });

  it("asks the run to stop before each stop, on the way in and on the way back", async () => {
    const box = await computer();
    try {
      await box.install(build({ version: "0.8.25", connects: false }));
      expect(box.result()).toMatch(/^rolled back/);
      const stops = box.stops().map((line) => {
        const [pid, request] = line.split(" ");
        return { pid: Number(pid), request: request && JSON.parse(request) };
      });
      expect(stops).toHaveLength(2);
      for (const { pid, request } of stops) {
        expect(request).toMatchObject({ pid, startedAt: `start-${pid}` });
      }
    } finally {
      box.dispose();
    }
  });

  it.each([
    { stays: true, copy: "home/.local/share/infinitary-app/app" },
    { stays: false, copy: "system/opt/infinitary" },
  ])("opens the window it closed again from the copy that runs: %o", async ({ stays, copy }) => {
    const box = await computer();
    put(join(box.data, "window-open"), "");
    // A window of this profile: the app's program holding one of its files.
    const window = spawn(join(box.system, "opt/infinitary/infinitary"), ["300"], {
      stdio: [openSync(join(box.data, "window-open"), "r"), "ignore", "ignore"],
    });
    try {
      await box.install(build({ version: "0.8.25", stays }));
      expect(window.signalCode).toBe("SIGTERM");
      // On the installed profile, whatever home the user's systemd has.
      expect(box.windows()).toEqual([
        `HOME=${box.home} XDG_CONFIG_HOME=${join(box.home, ".config")} ${join(box.w, copy, "resources/launcher/infinitary")}`,
      ]);
    } finally {
      window.kill("SIGKILL");
      box.dispose();
    }
  });

  it("installs with no password over a policy that differs only in its prompt's words", async () => {
    const box = await computer();
    const policy = "usr/share/polkit-1/actions/app.infinitary.secrets.approve.policy";
    try {
      // The words the 0.8.22 packages installed.
      const older = read(join(box.system, policy))
        .replace(
          /<description>.*<\/description>/,
          "<description>Confirm access to Infinitary secrets</description>",
        )
        .replace(
          /<message>.*<\/message>/,
          "<message>Confirm the Secrets request shown in Infinitary</message>",
        );
      put(join(box.system, policy), older);
      const outcome = await box.install(build({ version: "0.8.25" }));
      expect(outcome.output).toMatch(/prompt keeps its earlier words/);
      expect(box.result()).toBe("installed 0.8.25.1-1");
      expect(read(join(box.system, policy))).toBe(older);
    } finally {
      box.dispose();
    }
  });

  const needsRoot: [string, (box: { w: string }, root: string) => void, RegExp][] = [
    ["a missing dependency", (box) => put(join(box.w, "missing"), "libnew\n"), /install libnew/],
    [
      "a policy that answers differently",
      (_, root) => {
        const policy = join(
          root,
          "usr/share/polkit-1/actions/app.infinitary.secrets.approve.policy",
        );
        put(policy, read(policy).replace("<allow_active>auth_self<", "<allow_active>yes<"));
      },
      /app\.infinitary\.secrets\.approve\.policy is new or changed/,
    ],
    [
      "a new file outside the app's folder",
      (_, root) => put(join(root, "usr/lib/sysusers.d/infinitary.conf"), "u x\n"),
      /sysusers\.d\/infinitary\.conf is new or changed/,
    ],
    [
      "an install script",
      (_, root) => put(join(root, ".INSTALL"), "post_install() { :; }\n"),
      /install script/,
    ],
  ];

  it.each(needsRoot)("changes nothing and says why for %s", async (_, change, why) => {
    const box = await computer();
    try {
      const file = build({ version: "0.8.25", edit: (root) => change(box, root) });
      const unit = read(box.unit);
      const outcome = await box.install(file);
      expect(outcome.code).toBe(1);
      expect(outcome.output).toMatch(/Nothing was changed\. This install needs the administrator/);
      expect(outcome.output).toMatch(why);
      expect(box.log()).not.toMatch(/^(stop|start|daemon-reload)/m);
      expect(read(box.unit)).toBe(unit);
      expect(box.running()).toBe("0.8.24");
    } finally {
      box.dispose();
    }
  });
});
