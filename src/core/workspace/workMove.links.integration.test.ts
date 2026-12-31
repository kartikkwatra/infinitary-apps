import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { git } from "./git";
import { packWork, unpackWork } from "./workMove";

/**
 * Issue #3566: a task moved to a standard Windows user without Developer
 * Mode stopped with EPERM at the first link its files held, so no Claude
 * task could reach that user (docs/helper/moved-links.md).
 * Windows' refusal is stood in for here, as that user met it on Windows
 * Server 2025: every link type but a junction, whatever it leads to. Git's
 * own part is real: such a user's repository has `core.symlinks` false.
 */

// Integration budget (docs/test-cohorts.md): real git, the slowest test under 1 s on a hosted Linux machine.
vi.setConfig({ testTimeout: 10_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const user = vi.hoisted(() => ({ standardWindows: false }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    symlink: async (target: string, path: string, type?: "dir" | "file" | "junction") => {
      if (!user.standardWindows) return real.symlink(target, path, type);
      if (type !== "junction")
        throw Object.assign(
          new Error(`EPERM: operation not permitted, symlink '${target}' -> '${path}'`),
          { code: "EPERM" },
        );
      return real.symlink(resolve(dirname(path), target), path);
    },
  };
});

vi.mock("../platform", async (importOriginal) => {
  const real = await importOriginal<typeof import("../platform")>();
  return {
    ...real,
    hostPlatformProfile: () => ({
      ...real.hostPlatformProfile(),
      ...(user.standardWindows ? { windows: true } : {}),
    }),
    folderLinkType: () => (user.standardWindows ? "junction" : real.folderLinkType()),
  };
});

afterEach(() => {
  user.standardWindows = false;
});

const author = ["-c", "user.name=T", "-c", "user.email=t@l"];
const BRANCH = "inf/footer";

async function taskHere() {
  const root = scratchDir("infinitary-move-links-");
  const cwd = join(root, "here");
  await git(root, ["init", "--quiet", `--initial-branch=${BRANCH}`, cwd]);
  mkdirSync(join(cwd, "site"));
  writeFileSync(join(cwd, "README.md"), "# Website\n");
  writeFileSync(join(cwd, "site", "footer.html"), "<footer>blue</footer>\n");
  writeFileSync(join(cwd, ".gitignore"), "local/\n");
  await git(cwd, ["add", "."]);
  await git(cwd, [...author, "commit", "--quiet", "-m", "chore: start the website"]);
  const folders = { evidence: join(root, "evidence"), sessions: join(root, "sessions") };
  for (const folder of Object.values(folders)) mkdirSync(folder);
  writeFileSync(join(folders.sessions, "s1.jsonl"), '{"type":"message"}\n');
  return { root, cwd, folders };
}

/** The same commit checked out for a user who may, or may not, make links. */
async function computer(root: string, from: string, name: string, links: boolean) {
  const cwd = join(root, name);
  await git(root, ["clone", "--quiet", "-c", `core.symlinks=${links}`, from, cwd]);
  return {
    cwd,
    folders: { evidence: join(root, `${name}-evidence`), sessions: join(root, `${name}-sessions`) },
  };
}

function stageSkill(sessions: string, ...top: string[]) {
  const skills = join(sessions, ...top, "skills");
  mkdirSync(skills, { recursive: true });
  symlinkSync("/home/someone/website/.claude/skills/footer", join(skills, "footer"));
}

/** Every path git's whole working tree holds, with its mode and content. */
async function workTree(cwd: string): Promise<string> {
  await git(cwd, ["add", "--all"]);
  return git(cwd, ["ls-tree", "-r", await git(cwd, ["write-tree"])]);
}

describe("moving a task's links to a Windows user who may not make any (#3566)", () => {
  it("leaves the staged skills behind, in a folder per session or shared as earlier versions did", async () => {
    const here = await taskHere();
    stageSkill(here.folders.sessions, "staged", "session-1", "project-skills");
    stageSkill(here.folders.sessions, "runbook-skills");
    const pack = join(here.root, "move.pack");
    const { manifest } = await packWork(here.cwd, BRANCH, here.folders, pack);

    expect(manifest.entries.map((entry) => entry.path)).toEqual(["s1.jsonl"]);
  });

  it("takes a pack from an older version, whose staged skills are links to the other computer", async () => {
    const here = await taskHere();
    const pack = join(here.root, "move.pack");
    // An older version packed them: the same pack, its manifest line naming the link as it did.
    await packWork(here.cwd, BRANCH, here.folders, pack);
    const [line = "", ...rest] = readFileSync(pack, "utf8").split("\n");
    const manifest = JSON.parse(line);
    manifest.entries.unshift({
      area: "sessions",
      path: "staged/session-1/project-skills/skills/footer",
      mode: 0o777,
      link: "/home/someone/website/.claude/skills/footer",
      size: 0,
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    });
    writeFileSync(pack, [JSON.stringify(manifest), ...rest].join("\n"));

    const there = await computer(here.root, here.cwd, "there", false);
    user.standardWindows = true;
    await unpackWork(there.cwd, pack, there.folders);

    expect(readdirSync(there.folders.sessions)).toEqual(["s1.jsonl"]);
  });

  it("makes a link to a folder a junction, and any other link the small file git writes for one", async () => {
    const here = await taskHere();
    mkdirSync(join(here.folders.evidence, "shots"));
    writeFileSync(join(here.folders.evidence, "shots", "after.png"), "png");
    symlinkSync("shots", join(here.folders.evidence, "latest"));
    symlinkSync("shots/after.png", join(here.folders.evidence, "after.png"));
    const pack = join(here.root, "move.pack");
    await packWork(here.cwd, BRANCH, here.folders, pack);

    const there = await computer(here.root, here.cwd, "there", false);
    user.standardWindows = true;
    await unpackWork(there.cwd, pack, there.folders);

    const evidence = there.folders.evidence;
    expect(readlinkSync(join(evidence, "latest"))).toBe(join(evidence, "shots"));
    expect(readFileSync(join(evidence, "after.png"), "utf8")).toBe("shots/after.png");
  });

  /**
   * The rule: git reads the project's files the same after a move, and again
   * after a move back, whether or not the user there may make links. Every
   * case is an uncommitted link at the project's top or in a folder, to each
   * kind of target, on both kinds of user.
   */
  it.each([
    { may: "may make links", links: true },
    { may: "may not make links", links: false },
  ])(
    "carries every uncommitted link there and back when the user there $may",
    async ({ links }) => {
      const here = await taskHere();
      mkdirSync(join(here.cwd, "drafts"));
      writeFileSync(join(here.cwd, "notes.txt"), "still thinking\n");
      const targets = {
        "a tracked file": "README.md",
        "an untracked file": "notes.txt",
        "a folder": "site",
        "a missing file": "gone.md",
        "another link": "to a tracked file",
        "an absolute path": "/home/someone/shared.md",
        "names with spaces, commas and accents": "pié, de página.md",
      };
      for (const [kind, target] of Object.entries(targets)) {
        symlinkSync(target, join(here.cwd, `to ${kind}`));
        const above = target.startsWith("/") ? target : `../${target}`;
        symlinkSync(above, join(here.cwd, "drafts", `to ${kind}`));
      }
      const pack = join(here.root, "out.pack");
      const { manifest } = await packWork(here.cwd, BRANCH, {}, pack);
      const there = await computer(here.root, here.cwd, "there", links);
      user.standardWindows = !links;
      await unpackWork(there.cwd, pack, {});
      // Again, as after an answer that was lost.
      await unpackWork(there.cwd, pack, {});

      const returning = join(here.root, "back.pack");
      await packWork(there.cwd, BRANCH, {}, returning);
      user.standardWindows = false;
      const back = await computer(here.root, here.cwd, "back", true);
      await unpackWork(back.cwd, returning, {});

      expect(manifest.entries.filter((entry) => entry.link !== undefined)).toHaveLength(14);
      for (const [kind, target] of Object.entries(targets))
        expect(readlinkSync(join(back.cwd, `to ${kind}`))).toBe(target);
      const left = await workTree(here.cwd);
      expect(left.match(/^120000 /gm)).toHaveLength(14);
      expect(await workTree(there.cwd)).toBe(left);
      expect(await workTree(back.cwd)).toBe(left);
    },
  );

  it("carries links git ignores and the move names, without staging them", async () => {
    const here = await taskHere();
    mkdirSync(join(here.cwd, "local"));
    symlinkSync("../README.md", join(here.cwd, "local", "about.md"));
    symlinkSync("../site", join(here.cwd, "local", "site"));
    const pack = join(here.root, "move.pack");
    await packWork(here.cwd, BRANCH, {}, pack, ["local"]);
    const there = await computer(here.root, here.cwd, "there", false);
    user.standardWindows = true;
    await unpackWork(there.cwd, pack, {});

    expect(readFileSync(join(there.cwd, "local", "about.md"), "utf8")).toBe("../README.md");
    expect(existsSync(join(there.cwd, "local", "site", "footer.html"))).toBe(true);
    expect(lstatSync(join(there.cwd, "local", "site")).isSymbolicLink()).toBe(true);
    expect(await git(there.cwd, ["status", "--porcelain"])).toBe("");
  });
});
