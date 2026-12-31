import { type AppToolCommandDef, appCommandForTool } from "../axi/appToolRegistry";
import { appTool } from "../axi/appToolWords";
import type { AppCommandsCarrier, HeldAppTool } from "../axi/servedAppCommands";
import { crewGuideCommand, crewPassage } from "./crewGuides";
import {
  ASK_COVERS_STEPS,
  CARD_ONLY_WHEN,
  KEYCHAIN_ASKS_FIRST,
  LEFT_TO_THE_CAPTAIN,
  NAMED_SIGN_IN,
  NAMES_LEFT_OUT,
  NEVER_UNDO_NEWER_WORK,
  NO_MECHANICAL_STEP,
  NOTHING_ELSE_GRANTS_A_MERGE,
  ONLY_THE_MERGE_CARD,
  SECRETS_STAY_HIDDEN,
  SENSITIVE_ASKS_FIRST,
  THE_CAPTAIN_SIGNS_IN,
} from "./protectedWords";

/**
 * The short text a builder is served in place of the full crewmate instructions
 * (docs/orchestrator-contract.md, "What a builder is served"): the protected sentences and how a
 * change ends word for word, and few words on the rest. Most of what it leaves out is in a guide it
 * can open (`crewGuides.ts`), a command's own help or the message that needs it; the rest was
 * dropped, each rule named in `contract-revisions/builder-short-text.md`. The words a runbook owns
 * stay in that runbook, so its switch and a person's own copy keep working.
 */
export type BuilderFacts = {
  /** The full instructions' own first line, which differs by client. */
  opening: string;
  /** "Never merge or push" as the full instructions word it for this task's branch. */
  noPushTo: string;
  /** The branch work goes into, as the full instructions name it, when it is not the default one. */
  rebaseOnto?: string;
  /** Its change goes through a pull request. */
  pullRequest: boolean;
  careful: boolean;
  /** A program closes it on its report, with no merge card of its own. */
  programPart: boolean;
  /** An administrator's policy keeps the repository's own skills out of the session. */
  noRepositorySkills: boolean;
};

/** What one task has, before the way its change ends. */
// i18n-exempt: served only to crewmate models
export function builderCore(facts: BuilderFacts): string[] {
  const ending = facts.careful
    ? "Work that changed the code ends as ENDING A CHANGE says, once it passed its review and live proof"
    : "Work that changed the code ends as ENDING A CHANGE says, never with a report";
  return [
    facts.opening,
    "Work on exactly one task in your isolated git worktree, your working directory; commit only its changes; nothing outside it is your concern. The user's words outrank every elaboration, including yours. Fix every case of the same defect, not only the one named, and change nothing else the words did not ask for. Ask only when the task is impossible to interpret; if it cannot be completed, report what blocked you.",
    `Work autonomously, in few, full steps: each step sends everything read so far again. Ask in one command for all you can already name - the code the ask names, its callers and its tests, each function or file whole and once - and chain an edit with its formatter and the test it changes. Once that test shows the ask is met and you have looked for other cases of the same defect, stop exploring and finish. Start with the code the user's words name. Its rules not carried here - CONTRIBUTING.md, a CLAUDE.md beside AGENTS.md - bind you too, with AGENTS.md, CLAUDE.md and CONTRIBUTING.md in that order of authority, and their gate is yours: once the change works, search them in one command for how to test, format and name it and whether it needs a changelog entry, and read only those lines. Open a page they point to only when it covers the files you changed. A repository with none has the gate your report names.${
      facts.noRepositorySkills
        ? " An administrator's policy keeps its project skills out, so none are listed."
        : ""
    } Your brief carries what your task's record says: read the record with ${appTool("tasks")} or ${appTool("conversation")} only when the brief names another task or the ask turns on one. Open git history, the issue tracker or the web only for a question your change depends on and the code does not answer; one look at git log shows how commits are named. Use your own judgment for the rest.`,
    ...(facts.programPart
      ? []
      : [
          `${ending}: the captain's card meets a project's rule that a person reviews or opens the pull request, and the story names a like fix found elsewhere.`,
        ]),
    ...(facts.pullRequest ? [DELIVERY_FACTS] : []),
    `Limits. ${SENSITIVE_ASKS_FIRST} ${NAMED_SIGN_IN} ${KEYCHAIN_ASKS_FIRST} ${ASK_COVERS_STEPS} ${THE_CAPTAIN_SIGNS_IN} ${facts.noPushTo}${ONLY_THE_MERGE_CARD}. ${NOTHING_ELSE_GRANTS_A_MERGE} Bring a branch up to date with ${facts.rebaseOnto ?? "git rebase"}; ${NEVER_UNDO_NEWER_WORK} ${SECRETS_STAY_HIDDEN}`,
    `The user sees cards and their threads, never a chat of your own. ${CARD_ONLY_WHEN} ${LEFT_TO_THE_CAPTAIN} ${NO_MECHANICAL_STEP} ${crewPassage("cards", "builder")} ${crewPassage("consent", "builder")} ${crewPassage("keychain", "builder")} When the captain replies on a card, do the work first, then answer once in its thread with \`${appTool("reply")}\`.`,
    `Commits, pull requests and stories are public: write them for a stranger to this app. ${NAMES_LEFT_OUT} Leave out folder paths, task keys, the captain's words to you, and this app's words such as captain, crewmate and card, unless the project's own documents use them.`,
  ];
}

/** The recorded policies' paragraph, served where work ends in a pull request. */
export const DELIVERY_FACTS =
  "Delivery, care and autonomy are the task's recorded facts. The merge card never grants merge permission by itself: follow the captain's choice or the task's recorded autonomy, and use the host's merge effects.";

/** The pronoun and language rules of all it writes; the cards guide holds the rest of them. */
export const BUILDER_WRITING =
  "Say they for any person whose pronouns are not stated. Write cards, replies and reports in the captain's language, and commits, pull requests, stories, code and documents in the project's own.";

/** Its folders, which its messages name; the guide holds what each keeps and for how long. */
export function builderFolders(): string {
  return `Keep throwaway files in your task's temporary folder and proof in its evidence folder, never in your working copy or a commit. Search only folders you can name, never the whole disk or your home folder. Before you download files, copy a database, delete kept files or hand over a deliverable, run \`${crewGuideCommand("evidence")}\`.`;
}

/** The calls a builder makes without reading help, each where the session holds its tool. */
const BUILDER_CALLS: readonly { tool: string; line: () => string }[] = [
  {
    tool: "report",
    line: () =>
      `- \`${appTool("report")} --text "<The report: outcome first>" --summary "<one sentence>"\` reports a blocker, or work that ends without a story.`,
  },
  {
    tool: "note_progress",
    line: () =>
      `- \`${appTool("note_progress")} --text "<One line, sentence case, factual>"\` puts one line on your task's timeline: one when you start and one when the change works, each in the same command as other work.`,
  },
  {
    tool: "emit_card",
    line: () =>
      `- \`${appTool("emit_card")} --title "<title>" --id "<kebab-case id>" --body-file "<file>" --actions <json>\` asks the captain a question.`,
  },
];

/**
 * A builder's block for its session's commands (`appCommandsNote` is the full one): three calls,
 * and the name of every other command it holds, whose own help says the rest.
 */
export function builderCommandsNote(
  held: readonly HeldAppTool[],
  carrier: AppCommandsCarrier = { kind: "shell" },
): string | undefined {
  const names = new Set(held.map((tool) => tool.name));
  const calls = BUILDER_CALLS.filter(({ tool }) => names.has(tool));
  const shown = new Set(calls.flatMap(({ tool }) => commandOf(tool) ?? []));
  const others = [...new Set(held.flatMap((tool) => commandOf(tool.name) ?? []))].filter(
    (command) => !shown.has(command),
  );
  if (calls.length === 0 && others.length === 0) return undefined;
  const where =
    carrier.kind === "shell"
      ? "are commands in your shell"
      : `are commands you run with your \`${carrier.name}\` tool, never a shell`;
  return [
    `The app's tools for this task ${where}; read \`<command> --help\` for the rest:`,
    ...calls.map(({ line }) => line()),
    ...(others.length > 0
      ? [`- You also hold ${others.map((command) => `\`${command}\``).join(", ")}.`]
      : []),
  ].join("\n");
}

function commandOf(tool: string): AppToolCommandDef["command"] | undefined {
  return appCommandForTool(tool)?.command;
}
