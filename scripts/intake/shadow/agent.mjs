/**
 * Runs one of the intake shadow's three agents with Claude Code (docs/outside-intake.md, "On
 * GitHub"): the reader with no tools, and the drafter and the checker with file reads inside the
 * checkout alone. No role has a shell, a web tool or a write tool. The answer is refused before it
 * is stored when it holds anything token-shaped, so a steered agent cannot carry the plan's
 * sign-in out through its answer.
 */

import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, parse, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { tokenShapes } from "./token-shape.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const METHOD_PATH = resolve(HERE, "../../../docs/outside-intake.md");
/** Where the workflow puts each agent's input files, inside the checkout the agent may read. */
export const INPUT_DIR = ".intake-shadow";

/**
 * Each role's model, tools and the method's sections its prompt carries. The models are the ones
 * the local steps run on: the reader and proposer on Sonnet 5.5, the send task on Opus 5.5.
 */
export const ROLES = {
  reader: {
    model: "claude-sonnet-5-5",
    tools: [],
    sections: ["The read", "What a round reads", "What is odd"],
  },
  drafter: {
    model: "claude-sonnet-5-5",
    tools: ["Read", "Glob", "Grep"],
    sections: ["What a round answers", "Reproduce first", "Measure first", "Standing answers", "What is odd"],
  },
  checker: {
    model: "claude-opus-5-5",
    tools: ["Read", "Glob", "Grep"],
    sections: ["The send task", "What is odd"],
  },
};

/** Tools that run commands, reach the network, write or start other agents; no role holds one. */
export const FORBIDDEN_TOOLS = ["Bash", "BashOutput", "KillShell", "WebFetch", "WebSearch", "Write", "Edit", "MultiEdit", "NotebookEdit", "Task", "Agent", "Skill", "SlashCommand"];

/** A run longer than this has gone wrong; the job's own time cap is the outer bound. */
export const AGENT_TIMEOUT_MS = 20 * 60_000;

/** The sections of the method page named by `titles`, each with its subsections, in page order. */
export function methodSections(markdown, titles) {
  const lines = markdown.split("\n");
  const out = [];
  const found = [];
  // A named section inside one already carried, such as "What is odd" under "The send task", is
  // found there and not carried twice.
  let carriedUntil = 0;
  for (let i = 0; i < lines.length; i++) {
    const heading = lines[i].match(/^(#{2,4}) (.+)$/);
    if (!heading || !titles.includes(heading[2].trim())) continue;
    found.push(heading[2].trim());
    if (i < carriedUntil) continue;
    const level = heading[1].length;
    let end = i + 1;
    while (end < lines.length) {
      const next = lines[end].match(/^(#{1,4}) /);
      if (next && next[1].length <= level) break;
      end++;
    }
    out.push(lines.slice(i, end).join("\n").trim());
    carriedUntil = end;
  }
  const missing = titles.filter((title) => !found.includes(title));
  if (missing.length) throw new Error(`docs/outside-intake.md has no section ${missing.join(", ")}`);
  return out.join("\n\n");
}

/** The role's system prompt: its own instructions, then the method's sections it works by. */
export function systemPrompt(role, { method = readFileSync(METHOD_PATH, "utf8") } = {}) {
  const own = readFileSync(join(HERE, "prompts", `${role}.md`), "utf8").trim();
  return `${own}\n\n# The method's sections, from docs/outside-intake.md\n\n${methodSections(method, ROLES[role].sections)}\n`;
}

/**
 * Read rules that leave the agent only `cwd`: every sibling of every folder on the way down from
 * the root is denied, so the runner's temporary folder, its logs, /proc and the home folder are out
 * of reach whatever the permission mode does by default.
 */
export function readFence(cwd) {
  const deny = [];
  const root = parse(cwd).root;
  const parts = cwd.slice(root.length).split(sep).filter(Boolean);
  let here = root;
  for (const part of parts) {
    let names = [];
    try {
      names = readdirSync(here);
    } catch {
      names = [];
    }
    for (const name of names) if (name !== part) deny.push(`Read(/${join(here, name)}/**)`, `Read(/${join(here, name)})`);
    here = join(here, part);
  }
  deny.push("Read(./.git/**)");
  return deny;
}

/** A role by name, or another workflow's own `{model, tools}` (scripts/registry/review.mjs). */
const specOf = (role) => (typeof role === "string" ? ROLES[role] : role);

/** The settings each run loads, and only these: no project or user settings file is read. */
export function settingsFor(role, cwd) {
  const tools = specOf(role).tools;
  return {
    permissions: {
      defaultMode: "dontAsk",
      allow: tools.map((tool) => (tool === "Read" ? "Read(./**)" : tool)),
      deny: [...FORBIDDEN_TOOLS, ...readFence(cwd)],
    },
    // A flagged request ends its turn instead of going on with another model.
    switchModelsOnFlag: false,
    disableAllHooks: true,
  };
}

/**
 * Claude Code's arguments for one run of `role`. With `stream` it reads and prints one JSON message a
 * line, the form that carries pictures, and its result is the last line of type "result".
 */
export function claudeArgs(role, { settingsFile, promptFile, stream = false }) {
  return [
    "-p",
    "--model",
    specOf(role).model,
    "--tools",
    specOf(role).tools.join(","),
    "--disallowed-tools",
    FORBIDDEN_TOOLS.join(","),
    "--permission-mode",
    "dontAsk",
    "--setting-sources",
    "user",
    "--settings",
    settingsFile,
    "--strict-mcp-config",
    "--system-prompt-file",
    promptFile,
    ...(stream ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"] : ["--output-format", "json"]),
    "--no-session-persistence",
  ];
}

/**
 * Why this attempt of a GitHub run may not start an agent, or null. The list counts its batches in
 * the day's ledger, and starting only a run's failed jobs again, or one job, reuses an earlier
 * attempt's list without running it, so those batches would be counted nowhere. A run on GitHub
 * whose list attempt is missing is refused too; off GitHub, as in the replay, there is no attempt.
 */
export function uncountedAttempt({ listAttempt, runAttempt }) {
  if (!runAttempt || listAttempt === runAttempt) return null;
  return `Not started: this is attempt ${runAttempt} of the run, and its batches were counted in attempt ${listAttempt || "unknown"}. Start a new run instead, with Run workflow on this workflow's page: it lists and counts again.`;
}

/**
 * The environment Claude Code runs with, built from nothing: the plan's token and a scratch home,
 * never the job's own variables, so no GitHub token or runner secret reaches it.
 */
export function claudeEnv({ token, home, path = process.env.PATH }) {
  if (!token) throw new Error("CLAUDE_CODE_OAUTH_TOKEN is not set");
  return {
    PATH: path,
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CLAUDE_CODE_OAUTH_TOKEN: token,
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
    DISABLE_AUTOUPDATER: "1",
    LANG: "C.UTF-8",
  };
}

const LIMITED = /usage limit|hit your (?:\w+ )?limit|rate.?limit|\b429\b/i;

/**
 * Why Claude Code printed no result, as one of a few fixed sentences: its stderr can echo what the
 * run read, so none of its own words are passed on.
 */
export function noResultReason(stderr) {
  if (/bubblewrap is required/i.test(stderr)) return "Claude Code could not start: bubblewrap is not installed";
  if (/could not start/i.test(stderr)) return "Claude Code could not start";
  return "Claude Code printed no JSON result";
}

/**
 * Reads Claude Code's JSON result. Returns the answer object the role printed, its usage, and
 * whether a plan limit stopped it or the model's safeguards did; the raw text is refused first when it holds a token shape.
 */
export function readResult(stdout, stderr = "") {
  const shapes = tokenShapes(stdout);
  if (shapes.length) return { refused: shapes };
  let result;
  try {
    result = JSON.parse(stdout);
  } catch {
    return { error: noResultReason(stderr) };
  }
  const usage = result.usage ?? {};
  const tokens = {
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
  };
  // Only the count and tool names of refused calls are kept: their inputs can name what a steered
  // agent tried to read.
  const refusedCalls = Array.isArray(result.permission_denials) ? result.permission_denials : [];
  const denials = { count: refusedCalls.length, tools: [...new Set(refusedCalls.map((d) => String(d?.tool_name ?? "")))].sort() };
  const facts = { tokens, turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, denials };
  if (result.is_error) {
    const said = String(result.result ?? result.subtype ?? "");
    return { ...facts, flagged: result.stop_reason === "refusal", limited: LIMITED.test(said), error: LIMITED.test(said) ? "a plan limit stopped the run" : "Claude Code ended with an error" };
  }
  const text = String(result.result ?? "");
  const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  const body = fenced ? fenced[1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  try {
    return { ...facts, answer: JSON.parse(body) };
  } catch {
    return { ...facts, error: "the answer is not one JSON object" };
  }
}

/** Writes the role's settings and prompt into `home` and returns Claude Code's arguments for them. */
export function prepareRun(role, { cwd, home }) {
  mkdirSync(join(home, ".claude"), { recursive: true });
  const settingsFile = join(home, `settings-${role}.json`);
  const promptFile = join(home, `prompt-${role}.md`);
  writeFileSync(settingsFile, JSON.stringify(settingsFor(role, cwd)));
  writeFileSync(promptFile, systemPrompt(role));
  return claudeArgs(role, { settingsFile, promptFile });
}

/** Runs Claude Code once; resolves with its stdout and stderr, neither of which a caller may print or store. */
export function runClaude({ claude, args, env, cwd, input }) {
  return new Promise((done, fail) => {
    const child = spawn(claude, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), AGENT_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", fail);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ stdout, code, stderr });
    });
    // A Claude Code that exits before it reads the whole prompt breaks the pipe; unhandled, that
    // write error would end this process before the reason and the usage record are written.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      role: { type: "string" },
      input: { type: "string" },
      cwd: { type: "string" },
      out: { type: "string" },
      usage: { type: "string" },
      batch: { type: "string", default: "" },
      claude: { type: "string", default: "claude" },
      home: { type: "string" },
    },
  });
  const role = values.role;
  if (!ROLES[role] || !values.input || !values.cwd || !values.out || !values.usage || !values.home) {
    console.error("Usage: agent.mjs --role reader|drafter|checker --input FILE --cwd DIR --home DIR --out FILE --usage FILE [--batch 1,2] [--claude PATH]");
    process.exit(2);
  }
  const uncounted = uncountedAttempt({ listAttempt: process.env.LIST_ATTEMPT, runAttempt: process.env.GITHUB_RUN_ATTEMPT });
  if (uncounted) {
    console.log(`::error::${uncounted}`);
    process.exit(6);
  }
  const cwd = resolve(values.cwd);
  const home = resolve(values.home);
  const args = prepareRun(role, { cwd, home });
  const batch = values.batch.split(",").filter(Boolean).map(Number);
  const startedAt = new Date().toISOString();
  const env = claudeEnv({ token: process.env.CLAUDE_CODE_OAUTH_TOKEN, home });
  const { stdout, code, stderr } = await runClaude({
    claude: values.claude,
    args,
    env,
    cwd,
    input: readFileSync(values.input, "utf8"),
  });
  const read = readResult(stdout, stderr);
  const record = {
    role,
    model: ROLES[role].model,
    batch,
    startedAt,
    endedAt: new Date().toISOString(),
    exitCode: code,
    stderrBytes: Buffer.byteLength(stderr),
    tokens: read.tokens ?? null,
    turns: read.turns ?? null,
    costUsd: read.costUsd ?? null,
    denials: read.denials ?? null,
    limited: Boolean(read.limited),
    refused: read.refused ?? null,
    error: read.error ?? null,
  };
  writeFileSync(values.usage, `${JSON.stringify(record, null, 2)}\n`);
  if (read.refused) {
    console.error(`Refused the ${role}'s answer: it holds a ${read.refused.join(", ")} token shape. Nothing of it is stored.`);
    process.exit(4);
  }
  if (read.error) {
    console.error(`The ${role} gave no answer: ${read.error}.`);
    process.exit(read.limited ? 3 : 5);
  }
  writeFileSync(values.out, `${JSON.stringify(read.answer, null, 2)}\n`);
  console.log(`The ${role} answered for ${batch.length} items in ${read.turns ?? "?"} turns.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
