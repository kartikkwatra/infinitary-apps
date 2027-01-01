import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { HookCallback, McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { sniffImageType } from "@shared/attachments";
import { cutText } from "@shared/textCut";
import { Type } from "typebox";
import { readFileInside, writeFileInside } from "../../../worker-environments/lib/files.ts";
import type { JobManager } from "../jobs/jobManager";
import { backgroundJobReceipt } from "../pi/bashWords";
import type { SessionSpec, TaskShell } from "../session/session";
import { validateToolArgs } from "../session/toolArgs";
import { type BoundTool, boundTool, type ToolOutput, toolContent } from "../session/tools";
import { CLAUDE_INSIDE_TOOL_SERVER } from "../storage/sessionReader";
import type { ClaudeInsideTool } from "./claudeInsideCalls";

/**
 * The Read, Edit, Write and Bash of a Claude crewmate whose working copy is
 * inside its environment (docs/claude-client.md, "A working copy inside its
 * environment"). The client serves Claude its own four and sends each call of
 * one here (`CLAUDE_INSIDE_ALIASES`), so these answer in the client's own
 * words and work inside, over the driver's exec stream. Nothing is written on
 * the computer.
 */

/** The most characters of one answer: the client serves a longer one as a file on the computer (measured to 150,000). */
const ANSWER_MAX = 150_000;
/** A page of a file whose reader named no `allow_large`: about the 25,000 tokens the client's own gives. */
const PAGE_MAX = 75_000;
const IMAGE_BYTES_MAX = 10 * 1024 * 1024;
/** The client's own limit of a command without one, and the longest one may hold the turn (`CLAUDE_TURN_FREED_ENV`). */
const HOLDS_TURN_MS = 120_000;
/** What is kept of calls for the hook that follows each. */
const KEPT_CALLS_MAX = 256;

// i18n-exempt: the four tools' names, words and answers, served to a crewmate's model in English
const PARAMETERS = {
  Read: Type.Object({
    file_path: Type.String(),
    offset: Type.Optional(Type.Integer({ minimum: 0 })),
    limit: Type.Optional(Type.Integer({ minimum: 1 })),
    pages: Type.Optional(Type.String()),
    allow_large: Type.Optional(Type.Boolean()),
  }),
  Edit: Type.Object({
    file_path: Type.String(),
    old_string: Type.String(),
    new_string: Type.String(),
    replace_all: Type.Optional(Type.Boolean()),
  }),
  Write: Type.Object({ file_path: Type.String(), content: Type.String() }),
  Bash: Type.Object({
    command: Type.String(),
    timeout: Type.Optional(Type.Number({ minimum: 0 })),
    description: Type.Optional(Type.String()),
    run_in_background: Type.Optional(Type.Boolean()),
    dangerouslyDisableSandbox: Type.Optional(Type.Boolean()),
  }),
};

const CURRENT = "(file state is current in your context — no need to Read it back)";
const UNREAD = "File has not been read yet. Read it first before writing to it.";
const CHANGED =
  "File has been modified since read, either by the user or by a linter. Read it again before attempting to write it.";
const BY_NAME = (tool: ClaudeInsideTool) =>
  `${tool} inside this task's container or virtual machine. Call ${tool} itself, which runs this.`;

/** A refusal the client's own tool frames, as it does. */
const refused = (words: string) => new Error(`<tool_use_error>${words}</tool_use_error>`);
const reminder = (words: string) => `<system-reminder>${words}</system-reminder>`;

const isWithin = (root: string, path: string) => path === root || path.startsWith(root + sep);
const markOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("base64");
const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** The one of the client's calls a tool answers: which agent made it, and the client's end of it. */
type Call = { id: string | undefined; agent: string; signal: AbortSignal | undefined };
/** What the model reads, and what the client's own tool hands the hooks after it. */
type Answer = ToolOutput & { response: unknown };

/** What one agent's calls left behind: the mark of each file it saw, and its shell's folder. */
type AgentState = { seen: Map<string, string>; folder: string };

/** Folders of the computer an inside session's Read may open: what the client itself wrote or lists for Claude. */
export type ClaudePlaces = {
  /** The staged plugins, whose skills the client names by path. */
  plugins: readonly string[];
  /** The client's own folders of this conversation, such as a long answer's file. */
  own: readonly string[];
};

const MAIN = "main";

export class ClaudeInsideTools {
  #agents = new Map<string, AgentState>();
  /** The agent of each call not yet run, which only the hook before it is told. */
  #agentOf = new Map<string, string>();
  #responses = new Map<string, unknown>();
  /** Files of this session's own long outputs, which the app keeps on the computer. */
  #outputs = new Set<string>();
  #writing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly spec: Pick<SessionSpec, "owner" | "cwd" | "load">,
    private readonly shell: TaskShell & { inside: NonNullable<TaskShell["inside"]> },
    private readonly run: JobManager["run"],
    private readonly places: () => ClaudePlaces,
  ) {}

  /** Asked before each call: keeps which agent makes it. */
  readonly before: HookCallback = async (input, callId) => {
    if (input.hook_event_name === "PreToolUse" && callId && input.agent_id)
      keep(this.#agentOf, callId, input.agent_id);
    return {};
  };

  /** What the client's own tool would have handed the one hook after this call, which takes it: it can hold a whole file. */
  answered(callId: string): unknown {
    const response = this.#responses.get(callId);
    this.#responses.delete(callId);
    return response;
  }

  /** The tools as a server beside the app's own, never always-loaded: the client serves its own four in their place. `heard`: a hook after each call takes its answer. */
  server(heard: boolean): McpSdkServerConfigWithInstance {
    const answers: Record<ClaudeInsideTool, (input: never, call: Call) => Promise<Answer>> = {
      Read: (input, call) => this.#read(input, call),
      Edit: (input, call) => this.#alone(() => this.#edit(input, call)),
      Write: (input, call) => this.#alone(() => this.#write(input, call)),
      Bash: (input, call) => this.#bash(input, call),
    };
    const tools = (Object.keys(answers) as ClaudeInsideTool[]).map(
      (name): BoundTool =>
        boundTool({
          name,
          label: name,
          description: BY_NAME(name),
          parameters: PARAMETERS[name],
          run: () => Promise.reject(new Error("served by its server alone")),
        }),
    );
    const server = new McpServer(
      { name: CLAUDE_INSIDE_TOOL_SERVER, version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: tools.map(({ name, description, parameters }) => ({
        name,
        description,
        inputSchema: parameters,
        // The client runs calls of a tool that only reads beside each other.
        annotations: { readOnlyHint: name === "Read" },
        _meta: { "anthropic/maxResultSizeChars": ANSWER_MAX + 50_000 },
      })),
    }));
    server.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const tool = tools.find(({ name }) => name === request.params.name);
      if (!tool) return failed(`Tool ${request.params.name} not found.`);
      const checked = validateToolArgs(tool, request.params.arguments ?? {});
      if (!checked.ok) return failed(checked.message);
      const id = (extra._meta as Record<string, unknown> | undefined)?.["claudecode/toolUseId"];
      const callId = typeof id === "string" ? id : undefined;
      const agent = (callId && this.#agentOf.get(callId)) ?? MAIN;
      if (callId) this.#agentOf.delete(callId);
      try {
        await this.shell.inside.give();
        const { response, ...output } = await answers[tool.name as ClaudeInsideTool](
          checked.data as never,
          { id: callId, agent, signal: extra.signal },
        );
        if (callId && heard) keep(this.#responses, callId, response);
        // A picture comes alone: the provider refuses an empty text beside it.
        const content = toolContent(output).filter((one) => one.type !== "text" || one.text);
        return { content };
      } catch (error) {
        return failed(error instanceof Error ? error.message : String(error));
      }
    });
    return { type: "sdk", name: CLAUDE_INSIDE_TOOL_SERVER, instance: server };
  }

  #agent(id: string): AgentState {
    const known = this.#agents.get(id);
    if (known) return known;
    const fresh: AgentState = { seen: new Map(), folder: this.spec.cwd };
    this.#agents.set(id, fresh);
    return fresh;
  }

  /** Two agents' edits of one file, one after the other: each reads it, then writes it whole. */
  #alone<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#writing.then(work, work);
    this.#writing = mine.catch(() => {});
    return mine;
  }

  /** The file inside, or one of the client's own places here when there is none inside. */
  async #bytes(path: string): Promise<Buffer | "missing" | "folder" | "unreadable"> {
    const inside = await readFileInside(this.shell.inside.start, path);
    if (inside !== "missing") return inside;
    const here = await this.#here(path);
    if (here === undefined) return "missing";
    // A project's own skill is a link into the working copy, and the one inside is the one that counts.
    const copy = await realpath(this.spec.cwd).catch(() => this.spec.cwd);
    if (isWithin(copy, here))
      return readFileInside(this.shell.inside.start, join(this.spec.cwd, relative(copy, here)));
    return readFile(here).catch((error: NodeJS.ErrnoException) =>
      error.code === "EISDIR" ? "folder" : "unreadable",
    );
  }

  /** Where a path among the client's own places really leads, unless a link takes it out of them. */
  async #here(path: string): Promise<string | undefined> {
    const real = await realpath(path).catch(() => undefined);
    if (real === undefined) return undefined;
    if (this.#outputs.has(path)) return real;
    const { plugins, own } = this.places();
    const roots = [...own];
    for (const plugin of plugins) {
      if (!isWithin(plugin, path)) continue;
      // The app staged each of these as a link to where the skill, or the plugin's folder, is.
      const [first = "", second] = relative(plugin, path).split(sep);
      roots.push(join(plugin, first, first === "skills" ? (second ?? "") : ""));
    }
    for (const root of roots) {
      const at = await realpath(root).catch(() => undefined);
      if (at && isWithin(at, real)) return real;
    }
    return undefined;
  }

  #path(named: string): string {
    return resolve(this.spec.cwd, named);
  }

  #missing(): string {
    return `File does not exist. Note: your current working directory is ${this.spec.cwd}.`;
  }

  async #read(
    input: { file_path: string; offset?: number; limit?: number; allow_large?: boolean },
    { agent }: Call,
  ): Promise<Answer> {
    const path = this.#path(input.file_path);
    const bytes = await this.#bytes(path);
    if (bytes === "missing") throw new Error(this.#missing());
    if (bytes === "folder")
      throw new Error(`EISDIR: illegal operation on a directory, read '${path}'`);
    if (bytes === "unreadable") throw new Error(`EACCES: permission denied, open '${path}'`);
    this.#agent(agent).seen.set(path, markOf(bytes));
    const image = sniffImageType(bytes);
    if (image) return readImage(bytes, image);
    if (bytes.subarray(0, 5).toString("latin1") === "%PDF-")
      throw refused(
        "This task's working copy is inside its container or virtual machine, and Read cannot show a PDF from there. Turn it into text or pictures with a program in Bash, such as pdftotext or pdftoppm, then Read those.",
      );
    if (bytes.subarray(0, 8192).includes(0)) {
      const kind = /\.[^./]+$/.exec(path)?.[0];
      throw refused(
        `This tool cannot read binary files. The file appears to be a binary ${kind ? `${kind} ` : ""}file. Use a skill for this file type if one is available, or a shell command or script that can read the format.`,
      );
    }
    const text = bytes.toString("utf8").replace(/^\uFEFF/, "");
    if (path.endsWith(".ipynb")) {
      const cells = notebookText(text);
      if (cells !== undefined)
        return {
          text: cutPage(cells, input.allow_large).text,
          response: { type: "notebook", file: { filePath: path } },
        };
    }
    return readText(path, text, input);
  }

  async #edit(
    input: { file_path: string; old_string: string; new_string: string; replace_all?: boolean },
    { agent }: Call,
  ): Promise<Answer> {
    const { old_string: old, new_string: fresh, replace_all: all = false } = input;
    if (old === fresh)
      throw refused("No changes to make: old_string and new_string are exactly the same.");
    const path = this.#path(input.file_path);
    const bytes = await readFileInside(this.shell.inside.start, path);
    const answer = (original: string, words: string): Answer => ({
      text: words,
      response: {
        filePath: path,
        oldString: old,
        newString: fresh,
        originalFile: original,
        structuredPatch: [],
        userModified: false,
        replaceAll: all,
      },
    });
    const updated = `The file ${path} has been updated successfully. ${CURRENT}`;
    if (old === "") {
      if (bytes !== "missing" && !(typeof bytes !== "string" && bytes.length === 0))
        throw refused("Cannot create new file - file already exists.");
      await this.#put(agent, path, fresh);
      return answer("", updated);
    }
    if (bytes === "missing") throw refused(this.#missing());
    if (path.endsWith(".ipynb"))
      throw refused(
        "File is a Jupyter Notebook. Change its JSON with a short script in Bash, since NotebookEdit does not work inside this task's container or virtual machine.",
      );
    const whole = this.#asSeen(agent, path, bytes);
    const text = linesAlike(whole);
    const found = findIn(text, old);
    if (!found) throw refused(`String to replace not found in file.\nString: ${old}`);
    if (found.count > 1 && !all)
      throw refused(
        `Found ${found.count} matches of the string to replace, but replace_all is false. To replace all occurrences, set replace_all to true. To replace only one occurrence, please provide more context to uniquely identify the instance.\nString: ${old}`,
      );
    await this.#put(
      agent,
      path,
      replaced(
        whole,
        goneWithLine(text, found.actual, fresh),
        inQuotesOf(found.actual, old, fresh),
      ),
    );
    return answer(
      text,
      all
        ? `The file ${path} has been updated. All occurrences were successfully replaced. ${CURRENT}`
        : updated,
    );
  }

  async #write(input: { file_path: string; content: string }, { agent }: Call): Promise<Answer> {
    const path = this.#path(input.file_path);
    const bytes = await readFileInside(this.shell.inside.start, path);
    const there = bytes !== "missing" && !(typeof bytes !== "string" && bytes.length === 0);
    if (there) this.#seen(agent, path, bytes);
    await this.#put(agent, path, input.content);
    return {
      text: there
        ? `The file ${path} has been updated successfully. ${CURRENT}`
        : `File created successfully at: ${path} ${CURRENT}`,
      response: {
        type: there ? "update" : "create",
        filePath: path,
        content: input.content,
        structuredPatch: [],
        originalFile: there ? bytes.toString() : null,
      },
    };
  }

  /** Throws unless this agent has seen the file as it is: what it would otherwise lose is another's work. */
  #seen(agent: string, path: string, bytes: Buffer | string): asserts bytes is Buffer {
    if (bytes === "folder")
      throw refused(`EISDIR: illegal operation on a directory, read '${path}'`);
    if (typeof bytes === "string") throw refused(`EACCES: permission denied, open '${path}'`);
    const mark = this.#agent(agent).seen.get(path);
    if (mark === undefined) throw refused(UNREAD);
    if (mark !== markOf(bytes)) throw refused(CHANGED);
  }

  #asSeen(agent: string, path: string, bytes: Buffer | string): string {
    this.#seen(agent, path, bytes);
    const text = bytes.toString("utf8");
    // Written back, bytes that are no UTF-8 would come out as others.
    if (!Buffer.from(text).equals(bytes))
      throw refused("The file is not UTF-8 text, so Edit cannot change it. Change it in Bash.");
    return text;
  }

  async #put(agent: string, path: string, content: string): Promise<void> {
    await writeFileInside(this.shell.inside.start, path, content);
    this.#agent(agent).seen.set(path, markOf(Buffer.from(content)));
  }

  async #bash(
    input: { command: string; timeout?: number; run_in_background?: boolean },
    { agent, signal }: Call,
  ): Promise<Answer> {
    const { cwd } = this.spec;
    const state = this.#agent(agent);
    const mark = `workenv-${randomUUID()}`;
    const main = agent === MAIN;
    const { timeout = HOLDS_TURN_MS, run_in_background: background = false } = input;
    const outcome = await this.run({
      ownerId: this.spec.owner,
      command: input.command,
      script:
        main && !background
          ? carried(input.command, state.folder, mark)
          : from(state.folder, input.command),
      cwd,
      shell: this.shell,
      background,
      mark,
      // A helper agent hears of no job's end, so its command keeps the whole limit it asked for.
      capMs: main ? Math.min(timeout, HOLDS_TURN_MS) : timeout,
      ...(signal ? { signal } : {}),
      jobEnded: ({ file }) => {
        if (file) this.#outputs.add(file);
      },
    });
    const response = (stdout: string, more: object = {}) => ({
      stdout,
      stderr: "",
      interrupted: signal?.aborted === true,
      isImage: false,
      ...more,
    });
    if (outcome.kind === "job") {
      const { tail } = outcome;
      const words = backgroundJobReceipt(outcome.jobId, tail, this.spec.load !== undefined);
      return {
        text: main
          ? words
          : `${words}\nIts result goes to the main conversation, not to you, so tell it what the job was for.`,
        response: response(tail, { backgroundTaskId: outcome.jobId }),
      };
    }
    if (outcome.file) this.#outputs.add(outcome.file);
    const folder = outcome.marked;
    const said = outcome.output.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
    if (outcome.exitCode !== 0)
      throw new Error(
        [
          outcome.exitCode === null ? "Ended by a signal" : `Exit code ${outcome.exitCode}`,
          ...(said ? [said] : []),
        ].join("\n"),
      );
    let reset = "";
    if (folder !== undefined) {
      const stays = isWithin(resolve(cwd), resolve(folder));
      state.folder = stays ? folder : cwd;
      if (!stays) reset = `Shell cwd was reset to ${cwd}`;
    }
    const text = [said, reset].filter(Boolean).join("\n");
    return { text: text || "(Bash completed with no output)", response: response(said) };
  }
}

function keep<T>(kept: Map<string, T>, id: string, value: T): void {
  kept.set(id, value);
  if (kept.size <= KEPT_CALLS_MAX) return;
  const oldest = kept.keys().next().value;
  if (oldest !== undefined) kept.delete(oldest);
}

const failed = (words: string) => ({
  content: [{ type: "text" as const, text: words }],
  isError: true,
});

/**
 * The command from the folder its shell is in; one since removed leaves it
 * where every command starts. Both its outputs are joined there: a driver
 * carries two streams, and what they said would arrive in another order.
 */
const from = (folder: string, command: string) =>
  `exec 2>&1\ncd -- ${quoted(folder)} 2>/dev/null || :\n${command}`;

/**
 * The same, and a last line with `mark` that names the shell's folder when
 * the command worked and left it elsewhere. A command with an EXIT trap of its
 * own, or that hands its shell to another program, ends without one.
 */
const carried = (command: string, folder: string, mark: string) =>
  from(
    folder,
    `workenv_from=$PWD; trap '[ "$?" -ne 0 ] || [ "$PWD" = "$workenv_from" ] || printf "\\n${mark} %s\\n" "$PWD"' EXIT\n${command}`,
  );

/**
 * The client's own places on the computer for one conversation: the folder
 * beside its record, where it saves an answer too long to serve, and its scratch.
 */
export const claudeOwnPlaces = (record: string | null, scratch: string | undefined): string[] => [
  ...(record ? [record.replace(/\.jsonl$/, "")] : []),
  ...(scratch ? [join(scratch, `claude-${process.getuid?.() ?? 0}`)] : []),
];

function readImage(bytes: Buffer, mimeType: string): Answer {
  if (bytes.length > IMAGE_BYTES_MAX)
    throw refused(
      `The picture is ${Math.round(bytes.length / 1024 / 1024)}MB, more than Read can show. Make a smaller copy in Bash and Read that.`,
    );
  const data = bytes.toString("base64");
  return {
    text: "",
    images: [{ data, mimeType }],
    response: {
      type: "image",
      file: { base64: data, type: mimeType, originalSize: bytes.length },
    },
  };
}

function readText(
  path: string,
  text: string,
  input: { offset?: number; limit?: number; allow_large?: boolean },
): Answer {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const first = Math.max(1, input.offset ?? 1);
  const response = (content: string, numLines: number) => ({
    type: "text",
    file: { filePath: path, content, numLines, startLine: first, totalLines: lines.length },
  });
  if (text === "")
    return {
      text: reminder("Warning: the file exists but the contents are empty."),
      response: response("", 0),
    };
  if (first > lines.length)
    return {
      text: reminder(
        `Warning: the file exists but is shorter than the provided offset (${first}). The file has ${lines.length} lines.`,
      ),
      response: response("", 0),
    };
  const asked = lines.slice(first - 1, input.limit ? first - 1 + input.limit : undefined);
  const { text: page, lines: shown } = cutPage(
    asked.map((line, at) => `${first + at}\t${line}`).join("\n"),
    input.allow_large,
    (count) =>
      `Only lines ${first} to ${first + count - 1} of ${lines.length} are here. Read the rest with offset ${first + count}.`,
  );
  return { text: page, response: response(asked.slice(0, shown).join("\n"), shown) };
}

/** As much of an answer as one call gives, in whole lines, and how many those are. */
function cutPage(
  text: string,
  large: boolean | undefined,
  rest: (lines: number) => string = () => "The rest is left out. Read it in parts in Bash.",
): { text: string; lines: number } {
  const most = large ? ANSWER_MAX : PAGE_MAX;
  const count = (page: string) => page.split("\n").length;
  if (text.length <= most) return { text, lines: count(text) };
  const end = text.lastIndexOf("\n", most);
  if (end <= 0)
    return {
      text: `${cutText(text, most)}\n${reminder("The line is longer than one answer, so its rest is left out. Read it in parts in Bash, such as with cut -c.")}`,
      lines: 1,
    };
  const page = text.slice(0, end);
  return { text: `${page}\n${reminder(rest(count(page)))}`, lines: count(page) };
}

/** A notebook as the client shows one: each cell in its own tag, then what it printed. */
function notebookText(text: string): string | undefined {
  type Cell = {
    id?: string;
    cell_type?: string;
    source?: string | string[];
    outputs?: { text?: string | string[]; data?: Record<string, unknown>; traceback?: string[] }[];
  };
  const joined = (said: unknown) =>
    Array.isArray(said) ? said.join("") : typeof said === "string" ? said : "";
  let cells: Cell[];
  try {
    cells = (JSON.parse(text) as { cells: Cell[] }).cells;
    if (!Array.isArray(cells)) return undefined;
  } catch {
    return undefined;
  }
  return cells
    .map((cell, at) => {
      const id = cell.id ?? `cell-${at}`;
      const kind =
        cell.cell_type && cell.cell_type !== "code"
          ? `<cell_type>${cell.cell_type}</cell_type>`
          : "";
      const printed = (cell.outputs ?? [])
        .map((one) => joined(one.text ?? one.data?.["text/plain"] ?? one.traceback?.join("\n")))
        .filter(Boolean)
        .map((said) => `\n${said}`)
        .join("");
      return `<cell id="${id}">${kind}${joined(cell.source)}</cell id="${id}">${printed}`;
    })
    .join("\n");
}

/** A text as the client's own Edit matches words in it: Read shows no line's carriage return. */
const linesAlike = (text: string) => text.replaceAll("\r\n", "\n");

/**
 * The file with those words replaced everywhere, in place, so each other line
 * keeps its own ending. New lines get the one most lines of the file's start
 * have, as the client's own Edit gives them.
 */
function replaced(whole: string, actual: string, fresh: string): string {
  const words = actual.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&").replaceAll("\n", "\\r?\\n");
  const start = whole.slice(0, 4096);
  const crlf = start.split("\r\n").length - 1;
  const bare = start.split("\n").length - 1 - crlf;
  const said = crlf > bare ? linesAlike(fresh).replaceAll("\n", "\r\n") : fresh;
  return whole.replace(new RegExp(words, "g"), () => said);
}

const straight = (text: string) =>
  text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');

/** The words to replace as the file has them: a model writes a curly quote straight. */
function findIn(text: string, old: string): { actual: string; count: number } | undefined {
  const at = text.includes(old) ? text.indexOf(old) : straight(text).indexOf(straight(old));
  if (at < 0) return undefined;
  const actual = text.slice(at, at + old.length);
  return { actual, count: text.split(actual).length - 1 };
}

/** New words with the file's own curly quotes, where the words they replace had them and the model wrote them straight. */
function inQuotesOf(actual: string, old: string, fresh: string): string {
  if (actual === old) return fresh;
  const letters = [...fresh];
  const opens = (at: number) => at === 0 || /[ \t\n\r([{\u2014\u2013]/.test(letters[at - 1] ?? "");
  const double = /[\u201C\u201D]/.test(actual);
  const single = /[\u2018\u2019]/.test(actual);
  return letters
    .map((one, at) => {
      if (one === '"' && double) return opens(at) ? "\u201C" : "\u201D";
      if (one === "'" && single) return opens(at) ? "\u2018" : "\u2019";
      return one;
    })
    .join("");
}

/** Words replaced by nothing take the end of their line with them, as the client's own Edit has it. */
const goneWithLine = (text: string, actual: string, fresh: string) =>
  fresh === "" && !actual.endsWith("\n") && text.includes(`${actual}\n`) ? `${actual}\n` : actual;

/** The tools of a session whose working copy is inside an environment, or none for any other. */
export function insideToolsOf(
  spec: SessionSpec,
  deps: { runBash?: JobManager["run"] },
  places: () => ClaudePlaces,
): ClaudeInsideTools | undefined {
  const { shell } = spec;
  const inside = shell?.inside;
  if (!inside || spec.builtins !== "coding" || spec.fenced) return undefined;
  if (!deps.runBash)
    throw new Error(
      "Nothing here can run this task's commands inside its container or virtual machine",
    );
  return new ClaudeInsideTools(spec, { ...shell, inside }, deps.runBash, places);
}
