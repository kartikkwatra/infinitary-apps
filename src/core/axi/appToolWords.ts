import { AsyncLocalStorage } from "node:async_hooks";
import { fieldToFlag } from "./appToolCommands";
import {
  APP_TOOL_COMMANDS,
  appCommandForTool,
  type BridgedAppToolName,
  isBridgedAppTool,
} from "./appToolRegistry";
import { SEAT_TOOL_NAMES, type SeatToolName, seatCommandWords } from "./seatRegistry";

/**
 * The one words helper for served mentions of the 27 bridged crewmate app
 * tools (INF-9584 part 3, `served-words`).
 *
 * Until part 6 turns a runtime's switch on, mode is `"tools"` and every
 * mention renders the exact tool name (`emit_card`, `check_change`, `report`,
 * ...), leaving served sentences unchanged. When a runtime's switch is on
 * (`withAppToolWords("commands", ...)` or explicit `"commands"`), every
 * mention renders the bridged command and verb (`infinitary-card-axi emit`,
 * `infinitary-change-axi check`, `infinitary-task-axi report`, ...).
 */

export type { BridgedAppToolName };

export type AppToolWordsMode = "tools" | "commands";

/**
 * `"kept"`: text written now and read later by a reader whose words are not
 * known yet. `"seat"`: text the first mate reads while its tools are commands
 * (seatRegistry.ts); nothing saves it, so a crewmate's saved mode is never it.
 */
type StoredMode = AppToolWordsMode | "kept" | "seat";
const currentMode = new AsyncLocalStorage<StoredMode | (() => StoredMode)>();

function storedMode(): StoredMode | undefined {
  const mode = currentMode.getStore();
  return typeof mode === "function" ? mode() : mode;
}

/** Runs `work` with `mode` active for every `appTool` and `renderAppToolMentions` call inside it. */
export function withAppToolWords<T>(mode: AppToolWordsMode, work: () => T): T {
  return currentMode.run(mode, work);
}

/**
 * Runs `work` so that every mention it writes stays a `{{tool:<name>}}`
 * placeholder: for a brief one task writes and another task's conversation
 * reads later, rendered in that reader's words when it reads it
 * (`renderKeptAppToolMentions`).
 */
export function keepAppToolMentions<T>(work: () => T): T {
  return currentMode.run("kept", work);
}

/**
 * Runs `work` in the first mate's words: its commands while `commands` says
 * so, otherwise its tools. Asked at each mention, since a drain or a message
 * starts before the seat attaches and learns which runtime serves it.
 */
export function withSeatWords<T>(commands: () => boolean, work: () => T): T {
  return currentMode.run(() => (commands() ? "seat" : "tools"), work);
}

/** The words mode a caller chose for the current async call chain, or none. */
export function appToolWordsChosen(): AppToolWordsMode | undefined {
  const mode = storedMode();
  if (mode === "seat") return "tools";
  return mode === "kept" ? undefined : mode;
}

/** The active words mode for the current async call chain (`"tools"` when unset, kept or the seat's). */
export function appToolWordsMode(): AppToolWordsMode {
  return appToolWordsChosen() ?? "tools";
}

/**
 * Names a first mate tool in text written for it: its command while its tools
 * are commands, and otherwise the tool, in a crewmate's words too, so a
 * crewmate reads the first mate's tool by the one name every record gives it.
 */
export function seatTool(tool: SeatToolName): string {
  return storedMode() === "seat" ? (seatCommandWords(tool) ?? tool) : tool;
}

/**
 * A first mate tool named in fixed text. Prose also uses `tasks`, `knowledge`
 * and `integrations` as ordinary words, so those count only in wording that
 * can mean nothing but the tool; other text names them through `seatTool`.
 * A name already written as its command's verb is left alone, so rewording
 * twice changes nothing.
 */
// i18n-exempt: matches wording served to the first mate in English
const NAMED_SEAT_TOOL = new RegExp(
  [
    "(?:[Tt]he )?(?<named>tasks|knowledge|integrations) (?:tool|query)(?!\\w)",
    "tasks(?= by key\\b| with projects\\b| key read\\b|/crew_status\\b)",
    "(?<=\\w_\\w+, or )tasks(?!\\w)",
    "(?<=the task board or )tasks(?!\\w)",
    "integrations(?= shows only\\b| read the same\\b| lists it\\b)",
    "(?<=event_filter from )integrations(?!\\w)",
    `(?:personalize|${SEAT_TOOL_NAMES.filter((name) => name.includes("_")).join("|")})(?!\\w)`,
  ]
    .map((wording) => `(?<![\\w{:.-]|(?<!tasks)/)(?<!-axi )${wording}`)
    .join("|"),
  "g",
);

/** A read the app's text names in words, such as `app_state read models.offered, args {"id": "..."}`. */
// i18n-exempt: matches wording served to the first mate in English
const NAMED_APP_READ =
  /(?<![\w{:.-])app_state read (?<read>[\w-]+(?:\.[\w-]+)+)(?:, args (?<args>\{[^{}\n]*\}))?/g;

/** A whole call the app's text shows, such as `spawn_crewmate with args {"title": "<title>"}`. */
// i18n-exempt: matches wording served to the first mate in English
const SHOWN_CALL = /(?<![\w{:.-])(?<tool>[a-z]+(?:_[a-z]+)+) with args (?<args>\{"[^{}\n]*\})/g;

/** A shown call as the command line that makes it, a flag for each of its text arguments. */
function shownCommand(tool: string, args: string): string | undefined {
  const command = seatCommandWords(tool);
  if (!command) return undefined;
  const fields = Object.entries(JSON.parse(args) as Record<string, string>);
  return [command, ...fields.map(([name, value]) => `${fieldToFlag(name)} "${value}"`)].join(" ");
}

/**
 * Fixed app text, such as a prompt or a tool's description, with each first
 * mate tool it names as its command. A read named in words becomes the flags
 * that run it: copied as words it is a line the command refuses. A whole call
 * shown with its arguments becomes the whole line for the same reason.
 */
export function inSeatCommands(text: string): string {
  return text
    .replace(NAMED_APP_READ, (_mention, read: string, args?: string) =>
      [seatCommandWords("app_state"), "--read", read, ...(args ? [`--args '${args}'`] : [])].join(
        " ",
      ),
    )
    .replace(
      SHOWN_CALL,
      (mention, tool: string, args: string) => shownCommand(tool, args) ?? mention,
    )
    .replace(
      NAMED_SEAT_TOOL,
      (mention, named?: string) => seatCommandWords(named ?? mention) ?? mention,
    );
}

/**
 * Fixed app text in the reader's words (`inSeatCommands` for a first mate
 * served commands). Only for words the app wrote: a person's own words that
 * happen to name a tool stay as they wrote them.
 */
export function seatWords(text: string): string {
  return storedMode() === "seat" ? inSeatCommands(text) : text;
}

/** All 28 bridged crewmate app tool names, in registry order. */
export const BRIDGED_APP_TOOL_NAMES: readonly BridgedAppToolName[] = APP_TOOL_COMMANDS.flatMap(
  (entry) => entry.verbs.map((verb) => verb.tool),
);

/**
 * The 20 snake_case bridged app tool names that never appear as ordinary
 * English words (`report`, `tasks`, `reply`, `knowledge` and `conversation` are
 * excluded because prose uses them as ordinary words too).
 */
export const DISTINCTIVE_BRIDGED_APP_TOOLS: readonly BridgedAppToolName[] =
  BRIDGED_APP_TOOL_NAMES.filter((name) => name.includes("_"));

/**
 * Names a bridged crewmate app tool in served text: the tool name in `"tools"`
 * mode, or `<command> <verb>` in `"commands"` mode.
 */
export function appTool(tool: BridgedAppToolName, given?: AppToolWordsMode): string {
  if (given === undefined) {
    const mode = storedMode();
    if (mode === "kept") return `{{tool:${tool}}}`;
    if (mode === "seat") return seatCommandWords(tool) ?? tool;
  }
  const mode = given ?? appToolWordsMode();
  if (mode === "tools") return tool;
  const entry = appCommandForTool(tool);
  if (!entry) throw new Error(`Unknown bridged app tool: ${tool}`);
  return `${entry.command} ${entry.verb}`;
}

const TOOL_PLACEHOLDER = /\{\{tool:([a-z][a-z0-9_]*)\}\}/g;

/** Returns every unknown `{{tool:<name>}}` placeholder name in `text`, in order. */
export function findUnknownAppToolPlaceholders(text: string): string[] {
  if (!text.includes("{{tool:")) return [];
  const unknown: string[] = [];
  for (const match of text.matchAll(TOOL_PLACEHOLDER)) {
    const name = match[1];
    if (name && !isBridgedAppTool(name)) unknown.push(name);
  }
  return unknown;
}

/**
 * Expands `{{tool:<name>}}` placeholders in runbook and skill guidance through
 * `appTool`, failing fast on any unknown tool name.
 */
export function renderAppToolMentions(text: string, given?: AppToolWordsMode): string {
  if (!text.includes("{{tool:")) return text;
  const kept = given === undefined && storedMode() === "kept";
  return text.replace(TOOL_PLACEHOLDER, (match, name: string) => {
    if (!isBridgedAppTool(name)) throw new Error(`Unknown bridged app tool placeholder: ${name}`);
    return kept ? match : appTool(name as BridgedAppToolName, given);
  });
}

/**
 * Renders the placeholders a kept text holds (`keepAppToolMentions`) in the
 * reader's words. The text also carries words people wrote, such as the
 * captain's, so a placeholder naming no bridged tool is left as it was.
 */
export function renderKeptAppToolMentions(
  text: string,
  mode: AppToolWordsMode = appToolWordsMode(),
): string {
  if (!text.includes("{{tool:")) return text;
  return text.replace(TOOL_PLACEHOLDER, (match, name: string) =>
    isBridgedAppTool(name) ? appTool(name as BridgedAppToolName, mode) : match,
  );
}
