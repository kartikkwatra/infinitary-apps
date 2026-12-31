import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PersonalCopy, type PersonalKeep } from "@core/helper/personalCopy";
import { removeAll } from "@core/removeWhole";
import { finishReset, RESET_FINISH_SEAMS } from "@core/reset/finish";
import { askedResetMark, writeResetMark } from "@core/reset/mark";
import { personalFingerprint } from "@core/session/personalSet";

/**
 * The app's own deletes over junctions, run inside its Electron by
 * `src/core/removeWhole.windows.integration.test.ts`, which holds what each
 * must answer: `<what> <empty folder>`, the answer as JSON on standard output.
 */

const [what = "", root = ""] = process.argv.slice(2);

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? filesIn(join(dir, entry.name)).map((name) => `${entry.name}/${name}`)
        : [entry.name],
    )
    .sort();
}

function project(at: string): string {
  mkdirSync(join(at, ".git"), { recursive: true });
  mkdirSync(join(at, "src"));
  writeFileSync(join(at, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(at, "notes.txt"), "not committed yet\n");
  writeFileSync(join(at, "src", "work.txt"), "mine\n");
  return at;
}

async function reset() {
  const adopted = project(join(root, "my-project"));
  const linkedInOlder = project(join(root, "my-other-project"));
  const dataDir = join(root, "Infinitary");
  const older = join(root, "Infinitary older copy");
  for (const [dir, target] of [
    [dataDir, adopted],
    [older, linkedInOlder],
  ] as const) {
    mkdirSync(join(dir, "fleet"), { recursive: true });
    writeFileSync(join(dir, "saved.txt"), "saved\n");
    symlinkSync(target, join(dir, "fleet", "linked"), "junction");
  }
  writeResetMark(dataDir, askedResetMark([]));
  const finish = await finishReset(dataDir, { ...RESET_FINISH_SEAMS, olderCopies: () => [older] });
  return {
    finish: finish.kind,
    left: readdirSync(root).sort(),
    adopted: filesIn(adopted),
    linkedInOlder: filesIn(linkedInOlder),
  };
}

function set(rule: string): PersonalKeep {
  const files = [
    { path: "AGENTS.md", data: Buffer.from(rule), exec: false },
    { path: ".claude/skills/rivets/SKILL.md", data: Buffer.from("Rivets.\n"), exec: false },
  ];
  return {
    version: personalFingerprint(files),
    since: 1,
    files: files.map(({ path, data }) => ({ path, data: data.toString("base64") })),
  };
}

/** What the computer keeps after a send, or why the send failed. */
function kept(copy: PersonalCopy, sent: PersonalKeep) {
  try {
    copy.keep(sent);
  } catch (error) {
    return { failed: (error as NodeJS.ErrnoException).code ?? String(error) };
  }
  return {
    held: copy.held()?.version === sent.version,
    files: filesIn(copy.root()),
    rule: existsSync(join(copy.root(), "AGENTS.md"))
      ? readFileSync(join(copy.root(), "AGENTS.md"), "utf8")
      : null,
    // Beside `current`, the version's folder and its record.
    leftOver: readdirSync(root).length - 3,
  };
}

function personalChanges() {
  const copy = new PersonalCopy(root);
  return ["one", "two", "three"].map((rule) => kept(copy, set(rule)));
}

/** As failed sends of the released app left it: the arriving set written whole, and links to it and to the kept one. */
function personalLeftOvers() {
  const copy = new PersonalCopy(root);
  const [first, second] = [set("one"), set("two")];
  copy.keep(second);
  const link = copy.root();
  unlinkSync(link);
  copy.keep(first);
  const arriving = join(root, `v-${second.version}`);
  if (!existsSync(arriving)) {
    mkdirSync(join(arriving, ".claude", "skills", "rivets"), { recursive: true });
    for (const file of second.files)
      writeFileSync(join(arriving, file.path), Buffer.from(file.data, "base64"));
  }
  symlinkSync(arriving, join(root, ".current-a"), "junction");
  symlinkSync(arriving, join(root, ".current-b"), "junction");
  symlinkSync(join(root, `v-${first.version}`), join(root, ".current-c"), "junction");
  return [kept(copy, second), kept(copy, set("three"))];
}

/** Every place a link can sit, down to three folders deep, with every kind of target, alone, beside files and beside read-only ones. */
function everyLink() {
  const wrong: string[] = [];
  let cases = 0;
  for (const depth of [0, 1, 2, 3])
    for (const target of ["outside", "sibling", "own-parent", "through-a-link", "gone"])
      for (const beside of ["alone", "beside files", "beside read-only files"]) {
        const at = join(root, `case-${cases++}`);
        const outside = project(join(at, "outside"));
        const tree = join(at, "tree");
        const holder = join(tree, ...["a", "b", "c"].slice(0, Math.max(0, depth - 1)));
        const link = depth === 0 ? tree : join(holder, "link");
        if (depth > 0) mkdirSync(holder, { recursive: true });
        if (depth > 0 && beside !== "alone") {
          project(join(holder, "z-own"));
          writeFileSync(join(holder, "a-own.txt"), "own\n");
        }
        const shared = join(outside, "notes.txt");
        if (beside === "beside read-only files") {
          chmodSync(shared, 0o444);
          if (depth > 0) {
            chmodSync(join(holder, "a-own.txt"), 0o444);
            chmodSync(join(holder, "z-own", "src", "work.txt"), 0o444);
            linkSync(shared, join(holder, "z-own", "shared.txt"));
          }
        }
        const sharedMode = statSync(shared).mode;
        const second = join(at, "second-link");
        symlinkSync(outside, second, "junction");
        const sibling = join(depth === 0 ? at : holder, "sibling");
        mkdirSync(sibling);
        writeFileSync(join(sibling, "s.txt"), "s\n");
        const gone = join(at, "gone");
        mkdirSync(gone);
        symlinkSync(
          {
            outside,
            sibling,
            "own-parent": depth === 0 ? at : holder,
            "through-a-link": second,
            gone,
          }[target] as string,
          link,
          "junction",
        );
        rmdirSync(gone);
        const name = `${depth} deep to ${target}, ${beside}`;
        if (!removeAll(tree)) wrong.push(`${name}: not removed`);
        else if (readdirSync(at).includes("tree")) wrong.push(`${name}: still there`);
        if (filesIn(outside).length !== 3) wrong.push(`${name}: emptied the folder outside`);
        else if (statSync(shared).mode !== sharedMode)
          wrong.push(`${name}: changed a file outside that shares its data`);
        if (depth === 0 && filesIn(sibling).length !== 1)
          wrong.push(`${name}: emptied the folder beside it`);
        if (!readdirSync(at).includes("second-link")) wrong.push(`${name}: took the other link`);
      }
  return { cases, wrong };
}

const answers: Record<string, () => unknown> = {
  reset,
  "personal-changes": personalChanges,
  "personal-left-overs": personalLeftOvers,
  "every-link": everyLink,
};
process.stdout.write(
  JSON.stringify({ electron: process.versions.electron, answer: await answers[what]?.() }),
);
