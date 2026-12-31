import { spawn } from "node:child_process";
import type { HostChildProcess, HostChildSpawner } from "../host";
import { hostEnv } from "../hostEnv";
import { loadBinProgram } from "../loadBin";

export const GRAPHICS_USE_PROGRAM = "infinitary-graphics-use";

/**
 * The small Mac program that reads the graphics chip (scripts/graphics-use.c),
 * which holds under a tenth of what a helper of the app's own does. Each
 * message asks it for one reading, a `GraphicsAnswer`.
 */
export function macGraphics(app: Parameters<typeof loadBinProgram>[0]): HostChildSpawner {
  return graphicsProgram(loadBinProgram(app, GRAPHICS_USE_PROGRAM));
}

export function graphicsProgram(program: string): HostChildSpawner {
  return {
    spawn: (): HostChildProcess => {
      const child = spawn(program, [], { env: hostEnv(), stdio: ["pipe", "pipe", "ignore"] });
      let ended = false;
      const exitListeners: ((code: number | null) => void)[] = [];
      const end = (code: number | null) => {
        if (ended) return;
        ended = true;
        for (const listener of exitListeners) listener(code);
      };
      // A program that cannot start says so here and never exits.
      child.once("error", () => end(null));
      child.once("exit", end);
      // Node leaves the streams out when it has no file handle left for them.
      // A write to a program that just ended: its exit says so.
      child.stdin?.on("error", () => {});
      child.unref();
      for (const stream of [child.stdin, child.stdout])
        (stream as unknown as { unref: () => void } | undefined)?.unref();
      return {
        pid: child.pid,
        postMessage: () => {
          if (!ended) child.stdin?.write("\n");
        },
        onMessage: (listener) => {
          let open = "";
          let garbled = false;
          child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
            // What the program wrote before it was killed is still read from the pipe.
            if (garbled) return;
            const lines = (open + chunk).split("\n");
            open = lines.pop() ?? "";
            for (const line of lines) {
              let answer: unknown;
              try {
                answer = JSON.parse(line);
              } catch {
                // A garbled answer is a fault of the program's, never of the app's.
                garbled = true;
                child.kill("SIGKILL");
                return;
              }
              listener(answer);
            }
          });
        },
        onExit: (listener) => {
          exitListeners.push(listener);
        },
        // It holds nothing to put away, and one stuck in a read hears only this.
        kill: () => {
          if (!ended) child.kill("SIGKILL");
        },
      };
    },
  };
}
