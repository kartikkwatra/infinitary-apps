import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";
import { expect, it, vi } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * INF-22019: a unit test file that holds more memory than its share of GitHub's 16 GB machine is
 * found by name in its own check, before the measured times put a few such files in one group and
 * the machine is lost with no failed test. A run of the real Vitest over
 * `tests/fixtures/file-memory` shows it: one worker runs a heavy file, a light one and a heavy one,
 * each letting its memory go before it ends.
 */

// One Vitest start; docs/test-cohorts.md holds the row.
vi.setConfig({ testTimeout: 10_000 });

const repoRoot = join(__dirname, "..");
const MIB = 1024 ** 2;

it.runIf(process.platform === "linux")(
  "fails each file that held more than its share, whatever the worker held before, and no other",
  () => {
    const env = hostEnv({
      TMPDIR: scratchDir("infinitary-file-memory-tmp-"),
      INFINITARY_FILE_MEMORY_HEAVY: String(256 * MIB),
      INFINITARY_FILE_MEMORY_SHARE: String(192 * MIB),
    });
    // The fixture run is a Vitest of its own, not a worker of this one.
    delete env.VITEST;
    delete env.VITEST_POOL_ID;
    delete env.VITEST_WORKER_ID;
    delete env.INFINITARY_UNIT_TEMP_ROOT_OWNED;
    const run = spawnSync(
      process.execPath,
      [
        join(repoRoot, "node_modules", "vitest", "vitest.mjs"),
        "run",
        "--config",
        join(__dirname, "fixtures", "file-memory", "vitest.config.ts"),
      ],
      { cwd: repoRoot, env, encoding: "utf8", timeout: 60_000 },
    );
    const { testResults } = JSON.parse(run.stdout) as {
      testResults: { name: string; status: string; message: string }[];
    };
    const named = Object.fromEntries(
      testResults.map(({ name, status, message }) => [basename(name), `${status} ${message}`]),
    );
    expect(named).toEqual({
      "a-heavy.fixture.ts": expect.stringMatching(
        /^failed .*a-heavy\.fixture\.ts held 2\d\d MiB of memory at its peak, past the 192 MiB/,
      ),
      "b-light.fixture.ts": "passed ",
      "c-heavy.fixture.ts": expect.stringMatching(
        /^failed .*c-heavy\.fixture\.ts held 2\d\d MiB of memory at its peak, past the 192 MiB/,
      ),
    });
    expect(run.status).toBe(1);
  },
);
