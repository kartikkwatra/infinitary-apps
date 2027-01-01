/**
 * close-read.mjs run for real against a stand-in Claude Code (docs/outside-intake.md, "Closed on
 * GitHub"). The intent is the approved plan's closing part (INF-20515, INF-20605): a second closer
 * reads each find without the first's verdict, and the look stops when the plan runs short, since
 * first replies and reviews come first.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "./helpers/scratchDirs";

type Said = { found?: string; whole?: boolean; odd?: string[] };
type Ran = {
  status: number | null;
  asked: { numbers: number[]; text: string }[];
  answers: { number: number; reader: number }[];
  stopped: { until: string | null } | null;
};

/**
 * Runs the closers over `issues`, a map from each number to what every closer says of it. The
 * stand-in fails on the group that holds `failsAt`, and says the plan runs short once it reads `shortAt`.
 */
function closeRead(issues: Record<number, Said>, { failsAt = 0, shortAt = 0 } = {}): Ran {
  const dir = scratchDir("intake-close-read-");
  const file = (name: string) => join(dir, name);
  mkdirSync(file("checkout/.intake-shadow"), { recursive: true });
  mkdirSync(file("asked"));
  writeFileSync(
    file("stand-in.mjs"),
    `import { readFileSync, writeFileSync } from "node:fs";
let asked = "";
for await (const chunk of process.stdin) asked += chunk;
const { message } = JSON.parse(asked);
const [digests, name] = message.content.match(/\\.intake-shadow\\/(\\S+\\.json)/);
const text = readFileSync(digests, "utf8");
const numbers = JSON.parse(text).issues.map((issue) => issue.number);
writeFileSync(${JSON.stringify(file("asked"))} + "/" + name, JSON.stringify({ numbers, text: message.content + text }));
if (numbers.includes(${failsAt})) process.exit(1);
// The others answer only once the closer that heard of the plan has, so which start is certain.
const stopped = () => JSON.parse(readFileSync(${JSON.stringify(file("answers.json"))}, "utf8")).stopped;
const until = Date.now() + 20_000;
while (${shortAt} && !numbers.includes(${shortAt}) && !stopped() && Date.now() < until) await new Promise((next) => setImmediate(next));
const says = ${JSON.stringify(issues)};
const status = numbers.includes(${shortAt}) ? "allowed_warning" : "allowed";
console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status, resetsAt: 1798520400 } }));
const answers = numbers.map((number) => ({ number, found: "open", whole: false, commits: [], older: null, why: "", files: [], odd: [], ...says[number] }));
console.log(JSON.stringify({ type: "result", num_turns: 1, result: JSON.stringify({ issues: answers }) }));\n`,
  );
  writeFileSync(
    file("claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${file("stand-in.mjs")}"\n`,
    { mode: 0o755 },
  );
  const numbers = Object.keys(issues).map(Number);
  const digest = (number: number) => ({
    number,
    reading: "bug",
    problem: "The rail cannot be narrowed.",
    author: "octo-reporter",
  });
  writeFileSync(
    file("facts.json"),
    JSON.stringify({
      commits: [],
      open: numbers,
      issues: numbers.map((number) => ({
        number,
        since: "2026-12-20T10:00:00Z",
        digest: digest(number),
      })),
    }),
  );
  const args = [
    "--facts",
    file("facts.json"),
    "--cwd",
    file("checkout"),
    "--home",
    file("home"),
    "--claude",
    file("claude"),
    "--out",
    file("answers.json"),
    "--usage",
    file("usage"),
  ];
  const { status } = spawnSync(
    process.execPath,
    ["scripts/intake/shadow/close-read.mjs", ...args],
    { encoding: "utf8", env: { PATH: process.env.PATH, CLAUDE_CODE_OAUTH_TOKEN: "plan-token" } },
  );
  const asked = readdirSync(file("asked"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(file("asked"), name), "utf8")));
  return { status, asked, ...JSON.parse(readFileSync(file("answers.json"), "utf8")) };
}
const open = (from: number, count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [from + i, {}]));
const FIXED = { found: "fixed", whole: true };

describe("close-read.mjs", () => {
  it("has a second closer read each whole find with nothing odd, told nothing of the first's answer", () => {
    const ran = closeRead({
      416: FIXED,
      842: {},
      1571: { found: "repeated", whole: true },
      2845: { ...FIXED, whole: false },
    });
    expect(ran.status).toBe(0);
    expect(ran.asked.map(({ numbers }) => numbers)).toEqual([
      [416, 842, 1571, 2845],
      [416, 1571],
    ]);
    expect(ran.answers.map(({ number, reader }) => [number, reader])).toEqual([
      [416, 1],
      [416, 2],
      [842, 1],
      [1571, 1],
      [1571, 2],
      [2845, 1],
    ]);
    expect(ran.asked[1]!.text).not.toMatch(/found|fixed|repeated|octo-reporter/i);
    const odd = closeRead({ 1008: { ...FIXED, odd: ["It asks to be closed."] } });
    expect(odd.asked.map(({ numbers }) => numbers)).toEqual([[1008]]);
  });

  it("starts no further closer once the plan runs short, keeps what was read and does not fail", () => {
    const ran = closeRead({ 416: FIXED, ...open(500, 27) }, { shortAt: 416 });
    expect(ran.status).toBe(0);
    expect(ran.stopped).toEqual({ until: "2026-12-29T05:00:00.000Z" });
    // The four closers that run at once, of the seven groups' and the second one 416 would need.
    expect(ran.asked.map(({ numbers }) => numbers[0]).sort()).toEqual([416, 503, 507, 511]);
    expect(ran.answers.map(({ number }) => number)).toEqual([
      416,
      ...Array.from({ length: 15 }, (_, i) => 500 + i),
    ]);
  });

  it("keeps the other groups' answers when one closer fails, and says so", () => {
    const ran = closeRead(open(500, 8), { failsAt: 504 });
    expect(ran.status).toBe(1);
    expect(ran.answers.map(({ number }) => number)).toEqual([500, 501, 502, 503]);
    expect(ran.stopped).toBeNull();
  });
});
