import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { projectBase } from "./projectBase";

// docs/worker-environments.md, "What it is made from": of the images a project names for a
// virtual machine, "only an image a registry serves is taken, never a machine on the person's Mac".

/** A project whose devcontainer.json names this image for its Linux virtual machine. */
function naming(image: unknown): string {
  const cwd = scratchDir("project-base-");
  mkdirSync(join(cwd, ".devcontainer"));
  writeFileSync(
    join(cwd, ".devcontainer/devcontainer.json"),
    JSON.stringify({ customizations: { infinitary: { tart: { linux: image } } } }),
  );
  return cwd;
}

describe("the image a project names for its virtual machine", () => {
  it.each([
    "ghcr.io/cirruslabs/ubuntu:24.04",
    "ghcr.io/cirruslabs/macos-tahoe-xcode",
    "registry.example.com:5000/team_one/base.image:v1.2-rc_3",
    `ghcr.io/cirruslabs/ubuntu@sha256:${"0a".repeat(32)}`,
  ])("takes %s, which a registry serves", async (image) => {
    expect((await projectBase(naming(image), "tart-linux")).base).toEqual({ vmImage: image });
  });

  it.each([
    "infinitary-lane",
    "ubuntu-24.04/.",
    "macos-15.2/../another-machine",
    "ghcr.io/cirruslabs/../../another-machine",
    "ghcr.io/./another-machine",
    "ghcr.io//another-machine",
    "ghcr.io/cirruslabs/ubuntu:24.04/../another-machine",
    "ghcr.io/cirruslabs/ubuntu:..",
    "ghcr.io/cirruslabs/ubuntu:24.04@sha256:abc",
    "../another-machine",
    "/Users/person/.tart/vms/another-machine",
    "ghcr.io/cirruslabs/ubuntu\n",
    7,
  ])("refuses %j, which Tart would open as a machine on this Mac or cannot read", async (image) => {
    await expect(projectBase(naming(image), "tart-linux")).rejects.toThrow(
      "is not an image a registry serves",
    );
  });
});
