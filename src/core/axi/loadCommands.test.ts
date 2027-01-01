import { afterEach, describe, expect, it, vi } from "vitest";
import { hostPlatform } from "../platform";
import { peakLine } from "./loadCommands";
import type { AxiParentMessage } from "./protocol";
import { runCommands } from "./runCommands";

vi.mock("../platform", async (original) => {
  const real = await original<typeof import("../platform")>();
  return { ...real, hostPlatform: vi.fn(real.hostPlatform) };
});

// #3556: on Windows a run's declaration is committed memory, since the memory ceiling refuses by
// it, so the command says so and the run's end line gives the figure to declare next time.
// Fixture: the reproduction's refused run, which declared 640 MiB and had 5,206 MiB committed.
const MIB = 1024 ** 2;
const refused = {
  id: "6f1c1d4e-9a8b-4c3d-8e7f-1a2b3c4d5e6f",
  demand: { cpu: 0.4, memoryBytes: 640 * MIB },
  peakBytes: 5206 * MIB,
  peakCommitted: true as const,
  readings: 0,
  ended: true,
};

describe("a run's end line on Windows", () => {
  it("gives the committed peak, also of a run that ended before any reading", () => {
    expect(peakLine(refused)).toBe(
      "peak memory 5206 MiB committed of 640 MiB declared (the most the run's processes had committed together, touched or not and any refused request included, which Windows counts against the memory ceiling; declare more than this for the same work, and more still if Windows refused it memory; work that needs more than the whole memory ceiling must use less)",
    );
  });
});

describe("the load command's help", () => {
  const { argv, exitCode } = process;
  afterEach(() => {
    process.argv = argv;
    process.exitCode = exitCode;
  });

  /** What the command prints in a shell working in `cwd`, through the thread the app runs commands in. */
  const printed = (args: string[], cwd: string) =>
    new Promise<string>((resolve) => {
      process.argv = [...argv];
      let tell: (message: AxiParentMessage) => void = () => {};
      runCommands({
        listen: (listener) => {
          tell = listener;
        },
        send: (message) => {
          if (message.type === "done") resolve(message.stdout);
          else
            tell({
              type: "result",
              run: message.run,
              id: message.id,
              reply: { kind: "answer", answer: { data: { runs: [] } } },
            } as never);
        },
      });
      tell({
        type: "run",
        run: 1,
        tool: "infinitary-load-axi",
        argv: args,
        bin: "infinitary-load-axi",
        cwd,
        version: "9.9.9-test",
      });
    });

  it.each([
    ["win32", "C:\\work\\shop", true],
    ["darwin", "/Users/sam/shop", false],
    ["linux", "/home/sam/shop", false],
  ] as const)(
    "on %s, in --help and the bare listing, says committed memory only on Windows",
    async (platform, cwd, says) => {
      vi.mocked(hostPlatform).mockReturnValue(platform);
      for (const args of [["--help"], []]) {
        const text = await printed(args, cwd);
        expect(text).toContain("--memory-mib <number>");
        expect(
          text.includes("On this Windows computer --memory-mib declares committed memory"),
        ).toBe(says);
      }
    },
  );
});
