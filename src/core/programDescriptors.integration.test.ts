import {
  exec,
  execFile,
  execFileSync,
  execSync,
  fork,
  type StdioOptions,
  spawn,
  spawnSync,
} from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import koffi from "koffi";
import { beforeAll, describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { descriptorMarker, giveProgramsOnlyTheirDescriptors } from "./programDescriptors";
import { startProgram } from "./programThread";

/**
 * INF-12512: on Linux, a program the app starts holds only its standard
 * streams and the descriptors its start names, whichever of Node's ways
 * starts it. Chromium opens the app's others the way `openAsChromium` does:
 * a file, both ends of a pipe and both of a socket pair, none of them told to
 * close as a program takes over.
 */

const LIST = "ls -l /proc/self/fd";
const [LS, ...LS_WORDS] = LIST.split(" ") as [string, ...string[]];
const FORKED = `const { readdirSync, readlinkSync } = require("node:fs");
process.stdout.write(readdirSync("/proc/self/fd").map((fd) => {
  try { return fd + " -> " + readlinkSync("/proc/self/fd/" + fd); } catch { return ""; }
}).join("\\n"));`;

/** Descriptors a program would hold unless told otherwise, and what `/proc` calls each. */
function openAsChromium(dir: string): { fds: number[]; names: string[]; file: number } {
  const libc = koffi.load("libc.so.6");
  const path = join(dir, "app.log");
  writeFileSync(path, "");
  const O_RDWR = 2;
  const file = libc.func("int open(const char *path, int flags)")(path, O_RDWR) as number;
  const pipe = [0, 0];
  libc.func("int pipe(_Out_ int *ends)")(pipe);
  const sockets = [0, 0];
  const AF_UNIX = 1;
  const SOCK_STREAM = 1;
  libc.func("int socketpair(int domain, int type, int protocol, _Out_ int *ends)")(
    AF_UNIX,
    SOCK_STREAM,
    0,
    sockets,
  );
  const fds = [file, ...pipe, ...sockets];
  return { fds, file, names: [...new Set(fds.map((fd) => readlinkSync(`/proc/self/fd/${fd}`)))] };
}

async function outputOf(child: ReturnType<typeof spawn>): Promise<string> {
  let out = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    out += chunk.toString();
  });
  await new Promise((done) => child.once("close", done));
  return out;
}

describe.runIf(process.platform === "linux")("a program the app starts on Linux", () => {
  let app: ReturnType<typeof openAsChromium>;
  let script: string;
  const ways: Record<string, () => string | Promise<string>> = {
    spawn: () => outputOf(spawn(LS, LS_WORDS)),
    exec: async () => (await promisify(exec)(LIST)).stdout,
    execFile: async () => (await promisify(execFile)(LS, LS_WORDS)).stdout,
    fork: () => outputOf(fork(script, [], { execArgv: [], silent: true })),
    spawnSync: () => spawnSync(LS, LS_WORDS, { encoding: "utf8" }).stdout,
    execSync: () => execSync(LIST, { encoding: "utf8" }),
    execFileSync: () => execFileSync(LS, LS_WORDS, { encoding: "utf8" }),
  };
  const held = (listing: string) => app.names.filter((name) => listing.includes(name));

  beforeAll(async () => {
    const dir = scratchDir("infinitary-descriptors-");
    script = join(dir, "forked.cjs");
    writeFileSync(script, FORKED);
    app = openAsChromium(dir);
    // The fixture is what the rule is about: with no rule, each way hands all of them on.
    for (const [way, list] of Object.entries(ways))
      expect(held(await list()), way).toEqual(app.names);
    giveProgramsOnlyTheirDescriptors();
  });

  it.each(Object.keys(ways))("holds none of the app's own through %s", async (way) => {
    // Opened after the rule began, as the app opens files all the while it runs.
    const later = openAsChromium(scratchDir("infinitary-descriptors-"));
    const listing = (await ways[way]?.()) ?? "";
    expect(listing).toContain("0 -> ");
    expect([...app.names, ...later.names].filter((name) => listing.includes(name))).toEqual([]);
  });

  it("holds none of them when the programs' thread starts it", async () => {
    const run = startProgram({ file: LS, args: LS_WORDS, env: process.env, maxBuffer: 65_536 });
    const { stdout } = await run.ended;
    expect(stdout).toContain("0 -> ");
    expect(held(stdout)).toEqual([]);
  });

  it("holds what its start names, and that alone", async () => {
    const stdio: StdioOptions = ["ignore", "pipe", "ignore", app.file];
    const listing = await outputOf(spawn(LS, LS_WORDS, { stdio }));
    expect(listing).toMatch(/ 3 -> .*app\.log/);
    expect(held(listing)).toEqual([readlinkSync(`/proc/self/fd/${app.file}`)]);
  });

  it("holds none where the system cannot mark them in one call", () => {
    const { fds } = openAsChromium(scratchDir("infinitary-descriptors-"));
    const older = {
      load: (name: string) => {
        const library = koffi.load(name);
        return {
          func: (declaration: string) => {
            if (declaration.includes("close_range")) throw new Error("not in this libc");
            return library.func(declaration);
          },
        };
      },
    } as unknown as typeof koffi;
    descriptorMarker(older as never)();
    const O_CLOEXEC = 0o2000000;
    const closes = (fd: number | string) =>
      (Number.parseInt(
        /flags:\s+(\d+)/.exec(readFileSync(`/proc/self/fdinfo/${fd}`, "utf8"))?.[1] ?? "0",
        8,
      ) &
        O_CLOEXEC) !==
      0;
    expect(fds.map(closes)).toEqual(fds.map(() => true));
    const open = readdirSync("/proc/self/fd").filter((fd) => {
      try {
        return Number(fd) > 2 && !closes(fd);
      } catch {
        return false; // The listing's own, closed since.
      }
    });
    expect(open).toEqual([]);
  });
});
