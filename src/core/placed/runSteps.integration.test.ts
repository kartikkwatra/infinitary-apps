import { execFile } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";

vi.setConfig({ testTimeout: 10_000 });

// The stated intent: the app is told step names only, never a command's text.
// The real wrapper asks a launcher stand-in, which records the claim's words and
// refuses it, so no program starts.
function wrapper(): { claimed: (words: string[]) => Promise<string[]> } {
  const dir = scratchDir("infinitary-load-steps-");
  const bin = join(dir, "axi-bin");
  mkdirSync(bin);
  cpSync(
    resolve(__dirname, "../../../resources/axi-bin/infinitary-load-run"),
    join(bin, "infinitary-load-run"),
  );
  writeFileSync(
    join(bin, "infinitary-load-axi"),
    `#!/bin/sh\ncase $1 in claim) printf '%s\\n' "$@" > "$CLAIM"; exit 1 ;; esac\n`,
    { mode: 0o755 },
  );
  let calls = 0;
  return {
    claimed: async (words) => {
      const file = join(dir, `claim-${calls++}`);
      const args = ["run", "--processors", "1", "--memory-mib", "64", "--", ...words];
      await promisify(execFile)("bash", [join(bin, "infinitary-load-run"), ...args], {
        cwd: dir,
        env: hostEnv({ INFINITARY_LOAD_HOLD: "", CLAIM: file }),
      }).catch(() => {});
      return readFileSync(file, "utf8").split("\n");
    },
  };
}

const sent = (claim: string[]) => {
  const at = claim.indexOf("--steps");
  return at < 0 ? [] : claim[at + 1]!.split(",");
};

describe.runIf(process.platform !== "win32")("the run wrapper's step names", () => {
  it("names the checks, tests, build steps and scripts a command runs", async () => {
    const { claimed } = wrapper();
    const gradle =
      'cd apps/android && ./gradlew :app:testDebugUnitTest --tests "com.example.LoginTest" assembleDebug';
    expect(sent(await claimed(["bash", "-c", gradle]))).toEqual([
      "gradlew",
      ":app:testDebugUnitTest",
      "com.example.LoginTest",
      "assembleDebug",
    ]);
    expect(sent(await claimed(["scripts/emulator-check.sh", "--full"]))).toEqual([
      "emulator-check",
    ]);
    expect(sent(await claimed(["pnpm", "test:unit", "--", "src/a.test.ts"]))).toEqual([
      "pnpm",
      "test:unit",
    ]);
  });

  it("sends no other word of a command (200 commands, seed 20261227)", async () => {
    let state = 20261227;
    const next = (below: number) => {
      state = (state * 48271) % 2147483647;
      return state % below;
    };
    const letters = "abcdfghjmnqrvwxzABCDFGHJMNQRVWXZ0123456789";
    const random = () =>
      Array.from({ length: 6 + next(20) }, () => letters[next(letters.length)]).join("");
    // Where a private word can sit: alone, as a value, in an address, a path,
    // an assignment, a header, a quoted script or prose.
    const places: ((word: string) => string[])[] = [
      (w) => [w],
      (w) => ["--password", `test-${w}`],
      (w) => ["--token", `build-${w}`],
      (w) => [`API_KEY=${w}`],
      (w) => [`--out=${w}`],
      (w) => [`https://${w}@example.com/build/${w}`],
      (w) => [`/home/${w}/check/${w}`],
      (w) => [`${w}@test.example:22`],
      (w) => [`-H`, `Authorization: Bearer ${w}`],
      (w) => ["bash", "-c", `echo '${w} ${w}' | TEST_${w}=${w} grep "${w}"`],
      (w) => [`fix the ${w} test`],
    ];
    const planted = ["typecheck", "vitest", "lintDebug", "desktop-build", "test:unit"];
    const { claimed } = wrapper();
    await Promise.all(
      Array.from({ length: 200 }, async () => {
        const secrets = [random(), random(), random()];
        const step = planted[next(planted.length)]!;
        const words = ["true", ...secrets.flatMap((w) => places[next(places.length)]!(w)), step];
        const claim = await claimed(words);
        // `fix the … test` holds the step name "test", which is one.
        expect(sent(claim).filter((name) => name !== "test")).toEqual([step]);
        for (const secret of secrets) expect(claim.join("\n")).not.toContain(secret);
      }),
    );
  });
});
