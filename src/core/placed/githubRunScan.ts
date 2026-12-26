import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";

/**
 * The secret scan a run's files pass before any leaves this computer
 * (docs/heavy-runs.md, "Running on GitHub"): Gitleaks at a pinned version,
 * downloaded once and checked against its published SHA-256.
 */

const exec = promisify(execFile);

export const GITLEAKS_VERSION = "8.30.1";
/** From the release's own checksums file. */
const ARCHIVES: Record<string, { name: string; sha256: string }> = {
  "linux-x64": {
    name: "linux_x64",
    sha256: "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
  },
  "linux-arm64": {
    name: "linux_arm64",
    sha256: "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080",
  },
  "darwin-x64": {
    name: "darwin_x64",
    sha256: "dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709",
  },
  "darwin-arm64": {
    name: "darwin_arm64",
    sha256: "b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5",
  },
};
const LEAKS_EXIT = 3;

/** Gitleaks in `folder`, downloaded there when it is not yet. */
export async function gitleaksProgram(folder: string, get = fetch): Promise<string> {
  const archive = ARCHIVES[`${hostPlatform()}-${process.arch}`];
  if (!archive) throw new Error("Gitleaks has no release for this computer");
  const program = join(folder, `gitleaks-${GITLEAKS_VERSION}`);
  if (
    await readFile(program).then(
      () => true,
      () => false,
    )
  )
    return program;
  const url = `https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_${archive.name}.tar.gz`;
  const response = await get(url, { signal: AbortSignal.timeout(2 * 60_000) });
  if (!response.ok) throw new Error(`Gitleaks could not be downloaded (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== archive.sha256)
    throw new Error("The downloaded Gitleaks does not match its published checksum");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const work = await mkdtemp(join(folder, "unpack-"));
  try {
    await writeFile(join(work, "archive.tar.gz"), bytes);
    await exec("tar", ["-xzf", "archive.tar.gz", "gitleaks"], { cwd: work, env: hostEnv() });
    await chmod(join(work, "gitleaks"), 0o700);
    await rename(join(work, "gitleaks"), program);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return program;
}

/**
 * The first file in `files` Gitleaks finds a secret in, or none. The
 * project's own `.gitleaks.toml` and `.gitleaksignore` count.
 */
export async function scanForSecrets(program: string, files: string): Promise<string | undefined> {
  const work = await mkdtemp(join(tmpdir(), "infinitary-scan-"));
  try {
    const report = join(work, "report.json");
    const args = ["dir", ".", "--no-banner", "--redact", "--exit-code", String(LEAKS_EXIT)];
    try {
      await exec(program, [...args, "--report-format", "json", "--report-path", report], {
        cwd: files,
        env: hostEnv(),
        timeout: 5 * 60_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      return undefined;
    } catch (error) {
      if ((error as { code?: unknown }).code !== LEAKS_EXIT) throw error;
    }
    const [found] = JSON.parse(await readFile(report, "utf8")) as { File?: string }[];
    // i18n-exempt: named to the crewmate by the load command
    return found?.File ?? "a file";
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
