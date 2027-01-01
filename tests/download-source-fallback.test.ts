import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PublishedBuilds } from "../src/core/devices/publishedBuilds";
import { BUILDS_URL } from "../src/core/update/releaseBuilds";
import { publicBuildsUrl, releaseSource } from "../src/core/update/releaseSource";
import { buildDownloadUrl, buildUpdateTarget } from "../src/core/update/updateChannels";
import { createUpdateChecker } from "../src/core/update/updateChecker";
import { scratchDir } from "./helpers/scratchDirs";

// INF-1613's approved Homebrew/Linux-only unblock must work even before the R2 domain exists.
const version = "0.6.0";
const sha256 = createHash("sha256")
  .update(readFileSync(new URL("../packaging/build/icon.png", import.meta.url)))
  .digest("hex");
const target = buildUpdateTarget({
  version,
  assetName: `Infinitary-${version}-universal.zip`,
  sha256,
  sourceCommit: "affbc83e0b6ed93d40ca01e6d287823df02e7d39",
});
const download = {
  url: buildDownloadUrl(version, `infinitary-${version}-linux-amd64.deb`),
  sha256,
};
const builds = {
  schemaVersion: 1,
  channels: {
    stable: {
      version,
      releaseUrl: target.releaseUrl,
      sourceCommit: target.sourceCommit,
      systems: { linux: { x64: { deb: download } } },
    },
  },
};

function fixture() {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    if (url.startsWith(releaseSource.downloadBase))
      throw new TypeError("DNS name is not yet configured");
    if (url === BUILDS_URL) return Response.json(builds);
    throw new Error(`Unexpected request ${url}`);
  };
  return { requests, fetchImpl };
}

// The approved plan "app updates on networks that reach Cloudflare badly":
// this computer's own download of a build for another computer's system goes
// on from GitHub's copy, checked against the checksum our host published.
describe("another system's build when our download host fails", () => {
  const bytes = readFileSync(new URL("../packaging/build/icon.png", import.meta.url));
  const name = `Infinitary-${version}-windows-x64.zip`;
  const host = `https://downloads.getinfinitary.com/releases/v${version}/${name}`;
  const github = `https://github.com/infinitary-labs/infinitary-apps/releases/download/v${version}/${name}`;
  const windows = { system: "windows", chip: "x64", kind: "zip" } as const;

  function getting(fromGitHub: Buffer) {
    const dir = join(scratchDir("infinitary-source-github-"), "builds");
    const asked: string[] = [];
    const published = new PublishedBuilds({
      version,
      dir,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === `${host}.sha256`) return new Response(`${sha256}  ${name}\n`);
        if (url === host || url === github) asked.push(url);
        if (url === host) return new Response("unavailable", { status: 503 });
        if (url === github) return new Response(new Uint8Array(fromGitHub));
        return new Response(null, { status: 404 });
      },
    });
    return { asked, dir, build: published.get(windows) };
  }

  it("keeps GitHub's copy when it matches", async () => {
    const { asked, build } = getting(bytes);
    const kept = await build;
    expect(kept.sha256).toBe(sha256);
    expect(readFileSync(kept.path).equals(bytes)).toBe(true);
    expect(asked).toEqual([host, github]);
  });

  it("keeps nothing of a copy that does not", async () => {
    const altered = Buffer.from(bytes);
    altered[100] = (altered[100] ?? 0) ^ 1;
    const { dir, build } = getting(altered);
    await expect(build).rejects.toMatchObject({ reason: "mismatch" });
    const folder = join(dir, version, "windows-x64");
    expect(existsSync(join(folder, "Infinitary.zip"))).toBe(false);
    expect(existsSync(join(folder, "Infinitary.zip.part"))).toBe(false);
  });
});

describe("pre-storage download fallback", () => {
  it("offers the existing tap's Linux package when the new domain cannot resolve", async () => {
    const f = fixture();
    const checker = createUpdateChecker({
      currentVersion: "0.5.0",
      channel: () => "stable",
      linux: { chip: "x64", package: "deb" },
      fetchImpl: f.fetchImpl,
      openExternal: () => {},
    });
    expect(await checker.getStatus()).toMatchObject({
      latestVersion: version,
      updateAvailable: true,
      releaseUrl: target.releaseUrl,
    });
    expect(f.requests).toEqual([publicBuildsUrl, BUILDS_URL]);
  });

  it("resolves the exact paired-computer package through the tap without trusting an absent host", async () => {
    const f = fixture();
    const published = new PublishedBuilds({
      version,
      dir: join(scratchDir("infinitary-source-fallback-"), "builds"),
      fetchImpl: f.fetchImpl,
    });
    expect(await published.downloadFor({ system: "linux", chip: "x64", kind: "deb" })).toEqual(
      download,
    );
    expect(f.requests.at(-1)).toBe(BUILDS_URL);
  });

  it("does not reinterpret a deliberately supplied source as permission to fall back", async () => {
    const f = fixture();
    const published = new PublishedBuilds({
      version,
      dir: join(scratchDir("infinitary-source-explicit-"), "builds"),
      fetchImpl: f.fetchImpl,
      buildsUrl: publicBuildsUrl,
    });
    await expect(
      published.downloadFor({ system: "linux", chip: "x64", kind: "deb" }),
    ).rejects.toThrow("could not be reached");
    expect(f.requests).toEqual([publicBuildsUrl]);
  });
});
