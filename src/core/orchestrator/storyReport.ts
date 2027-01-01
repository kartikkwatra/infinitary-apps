import { createHash } from "node:crypto";
import type { ChangePresentation } from "@shared/changePresentation";
import { RISK_DIMENSIONS, RISK_WORDS } from "@shared/risk";
import { appTool } from "../axi/appToolWords";
import type { TaskService } from "../tasks/taskService";
import type { MergeCardStop } from "./mergeCardSteps";

/** A change story as the crewmate's final report, under the report's five headings, in its own words. */
export function storyReport(story: ChangePresentation): { text: string; summary: string } {
  const list = (lines: string[]) => lines.map((line) => `- ${line}`).join("\n");
  const checked = (story.checked ?? []).map(({ check, result }) => `${check}: ${result}`);
  const verified = [...checked, ...story.verification];
  const raised = RISK_DIMENSIONS.filter((key) => story.risk[key].level !== "low").map(
    (key) => `${RISK_WORDS[key].label}, ${story.risk[key].level}: ${story.risk[key].why}`,
  );
  const [first = story.title] = story.whatChanged;
  // i18n-exempt: read by the first mate, as every report is
  const low = "Low in every dimension.";
  // i18n-exempt: read by the first mate, as every report is
  const none = "Nothing left open.";
  // i18n-exempt: read by the first mate, as every report is
  const sections = [
    ["Intent", story.why.join("\n\n")],
    ["What changed", list(story.whatChanged)],
    ["Verified", list(verified)],
    ["Risk", raised.length ? list(raised) : low],
    ["Not done", story.unfinished.length ? list(story.unfinished) : none],
  ];
  const text = sections.map(([heading, body]) => `## ${heading}\n\n${body}`).join("\n\n");
  return { text, summary: first };
}

/** What a story's report says at its version, alike for each revision that reports the same. */
const reportDigest = (story: ChangePresentation): string =>
  createHash("sha256")
    .update(`${story.head}\n${storyReport(story).text}`)
    .digest("hex");

/**
 * Whether a stop leaves the crewmate something to do or to tell: only a wait
 * on checks leaves nothing, since the app wakes it. For a sign-in, a closed
 * request, a review or open work the answer asks it to report that stop,
 * which the story does not name.
 */
function stillAtWork(stop: MergeCardStop | undefined): boolean {
  return stop !== undefined && stop.by !== "checks";
}

/**
 * Ends a change with one telling (docs/forge.md, "The change story"): once
 * nothing is left for the crewmate, its story is recorded as its
 * report, once for its words at a version, and what it leaves open goes to the first mate
 * to file. Answers what the crewmate is told, empty when nothing was due,
 * and whether the story now stands as its report.
 */
export async function reportFromStory(
  tasks: TaskService,
  taskId: string,
  ended: { branch?: string | undefined; stop?: MergeCardStop | undefined },
  record: (
    text: string,
    summary: string,
    declared?: { needsFirstmate: string },
  ) => string | Promise<string>,
): Promise<{ said: string; reported: boolean }> {
  const nothing = { said: "", reported: false };
  // A walk that names no story's branch has none to report: the task's
  // current change may be another branch with a story of its own.
  if (stillAtWork(ended.stop) || !ended.branch) return nothing;
  const ledger = tasks.delivery.changePresentation(taskId, ended.branch);
  const story = ledger?.revisions.at(-1);
  if (!story) return nothing;
  // i18n-exempt: served to the crewmate in show_merge_card's answer
  const isReport = ` Story revision ${story.revision} is your report, recorded for the first mate: send no other for this change.`;
  const before = ledger?.reported;
  const { text, summary } = storyReport(story);
  const digest = reportDigest(story);
  // A later revision can report the same words, such as one with the proof accepted since.
  const told = ledger?.revisions.find(({ revision }) => revision === before?.revision);
  const said = before?.said ?? (told && reportDigest(told));
  if (before && (before.revision >= story.revision || said === digest))
    return { said: isReport, reported: true };
  const open = story.unfinished.filter((line) => !before?.open.includes(line));
  const key = tasks.get(taskId)?.key || taskId;
  try {
    await record(
      text,
      summary,
      open.length
        ? {
            // i18n-exempt: read by the first mate
            needsFirstmate: `File what this change leaves open with found_on ${key}, or pass found_on ${key} on the task that already has it; a remark with nothing to do files nothing: ${open.join("; ")}`,
          }
        : undefined,
    );
  } catch (caught) {
    // i18n-exempt: served to the crewmate in show_merge_card's answer
    const said = ` The story could not be recorded as your report (${caught instanceof Error ? caught.message : String(caught)}): send it with ${appTool("report")}.`;
    return { said, reported: false };
  }
  const reported = { revision: story.revision, open: story.unfinished, said: digest };
  tasks.delivery.updateChangePresentation(
    taskId,
    (current) => ({ ...(current ?? ledger), reported }) as typeof ledger & object,
    ended.branch,
  );
  // i18n-exempt: served to the crewmate in show_merge_card's answer
  const filed = open.length ? " The first mate files what it leaves open." : "";
  return { said: `${isReport}${filed}`, reported: true };
}
