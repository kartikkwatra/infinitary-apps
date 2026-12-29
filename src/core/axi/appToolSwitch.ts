import { settingFrom } from "@shared/envSettings";
import { isAlphaVersion } from "@shared/semver";
import { estimateTokens } from "../routing/capability";
import {
  firstSentence,
  type JsonSchema,
  type TemplateDrop,
  verbCallTemplate,
} from "./appToolCommands";
import {
  APP_TOOL_COMMANDS,
  type AppToolRule,
  type AppToolVerbDef,
  appCommandDescription,
  isBridgedAppTool,
} from "./appToolRegistry";
import type { AppToolWordsMode } from "./appToolWords";

/**
 * Whether a crewmate's app tools, and the first mate's tools, reach it as
 * commands instead of tools (docs/axi-commands.md, "The switch"): through its
 * shell, or through its command tool for an unsafe data reader and a crewmate
 * whose computer has no task channel. Each seat
 * (crewmates, the first mate) has a row per runtime with an alpha setting and
 * a release setting: an alpha build is one whose version `isAlphaVersion`
 * reads as an alpha, the test the freeze recorder uses, and every other build
 * reads the release setting. Every alpha setting is on (INF-9584 part 9,
 * `switch-on`). Release builds serve commands to every crewmate: on the
 * second alpha day Claude crewmates passed every bar the evaluation rules set
 * against the tools week (INF-14533, `claude-release`); Antigravity crewmates
 * passed 18 of 18 runs on commands, as on tools, at 31% fewer input tokens a
 * request, and on tools a project with many skills overflows Antigravity's
 * tool budget (INF-15568); Pi crewmates passed four of the six bars on a day
 * of alpha work and missed refused reports and cards and input per build
 * call, neither from the commands themselves, and the captain chose release
 * (INF-15109, `release`). Release builds serve commands to a Claude first
 * mate: it passed the first mate evaluation, which runs the same cases on
 * tools and on commands, and the captain chose to switch it although 3.0% of
 * its command lines on a day of alpha work were refused and retried
 * (INF-15553, `switch-now`). They serve commands to a Pi first mate too: that
 * choice held it back until a rerun passed, and it passed 235 of 300 runs on
 * commands against 224 on tools (INF-16711). Antigravity seats no first mate
 * (docs/antigravity-client.md), so its first mate row is never read.
 */

/** The runtimes a crewmate or the first mate runs on, each with its own switch. */
export type AppToolRuntime = "claude" | "pi" | "antigravity";

/** Who reads the switch: a crewmate or the first mate, each with its own row per runtime. */
export type AppToolSeat = "crewmate" | "firstmate";

export type AppToolSwitch = Readonly<
  Record<AppToolRuntime, { readonly alpha: boolean; readonly release: boolean }>
>;

export const APP_TOOL_COMMANDS_SWITCH: Readonly<Record<AppToolSeat, AppToolSwitch>> = {
  crewmate: {
    claude: { alpha: true, release: true },
    pi: { alpha: true, release: true },
    antigravity: { alpha: true, release: true },
  },
  firstmate: {
    claude: { alpha: true, release: true },
    pi: { alpha: true, release: true },
    antigravity: { alpha: true, release: false },
  },
};

/**
 * `INFINITARY_APP_TOOL_COMMANDS`: a test or evaluation run turns commands on
 * whatever the build, for `all` runtimes or a comma-separated list of them
 * (`claude,pi`); `none` serves every runtime tools, for an evaluation's tools
 * arm and a journey's hermetic start, since a release build serves every
 * crewmate commands. Any other word changes nothing.
 */
export const APP_TOOL_COMMANDS_SETTING = "APP_TOOL_COMMANDS";

function runtimeOf(backend: string): AppToolRuntime | undefined {
  return backend === "claude" || backend === "pi" || backend === "antigravity"
    ? backend
    : undefined;
}

/** Whether `backend` serves `seat` commands on a build of `version`. */
export function appToolCommandsOn(
  seat: AppToolSeat,
  backend: string,
  build: { version: string; env: Readonly<Record<string, string | undefined>> },
  table: AppToolSwitch = APP_TOOL_COMMANDS_SWITCH[seat],
): boolean {
  const runtime = runtimeOf(backend);
  if (!runtime) return false;
  const asked = settingFrom(build.env, APP_TOOL_COMMANDS_SETTING)
    ?.split(",")
    .map((word) => word.trim().toLowerCase());
  if (asked?.includes("none")) return false;
  if (asked?.includes("all") || asked?.includes(runtime)) return true;
  const setting = table[runtime];
  return isAlphaVersion(build.version) ? setting.alpha : setting.release;
}

/** The words mode a crewmate's session renders in, from whether it is served commands. */
export function appToolWordsFor(commands: boolean): AppToolWordsMode {
  return commands ? "commands" : "tools";
}

/**
 * The bridged tools a session served commands holds in its shell or command
 * tool, and the tools it is still served whole, such as web search.
 */
export function splitAppCommands<T extends { name: string }>(
  tools: readonly T[],
): { commands: T[]; kept: T[] } {
  const commands: T[] = [];
  const kept: T[] = [];
  for (const tool of tools) (isBridgedAppTool(tool.name) ? commands : kept).push(tool);
  return { commands, kept };
}

/**
 * Bridged tools served only as commands: a session on tools holds them in its
 * shell alone, never as typed tools (`sql`, docs/ui-plugins.md, "Agents'
 * queries"), following the standing aim of one set of app commands rather than
 * a second typed path, and `guide`, whose rules the prompt leaves out so that no
 * request carries them (`crewGuides.ts`).
 */
export const COMMAND_ONLY_TOOLS: ReadonlySet<string> = new Set(["sql", "guide"]);

/** The tools a session served its tools as tools holds: all but the command-only ones. */
export function servedAsTools<T extends { name: string }>(tools: readonly T[]): T[] {
  return tools.filter((tool) => !COMMAND_ONLY_TOOLS.has(tool.name));
}

/** The command-only tools among `tools`, which a session on tools holds in its shell. */
export function commandOnlyTools<T extends { name: string }>(tools: readonly T[]): T[] {
  return tools.filter((tool) => COMMAND_ONLY_TOOLS.has(tool.name));
}

/** What a session on tools is told of the command-only tools its shell holds. */
export function commandOnlyNote(held: readonly HeldAppTool[]): string | undefined {
  const lines = appCommandLines(held, true);
  if (lines.length === 0) return undefined;
  // i18n-exempt: served to the crew in English
  return [
    "Beside your tools, these app commands for this task are in your shell alone:",
    ...lines,
    APP_COMMANDS_HELP_LINE,
  ].join("\n");
}

/** A bridged tool the session holds, with the schema its call template is read from. */
export type HeldAppTool = {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
};

/**
 * How a session served commands writes a call, said once under the command
 * lines (axi.md principles 7 and 9): it acts from a verb's template and reads
 * help only for what the template does not show, never a manual up front.
 */
// i18n-exempt: served to the crew in English
export const APP_COMMANDS_HELP_LINE =
  "Call a verb from its template. Read `<command> <verb> --help` when you need a flag the template does not show, and `<command> <verb> --help --full` for a field's whole rule.";

/**
 * Claude's commands note says this (`crewmateBackendNote`): its client's Bash call takes an
 * optional description, which a session wrote on most lines calling the app's tool commands at
 * about 150 output tokens a trial (INF-13677). The line names only the commands listed as the
 * app's tools (`APP_TOOL_COMMANDS`), whose verb and flags say what the call does: the crew
 * transcript names any task command by its command and verb and shows a written description as
 * the line's reading, so a load run or browser line keeps the description that names what it ran.
 * The action gate leaves the description out of its pass and key.
 */
// i18n-exempt: served to the crew in English
export const CLAUDE_TASK_COMMAND_DESCRIPTION_LINE =
  "A bash call running only commands listed as the app's tools needs no description: its command line says what it does.";

/**
 * The prompt's lines for a session served commands: one per command whose
 * verbs it holds, saying what those verbs do, with one call template per
 * held verb (`verbCallTemplate`): its required flags and the optional ones
 * its entry shows, with their placeholders, those passed only when they apply
 * in brackets. A verb whose entry is
 * `describedWhole` has its tool's description whole on the line under its
 * template, as a tools session reads it; every other verb's help carries the
 * rest, so the prompt carries none of it.
 */
export function appCommandLines(
  held: readonly HeldAppTool[],
  files = true,
  dropped?: TemplateDrop[],
): string[] {
  const byName = new Map(held.map((tool) => [tool.name, tool]));
  return APP_TOOL_COMMANDS.flatMap((def) => {
    const entries: readonly AppToolVerbDef[] = def.verbs;
    const verbs = entries.flatMap((entry) => {
      const tool = byName.get(entry.tool);
      return tool && !entry.namedInPrompt ? [{ entry, tool }] : [];
    });
    if (verbs.length === 0) return [];
    const description = appCommandDescription(
      def,
      verbs.map(({ entry }) => entry.verb),
    );
    const templates = verbs.map(({ entry, tool }) => {
      const template = `  - \`${verbCallTemplate(def.command, entry.verb, tool.parameters as JsonSchema, entry.shows, entry.showsWhenNeeded, files, dropped)}\``;
      const under = [
        ...(entry.describedWhole ? [tool.description] : []),
        ...(entry.rulesUnder ?? []).flatMap((rule) => ruleSentence(tool, rule) ?? []),
      ];
      return [template, ...under.map((line) => `    ${line}`)].join("\n");
    });
    // i18n-exempt: served to the crew in English
    return [[`- \`${def.command}\`: ${description}`, ...templates].join("\n")];
  });
}

/**
 * A rule's words in a held tool's own text: the sentence that opens with `rule.opens`, in its
 * description or in the named field's, with all that follows it when the rule is `whole`. The
 * rule's one home stays the tool, so both modes read the same words.
 */
export function ruleSentence(tool: HeldAppTool, rule: AppToolRule): string | undefined {
  const parameters = tool.parameters as { properties?: Record<string, { description?: unknown }> };
  const text = rule.field ? parameters.properties?.[rule.field]?.description : tool.description;
  if (typeof text !== "string") return undefined;
  const at = text.indexOf(rule.opens);
  if (at < 0) return undefined;
  return rule.whole ? text.slice(at) : firstSentence(text.slice(at));
}

/**
 * Where a session's commands run: its shell, through the task channel, or its
 * command tool over the tools it holds (`heldCommandTool`), which reads no
 * file where `files` is false.
 */
export type AppCommandsCarrier = { kind: "shell" } | { kind: "tool"; name: string; files: boolean };

/** The prompt's block for a session served commands, led by what they are and where they run. */
export function appCommandsNote(
  held: readonly HeldAppTool[],
  carrier: AppCommandsCarrier = { kind: "shell" },
): string | undefined {
  const lines = appCommandLines(held, carrier.kind === "shell" || carrier.files);
  if (lines.length === 0) return undefined;
  // i18n-exempt: served to the crew in English
  return carrier.kind === "shell"
    ? [
        "The app's tools for this task are commands in your shell; each answers for this task alone:",
        ...lines,
        APP_COMMANDS_HELP_LINE,
        "Several of these commands may share one shell line joined by `;`, and each answers in turn.",
      ].join("\n")
    : [
        `The app's tools for this task are commands you run with your \`${carrier.name}\` tool, never a shell; each answers for this task alone:`,
        ...lines,
        APP_COMMANDS_HELP_LINE,
        `Several of these commands may share one \`${carrier.name}\` line joined by \`;\`, and each answers in turn.`,
      ].join("\n");
}

/**
 * The tokens `held` tools take as a provider is sent them: each one's name,
 * description and schema, at the app's own four characters a token
 * (`estimateTokens`), which counts a schema's dense JSON as fewer tokens than
 * a provider does.
 */
export function appToolTextTokens(held: readonly HeldAppTool[]): number {
  return held.reduce(
    (sum, tool) =>
      sum +
      estimateTokens(
        JSON.stringify({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        }),
      ),
    0,
  );
}

/**
 * The tokens a session served commands carries fewer than one served the same
 * tools as tools: each bridged tool's text (`appToolTextTokens`), less the
 * command lines served in their place. Undercounting the schemas keeps the
 * summary point this lowers from falling below where a tools session would
 * summarize.
 */
export function unservedToolTokens(held: readonly HeldAppTool[], note: string | undefined): number {
  return Math.max(0, appToolTextTokens(held) - (note ? estimateTokens(note) : 0));
}
