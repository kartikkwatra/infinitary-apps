import { readFileSync } from "node:fs";
import { completionCardBody } from "../../helpers/completionCard";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { calledTool } from "../providerRequest";

/**
 * Two changes a crewmate makes to several of the captain's own items in their
 * workspace, each with one note of it (docs/listing-share.md, "Offered when a
 * change is finished"). A replay of the host's part: the same tools a panel
 * build calls, from its edits to its saved report.
 */
type AskedChange = {
  asked: string;
  title: string;
  /** What its note and report say it did. */
  report: string;
  note: string;
  /** The line it adds to each file. */
  added: string;
  before: string;
  after: string;
  /** The closing line the first mate settles the task with, which the app adds to the note. */
  settled: string;
};
export const DATE_CHANGE: AskedChange = {
  asked: "show the date on my clocks and in my reading desk",
  title: "Show the date",
  report: "The clocks and the reading desk show the date.",
  note: "Your clocks and reading desk show the date",
  added: "// The date below the time.",
  before: "They showed the time alone.",
  after: "They show the date below it.",
  settled: "The date shows on both now.",
};
export const SECONDS_CHANGE: AskedChange = {
  asked: "show seconds on my clocks and in my reading desk",
  title: "Show seconds",
  report: "The clocks and the reading desk show seconds.",
  note: "Your clocks and reading desk show seconds",
  added: "// Seconds beside the minutes.",
  before: "They stopped at the minute.",
  after: "They show seconds now.",
  settled: "Seconds show on both now.",
};
/** In the order they are asked: a turn that also recalls the first is about the second. */
const CHANGES = [DATE_CHANGE, SECONDS_CHANGE];
const goalOf = ({ asked }: AskedChange) => `Do what was asked: ${asked}`;
/** Each file a change adds its line to, and the file it starts from. */
export const CHANGED_FILES = {
  "tokyo-clock/panel.tsx": "tests/fixtures/personal-skills/tokyo-clock/panel.tsx",
  "osaka-clock/panel.tsx": "tests/fixtures/personal-skills/tokyo-clock/panel.tsx",
  "runbooks/reading-desk/reading/panel.tsx": "tests/fixtures/panel-cards/reading-list/panel.tsx",
} as const;
/** What the second share says while its crewmate works on; the first runs the Share runbook's own replay. */
const RUNBOOK_SHARE = `Share the captain's runbook`;

const calls = (...scripted: ScriptedCall[]) => ({ calls: scripted });

export const changeSharedItems: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!wantsStream) return undefined;
    if (isFirstmate) {
      if (hasToolResults) return undefined;
      const reported = /reported on task ([\w-]+)/.exec(latestUserTail)?.[1];
      const done = CHANGES.findLast(({ report }) => latestUserTail.includes(report));
      if (reported && done)
        return calls({
          name: "settle_task",
          args: {
            task_id: reported,
            mode: "done",
            why: "finished",
            evidence: "its report saved the changed files",
            closing_sentence: done.settled,
          },
        });
      const wanted = CHANGES.findLast(({ asked }) => latestUserTail.includes(asked));
      if (!wanted) return undefined;
      return calls({
        name: "spawn_crewmate",
        args: {
          title: wanted.title,
          goal: goalOf(wanted),
          user_words: wanted.asked,
          personal_ui: true,
        },
      });
    }
    if (body.includes(RUNBOOK_SHARE)) {
      if (calledTool(body, "report")) return { text: "The files are being read." };
      return calls({
        name: "report",
        args: {
          text: "Reading the runbook's files.",
          summary: "Reading the runbook's files.",
          check_back: { minutes: 60, waiting_for: "the files to be read" },
        },
      });
    }
    const change = CHANGES.findLast((each) => body.includes(goalOf(each)));
    if (!change) return undefined;
    if (!calledTool(body, "write"))
      return calls(
        ...Object.entries(CHANGED_FILES).map(([path, from]) => ({
          name: "write" as const,
          args: { path, content: `${readFileSync(from, "utf8")}\n${change.added}\n` },
        })),
      );
    if (!calledTool(body, "lint_panel")) return calls({ name: "lint_panel", args: {} });
    if (!calledTool(body, "emit_card"))
      return calls({
        name: "emit_card",
        args: {
          title: change.note,
          answering: true,
          body: completionCardBody(
            `<p>You asked to ${change.asked}.</p>`,
            `<p>${change.report}</p>`,
            `<p>${change.before}</p>`,
            `<p>${change.after}</p>`,
          ),
        },
      });
    if (!calledTool(body, "report"))
      return calls({ name: "report", args: { text: change.report } });
    return { text: "done" };
  };
