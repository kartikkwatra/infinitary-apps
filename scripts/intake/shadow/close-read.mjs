/**
 * Runs the closers over a list of issues, a few groups at a time (docs/outside-intake.md, "Closed on
 * GitHub"), and writes every answer as one file. A second closer reads each issue the first found
 * fixed or repeated, and is given what the first was given, so no verdict can lead it. When Claude
 * Code says the plan runs short, or its limit stops a closer, no further group starts and what was
 * read is kept: these issues can wait, and new issues' first replies need the rest of the plan.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { INPUT_DIR } from "./agent.mjs";
import { groupDigests, ISSUES_PER_CLOSER } from "./closing-facts.mjs";

const AGENT = fileURLToPath(new URL("./agent.mjs", import.meta.url));
/** agent.mjs's exit code for a run the plan's limit stopped. */
const LIMITED = 3;
/** Closers that run at once in one checkout, each with a home and a digests file of its own. */
const AT_ONCE = 4;

/** Whether a first answer is a find that a second closer has to read. */
export const isFind = (answer) => (answer.found === "fixed" || answer.found === "repeated") && answer.whole === true && !answer.odd?.length;

const ended = (child) =>
  new Promise((done, fail) => {
    child.on("error", fail);
    child.on("close", done);
  });

async function main() {
  const { values } = parseArgs({ options: { facts: { type: "string" }, cwd: { type: "string" }, home: { type: "string" }, claude: { type: "string", default: "claude" }, out: { type: "string" }, usage: { type: "string" } } });
  if (!values.facts || !values.cwd || !values.home || !values.out || !values.usage) {
    console.error("Usage: close-read.mjs --facts F --cwd DIR --home DIR --out F --usage PREFIX [--claude PATH]");
    process.exit(2);
  }
  const cwd = resolve(values.cwd);
  const facts = JSON.parse(readFileSync(values.facts, "utf8"));
  let stopped = null;
  const answers = [];
  const failed = [];
  // Written after each closer, so a job its time cap ends keeps what was read, and moved into place whole, since that end can come mid-write.
  const keep = () => {
    writeFileSync(`${values.out}.part`, `${JSON.stringify({ answers: answers.toSorted((a, b) => a.number - b.number || a.reader - b.reader), stopped }, null, 2)}\n`);
    renameSync(`${values.out}.part`, values.out);
  };

  /** One closer's answer on each of `numbers`; empty when it gave none. */
  async function read(numbers, reader, name) {
    const home = join(resolve(values.home), name);
    mkdirSync(home, { recursive: true });
    const digests = `${INPUT_DIR}/digests-${name}.json`;
    writeFileSync(join(cwd, digests), `${JSON.stringify(groupDigests(facts, numbers), null, 2)}\n`);
    const ask = join(home, "ask.txt");
    writeFileSync(ask, `Judge each issue in ${digests}.\n`);
    const out = join(home, "answers.json");
    const usage = `${values.usage}-${name}.json`;
    const status = await ended(spawn(process.execPath, [AGENT, "--role", "closer", "--batch", numbers.join(","), "--input", ask, "--cwd", cwd, "--home", home, "--claude", values.claude, "--out", out, "--usage", usage], { stdio: "inherit" }));
    const plan = existsSync(usage) ? JSON.parse(readFileSync(usage, "utf8")).plan : null;
    if (status === LIMITED || plan?.short) stopped = { until: plan?.resetsAt ?? stopped?.until ?? null };
    if (status !== 0 && status !== LIMITED) failed.push(name);
    const { issues } = status === 0 ? JSON.parse(readFileSync(out, "utf8")) : {};
    // An issue one closer names twice is still one answer, never the second closer's.
    const given = Array.isArray(issues) ? numbers.flatMap((number) => issues.find((each) => each?.number === number) ?? []).map((answer) => ({ ...answer, reader })) : [];
    answers.push(...given);
    keep();
    return given;
  }

  const numbers = facts.issues.map((issue) => issue.number);
  const groups = Array.from({ length: Math.ceil(numbers.length / ISSUES_PER_CLOSER) }, (_, i) => ({ name: String(i + 1), numbers: numbers.slice(i * ISSUES_PER_CLOSER, (i + 1) * ISSUES_PER_CLOSER) }));
  async function work() {
    while (groups.length && !stopped) {
      const group = groups.shift();
      const finds = (await read(group.numbers, 1, `${group.name}a`)).filter(isFind);
      // A find no second closer read closes nothing, so a plan that runs short here loses only time.
      if (finds.length && !stopped) await read(finds.map((find) => find.number), 2, `${group.name}b`);
    }
  }
  keep();
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  if (stopped) console.log(`::notice::Stopped after ${answers.length} answers: the plan runs short${stopped.until ? ` until ${stopped.until}` : ""}.`);
  if (failed.length) {
    console.error(`${failed.length} closers gave no answer: ${failed.join(", ")}.`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
