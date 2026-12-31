import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import type { GateAction, GateVerdict } from "@shared/actionGate";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sdkBundledClaudeClient, writeMockClaudeClient } from "../../../tests/e2e/mockClaudeClient";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type StubApi,
  type StubRequest,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { apartExec } from "../../../tests/helpers/apartExec";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { JobManager } from "../jobs/jobManager";
import { crewmateSessionSpec } from "../orchestrator/crewSession";
import { initOverflowDir } from "../overflow";
import { appPathsFor, crewmateSessionsDir } from "../paths";
import { actionKey } from "../policy/actionOrder";
import { LOCAL_MACHINE_ID } from "../session/session";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { resolveClaudeExecutable } from "./claudeCli";
import { CLAUDE_MODEL_PROVIDER } from "./claudeQueryCore";
import { resetStoreLeasesForTest } from "./claudeStoreLease";
import { createClaudeSessionFactory } from "./session";

/**
 * A Claude crewmate whose working copy is inside its environment, on the
 * client the product would run (the installed one, else the SDK's own)
 * against a local stand-in for the provider. INF-18981's goal: "the client's
 * Read, Edit, Write and Bash calls run those tools through the driver while
 * Claude is still served its own tool definitions", "the read-before-edit
 * check first", "answer in the shapes Claude's own tools use", and "none
 * passes unjudged". What is inside is a folder of its own (`apartExec`),
 * where the same path on this computer holds something else, so a call that
 * worked on the wrong side says so.
 */

// One client start and up to twenty short calls, each a few small processes:
// 6.9 s at the slowest of three runs on a busy Mac; five times that, to a whole 5 s.
vi.setConfig({ testTimeout: 35_000 });

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** The Claude client opens no container's session without the app's shell program. */
const BIN_DIR = resolve(__dirname, "../../../resources/axi-bin");

type Call = [tool: string, input: Record<string, unknown>];
type Result = { text: string; error: boolean; picture: boolean };

/**
 * An answer without what the client adds to it by itself: its count of tokens,
 * its note of a changed folder or of its task list, and, at the first failure
 * of a tool it did not serve, that tool's parameters. Its advice after refusing
 * a binary file is left out too: 2.1.234 and 2.1.358 word it differently.
 */
const answerAlone = (text: string) =>
  text
    .replace(
      /<system-reminder>\s*(?:<total_tokens>|# Environment update|The task tools)[\s\S]*?<\/system-reminder>/g,
      "",
    )
    .replace(/(The file appears to be a binary \S+ file\.) [^<]*/, "$1")
    .replace(/\n\nThis tool's input schema was not in your prompt[\s\S]*$/, "")
    .trimEnd();

let api: StubApi;
beforeAll(async () => {
  initOverflowDir(scratchDir("claude inside overflow-"));
  api = await startStubApi();
});
afterAll(() => api.close());

const stores: SessionRecordStore[] = [];
const managers: JobManager[] = [];
afterEach(async () => {
  resetStoreLeasesForTest();
  for (const jobs of managers.splice(0)) jobs.disposeAll();
  await Promise.all(stores.splice(0).map((store) => store.flushed()));
});

function resultOf(request: StubRequest, id: string): Result | undefined {
  for (const message of request.body.messages ?? []) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type !== "tool_result" || block.tool_use_id !== id) continue;
      const parts: { type: string; text?: string }[] =
        typeof block.content === "string"
          ? [{ type: "text", text: block.content }]
          : (block.content ?? []);
      return {
        text: answerAlone(parts.map((part) => part.text ?? "").join("\n")),
        error: block.is_error === true,
        picture: parts.some((part) => part.type === "image"),
      };
    }
  }
  return undefined;
}

/** A crewmate's session: its files, and `calls` that has its model make each call in turn and answers what came back. */
async function crewmate(options: { inside: boolean; stops?: (action: GateAction) => boolean }) {
  const root = realpathSync(scratchDir("claude inside-"));
  const cwd = join(root, "tasks/copy");
  const script = join(root, "exec.sh");
  const insideOf = apartExec(script, join(root, "tasks"));
  const inside = (path: string) => (options.inside ? insideOf("e1", path) : path);
  const put = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  mkdirSync(cwd, { recursive: true });
  mkdirSync(inside(cwd), { recursive: true });
  put(join(cwd, "src/page.ts"), "on this computer\n");
  put(
    join(cwd, ".claude/skills/press/SKILL.md"),
    "---\nname: press\ndescription: Press.\n---\nHow\n",
  );
  put(inside(join(cwd, "src/page.ts")), "one\ntwo\nthree\n");
  const enter = join(root, "enter");
  writeFileSync(
    enter,
    `#!/bin/sh\nexec /bin/sh '${script}' exec e1 -- /bin/bash -c 'cd "$0" && exec /bin/bash "$@"' '${cwd}' "$@"\n`,
    { mode: 0o755 },
  );
  const home = join(root, "home");
  mkdirSync(home);
  const paths = appPathsFor(join(root, "app"));
  const store = new SessionRecordStore(crewmateSessionsDir(paths, "task-1"));
  stores.push(store);
  const ends: string[] = [];
  const jobs = new JobManager({ onExit: ({ tail }) => ends.push(tail), belowUi: false });
  managers.push(jobs);
  const asked: GateAction[] = [];
  const actionGate = async (action: GateAction): Promise<GateVerdict> => {
    asked.push(action);
    const key = actionKey(action);
    return options.stops?.(action)
      ? { run: false, step: "ask", key, text: "stopped by the gate" }
      : { run: true, step: "reviewer", key };
  };
  const client = writeMockClaudeClient(home, {
    turns: {
      baseUrl: api.url,
      credential: "subscription",
      maxRetries: 0,
      client: resolveClaudeExecutable() ?? sdkBundledClaudeClient(),
    },
  });
  const factory = createClaudeSessionFactory({
    configDir: join(home, ".claude"),
    env: () => ({ PATH: process.env.PATH ?? "", HOME: home, INFINITARY_CLAUDE_CLI: client }),
    clock: { now: () => Date.now(), register: () => () => {} },
    log: () => {},
    records: () => store,
    runBash: (input) => jobs.run(input),
  });
  const start = async (command: readonly string[]) => {
    const child = spawn("/bin/sh", [script, "exec", "e1", "--", ...command]);
    const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) =>
      child.once("close", (code, signal) => done({ code, signal })),
    );
    return { child, ended };
  };
  const spec = crewmateSessionSpec(
    paths,
    {
      ...crewmateToolDelegate(),
      machineId: LOCAL_MACHINE_ID,
      taskId: "task-1",
      cwd,
      model: { provider: CLAUDE_MODEL_PROVIDER, id: "claude-haiku-4-5" },
      ...(options.inside
        ? { shell: { env: {}, path: [BIN_DIR], enter, inside: { start, give: async () => {} } } }
        : {}),
    },
    { backend: "claude", accountId: "acct_claude" },
  );
  const session = await factory.open({ ...spec, approval: () => ({ mode: "auto" }), actionGate });
  let made = 0;
  const calls = async (list: readonly Call[], helper: readonly Call[] = []): Promise<Result[]> => {
    const at = { main: 0, helper: 0 };
    const results: Result[] = [];
    const turn = ++made;
    const wanted = (who: "main" | "helper") => (who === "main" ? list : helper);
    api.answer((request: StubRequest, res: ServerResponse) => {
      const who = JSON.stringify(request.body.messages?.[0]).includes("HELPER") ? "helper" : "main";
      const id = (index: number) => `toolu_${turn}_${who}_${index}`;
      const before = at[who] > 0 ? resultOf(request, id(at[who] - 1)) : undefined;
      if (before) results.push(before);
      const next = wanted(who)[at[who]];
      if (!next) return answerText(request, res, "Done.");
      beginAnthropicStream(res, 42, request.n);
      writeAnthropicToolUse(res, 0, { id: id(at[who]), name: next[0], args: next[1] });
      finishAnthropicStream(res, "tool_use", 7);
      at[who]++;
    });
    await session.prompt("Do the next piece.");
    return results;
  };
  return {
    root,
    cwd,
    inside,
    put,
    asked,
    ends,
    calls,
    end: async () => {
      session.dispose();
      await session.closed();
    },
  };
}

describe.skipIf(process.platform === "win32")("a Claude crewmate with its work inside", () => {
  it("reads, edits, writes and runs commands there, asks the gate about each by its own name, and changes no file here", async () => {
    const crew = await crewmate({ inside: true });
    const page = join(crew.cwd, "src/page.ts");
    const first = api.requests.length;
    const [read, edited, written, ran, moved, stayed] = await crew.calls([
      ["Read", { file_path: page }],
      ["Edit", { file_path: page, old_string: "two", new_string: "2" }],
      ["Write", { file_path: join(crew.cwd, "new folder/it's.txt"), content: "naïve $HOME `x`\n" }],
      ["Bash", { command: "cat src/page.ts; cd src && echo made >made.txt" }],
      ["Bash", { command: "pwd; ls; cd /" }],
      ["Bash", { command: "pwd; false" }],
    ]);
    await crew.end();
    // Claude is served the client's own definitions; a client that also lists the app's four
    // says beside each which of its own to call.
    const served = api.requests[first]?.body.tools ?? [];
    for (const tool of ["Read", "Edit", "Write", "Bash"]) {
      const said = (name: string) => served.find((one) => one.name === name)?.description;
      expect(said(tool), tool).toEqual(expect.not.stringContaining("inside this task's container"));
      expect(said(`mcp__inside__${tool}`) ?? `Call ${tool} itself`).toContain(
        `Call ${tool} itself`,
      );
    }

    expect(read?.text).toContain("1\tone\n2\ttwo\n3\tthree");
    expect([edited?.error, written?.error]).toEqual([false, false]);
    expect(ran?.text).toBe("one\n2\nthree");
    expect(moved?.text).toBe(
      `${join(crew.cwd, "src")}\nmade.txt\npage.ts\nShell cwd was reset to ${crew.cwd}`,
    );
    expect(stayed).toMatchObject({ error: true, text: `Exit code 1\n${crew.cwd}` });

    expect(readFileSync(crew.inside(page), "utf8")).toBe("one\n2\nthree\n");
    expect(readFileSync(crew.inside(join(crew.cwd, "new folder/it's.txt")), "utf8")).toBe(
      "naïve $HOME `x`\n",
    );
    expect(readFileSync(page, "utf8")).toBe("on this computer\n");
    expect(readdirSync(crew.cwd).sort()).toEqual([".claude", "src"]);
    expect(readdirSync(join(crew.cwd, "src"))).toEqual(["page.ts"]);

    expect(crew.asked.map(({ tool }) => tool)).toEqual(["Bash", "Bash", "Bash"]);
  });

  it("does not run a call the gate stops", async () => {
    const crew = await crewmate({
      inside: true,
      stops: ({ tool, input }) => tool === "Bash" && JSON.stringify(input).includes("touch"),
    });
    const [stopped] = await crew.calls([["Bash", { command: "touch src/ran" }]]);
    await crew.end();
    expect(stopped).toMatchObject({ error: true });
    expect(stopped?.text).toContain("stopped by the gate");
    expect(existsSync(crew.inside(join(crew.cwd, "src/ran")))).toBe(false);
  });

  it("changes no file it has not read as it is, for each agent on its own", async () => {
    const crew = await crewmate({ inside: true });
    const page = join(crew.cwd, "src/page.ts");
    const edit: Call = ["Edit", { file_path: page, old_string: "two", new_string: "2" }];
    const [unread, unreadWrite, , changed, , again] = await crew
      .calls([
        edit,
        ["Write", { file_path: page, content: "gone\n" }],
        ["Read", { file_path: page }],
        // Another program's change since the read, then the read that sees it.
        ["Bash", { command: "echo four >>src/page.ts" }],
        edit,
      ])
      .then(async (results) => [
        ...results.slice(0, 3),
        results[4],
        ...(await crew.calls([["Read", { file_path: page }], edit])),
      ]);
    const words = "File has not been read yet. Read it first before writing to it.";
    expect([unread?.text, unreadWrite?.text]).toEqual(
      [words, words].map((said) => expect.stringContaining(said)),
    );
    expect(changed?.text).toContain("File has been modified since read");
    expect(again?.error).toBe(false);

    const helped = await crew.calls(
      [
        [
          "Agent",
          {
            description: "Change the page",
            prompt: "HELPER: change the page.",
            subagent_type: "general-purpose",
            run_in_background: false,
          },
        ],
      ],
      [
        ["Edit", { file_path: page, old_string: "three", new_string: "3" }],
        ["Read", { file_path: page }],
        ["Edit", { file_path: page, old_string: "three", new_string: "3" }],
      ],
    );
    await crew.end();
    expect(helped.map(({ error }) => error)).toEqual([true, false, false, false]);
    expect(helped[0]?.text).toContain(words);
    expect(readFileSync(crew.inside(page), "utf8")).toBe("one\n2\n3\nfour\n");
    expect(readFileSync(page, "utf8")).toBe("on this computer\n");
  });

  // The two clients differ here: 2.1.234 gives the whole file one ending, 2.1.358 leaves the lines
  // an edit does not touch, so this case stands beside the comparison below, not in it.
  it("leaves the endings of the lines an edit does not touch, in a file that mixes them", async () => {
    const crew = await crewmate({ inside: true });
    const at = join(crew.cwd, "mixed.txt");
    crew.put(crew.inside(at), "one\r\ntwo\r\n(three)\nfour\r\n");
    await crew.calls([
      ["Read", { file_path: at }],
      ["Edit", { file_path: at, old_string: "two\n(three)", new_string: "2\n$&" }],
    ]);
    await crew.end();
    expect(readFileSync(crew.inside(at), "utf8")).toBe("one\r\n2\r\n$&\nfour\r\n");
  });

  it("refuses by name what would run on the computer", async () => {
    const crew = await crewmate({ inside: true });
    const marker = join(crew.root, "ran-here");
    const [watched, notebook, apart] = await crew.calls([
      [
        "Monitor",
        { description: "x", command: `touch '${marker}'`, persistent: false, timeout_ms: 5000 },
      ],
      ["NotebookEdit", { notebook_path: join(crew.cwd, "a.ipynb"), new_source: "1", cell_id: "x" }],
      [
        "Agent",
        {
          description: "x",
          prompt: "HELPER",
          subagent_type: "general-purpose",
          isolation: "worktree",
        },
      ],
    ]);
    await crew.end();
    expect([watched, notebook, apart].map((result) => result?.error)).toEqual([true, true, true]);
    for (const result of [watched, notebook, apart])
      expect(result?.text).toMatch(/works on the computer|No such tool|Leave isolation out/);
    expect(existsSync(marker)).toBe(false);
  });

  it("shows a picture and a notebook, tells a long command's job, and reads a skill the client names here", async () => {
    const crew = await crewmate({ inside: true });
    crew.put(crew.inside(join(crew.cwd, "shot.png")), PNG);
    crew.put(
      crew.inside(join(crew.cwd, "a.ipynb")),
      JSON.stringify({
        cells: [{ cell_type: "code", source: ["1+1"], outputs: [{ text: ["2"] }] }],
      }),
    );
    crew.put(crew.inside(join(crew.cwd, ".claude/skills/press/SKILL.md")), "The skill inside\n");
    const secret = join(crew.root, "tasks/secret.txt");
    crew.put(secret, "not for the crewmate");
    const [picture, notebook, job, , other] = await crew.calls([
      ["Read", { file_path: join(crew.cwd, "shot.png") }],
      ["Read", { file_path: join(crew.cwd, "a.ipynb") }],
      ["Bash", { command: "sleep 0.2; echo waited", run_in_background: true }],
      ["Bash", { command: "sleep 1" }],
      ["Read", { file_path: secret }],
    ]);
    const [long] = await crew.calls([["Bash", { command: "seq 1 40000" }]]);
    // A command that moves its shell and outlasts its limit: the line that says where stays out.
    await crew.calls([["Bash", { command: "cd src; sleep 1; echo moved", timeout: 300 }]]);
    await vi.waitFor(() => expect(crew.ends).toHaveLength(2), 10_000);
    const whole = /full output: ([^\]]+)\]/.exec(long?.text ?? "")?.[1] ?? "";
    const [start] = await crew.calls([["Read", { file_path: whole, limit: 2 }]]);
    await crew.end();
    // The app kept the long answer on the computer, where this Read alone may open it.
    expect(long?.text).toContain("40000");
    expect(start?.text).toContain("1\t1\n2\t2");
    expect(picture?.picture).toBe(true);
    expect(notebook?.text).toContain('<cell id="cell-0">1+1</cell id="cell-0">\n2');
    expect(job?.text).toMatch(/job/i);
    expect(crew.ends).toEqual(["waited", "moved"]);
    expect(other).toMatchObject({ error: true });
    expect(other?.text).toContain("does not exist");
  });
});

describe.skipIf(process.platform === "win32")(
  "the answers beside those of the client's own tools",
  () => {
    it("say the same for the same calls, and leave the same files", async () => {
      const told: Result[][] = [];
      const left: Record<string, string>[] = [];
      for (const inside of [false, true]) {
        const crew = await crewmate({ inside });
        const at = (name: string) => join(crew.cwd, name);
        const files: Record<string, string | Buffer> = {
          "src/page.ts": "one\ntwo\nthree\n",
          "crlf.txt": "one\r\ntwo\r\nthree\r\n",
          "quotes.txt": "it\u2019s \u201Cfine\u201D\nend\n",
          "said.txt": "\u201Cwe\u2019re in\u201D\n\u2018so\u2019\n",
          "twice.txt": "same\nsame\n",
          "last.txt": "keep\ndrop\n",
          "empty.txt": "",
          "tool.bin": Buffer.from([1, 0, 2, 0, 3]),
        };
        for (const [name, content] of Object.entries(files))
          crew.put(crew.inside(at(name)), content);
        const results = await crew.calls([
          ["Read", { file_path: at("src/page.ts") }],
          ["Read", { file_path: at("src/page.ts"), offset: 2, limit: 1 }],
          ["Read", { file_path: at("src/page.ts"), offset: 90 }],
          ["Read", { file_path: at("empty.txt") }],
          ["Read", { file_path: at("tool.bin") }],
          ["Read", { file_path: at("src") }],
          ["Read", { file_path: at("none.txt") }],
          ["Read", { file_path: at("crlf.txt") }],
          ["Edit", { file_path: at("crlf.txt"), old_string: "one\ntwo", new_string: "1\n2" }],
          // Several lines for one, and one taken away.
          ["Edit", { file_path: at("crlf.txt"), old_string: "three", new_string: "3\n4\n5" }],
          ["Edit", { file_path: at("crlf.txt"), old_string: "4", new_string: "" }],
          // A file's curly quotes stay in the words that replace them.
          ["Read", { file_path: at("said.txt") }],
          [
            "Edit",
            {
              file_path: at("said.txt"),
              old_string: `"we're in"`,
              new_string: `"it's on" ("don't 'go'")`,
            },
          ],
          ["Edit", { file_path: at("said.txt"), old_string: "'so'", new_string: `'as "is"'` }],
          ["Read", { file_path: at("quotes.txt") }],
          ["Edit", { file_path: at("quotes.txt"), old_string: `it's "fine"`, new_string: "good" }],
          ["Read", { file_path: at("twice.txt") }],
          ["Edit", { file_path: at("twice.txt"), old_string: "same", new_string: "new" }],
          ["Edit", { file_path: at("twice.txt"), old_string: "absent", new_string: "new" }],
          ["Edit", { file_path: at("twice.txt"), old_string: "same", new_string: "same" }],
          [
            "Edit",
            {
              file_path: at("twice.txt"),
              old_string: "same",
              new_string: "$& new",
              replace_all: true,
            },
          ],
          ["Read", { file_path: at("last.txt") }],
          ["Edit", { file_path: at("last.txt"), old_string: "drop", new_string: "" }],
          ["Edit", { file_path: at("made.txt"), old_string: "", new_string: "made\n" }],
          ["Edit", { file_path: at("none.txt"), old_string: "a", new_string: "b" }],
          ["Write", { file_path: at("deep/new.txt"), content: "new\n" }],
          ["Write", { file_path: at("deep/new.txt"), content: "newer\n" }],
          ["Bash", { command: "printf 'a\\n\\nb\\n\\n'; echo err >&2" }],
          ["Bash", { command: "echo said; exit 3" }],
          ["Bash", { command: "true" }],
          ["Bash", { command: "cd src" }],
          ["Bash", { command: "ls; cd .." }],
          ["Bash", { command: "cd src && false" }],
          ["Bash", { command: "pwd; cd /" }],
        ]);
        await crew.end();
        told.push(
          results.map(({ text, ...rest }) => ({
            ...rest,
            text: text.replaceAll(crew.cwd, "<copy>"),
          })),
        );
        left.push(
          Object.fromEntries(
            [...Object.keys(files), "made.txt", "deep/new.txt"].map((name) => [
              name,
              readFileSync(crew.inside(at(name))).toString("latin1"),
            ]),
          ),
        );
        rmSync(crew.root, { recursive: true, force: true });
      }
      expect(told[1]).toEqual(told[0]);
      expect(left[1]).toEqual(left[0]);
    });
  },
);
