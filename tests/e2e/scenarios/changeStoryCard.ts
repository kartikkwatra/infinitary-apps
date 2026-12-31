import { RISK_DIMENSIONS } from "@shared/risk";
import { ACCEPTED_ROW } from "../../helpers/liveValidation";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import { FIX_KIND_MARKER, REVIEWED_TIER_PROMPT_MARKER, type Scenario } from "../mockProvider";
import { servedInstructions } from "../providerRequest";
import { mergeShellCall, mergeShellTurn } from "./mergeShell";

/**
 * INF-18951 and INF-21966's approved plan: a crewmate ends its change, an
 * ordinary one, a pushed one, one with a required section and a Careful one,
 * with the one command its instructions write out. The scripted crewmate copies that
 * command from the prompt the app served it, puts its own words in the
 * fields the command shows and runs it in its shell; another runs the
 * retired six-field command. It is a hermetic replay of the host's part, not
 * a claim that a live model copies the command.
 */
export const STORY_MARKER = "end the meter change with its story";
export const SLIP_MARKER = "end the meter change after two slips";
export const SECTION_MARKER = `end the meter change with its rule, ${FIX_KIND_MARKER}`;
/** Short on purpose: a task's title is cut at 64 characters, the project's name included. */
export const CAREFUL_MARKER = `end the meter with care, ${REVIEWED_TIER_PROMPT_MARKER}`;
/** Sent to the Careful crewmate once its review and live proof are accepted. */
export const CAREFUL_PASSED_MARKER = "the meter review passed, so end its change";
export const PUSHED_MARKER = "push the meter change and end it with its story";
export const OLD_WORDS_MARKER = "end the meter change in the old words";

export const STORY_TITLE = "fix(meter): read the true value";
export const SLIP_TITLE = "fix(meter): read it on the second try";
export const SECTION_TITLE = "fix(meter): keep the unit";
export const CAREFUL_TITLE = "fix(meter): bill the true value";
export const PUSHED_TITLE = "fix(meter): send the true value";
export const OLD_WORDS_TITLE = "fix(meter): show the true reading";
export const STORY_OPEN = "The gauge beside the meter still reads high.";
/** A change that leaves two findings open: one nobody has, and one a task filed earlier holds. */
export const FOUND_STORY_MARKER = "end the meter change with two findings open";
export const FOUND_STORY_TITLE = "fix(meter): show the used units";
export const FOUND_NEW_OPEN = "The needle sticks at zero after a restart.";
export const FOUND_HELD_OPEN = "The meter's log rotates a day late.";
export const FOUND_NEW_TASK = "Free the stuck needle";
export const FOUND_HELD_TASK = "Rotate the meter's log on time";

export const NO_RULE_REASON =
  "This change corrects one number, so no rule must hold in every case.";

/** The story in the words today's full form gave for this change, less the versions the app reads. */
export const STORY = {
  why: ["The meter read high, so its bill was wrong."],
  whatChanged: ["The meter's reading matches what was used."],
  before: ["The meter read 12 units for 10 used."],
  after: ["The meter reads 10 units for 10 used."],
  noPicture: "This disposable git change has no visible interface.",
  checked: [{ check: "Meter test", result: "3 passed, and one failed before the fix." }],
  verification: ["Checked the committed meter change."],
  risk: Object.fromEntries(
    RISK_DIMENSIONS.map((dimension) => [
      dimension,
      dimension === "behavior"
        ? { level: "medium", why: "Every reading changes." }
        : { level: "low", why: "Only the meter's own file." },
    ]),
  ) as Record<string, { level: string; why?: string }>,
  unfinished: [STORY_OPEN],
};
const OLD_WORDS = {
  title: OLD_WORDS_TITLE,
  why: STORY.why[0],
  changed: STORY.whatChanged,
  checked: STORY.checked,
  risk: {
    ...Object.fromEntries(RISK_DIMENSIONS.map((dimension) => [dimension, "low"])),
    behavior: "medium: Every reading changes.",
  },
  open: STORY.unfinished,
};

const SERVED = /(infinitary-change-axi merge-card [^\n]*<<'STORY'\n)([\s\S]*?)(\nSTORY\n\)")/;

/** The fields of the story the prompt writes out, with the command around it. */
function servedCommand(body: string) {
  const [, open, example, close] = servedInstructions(body).match(SERVED) ?? [];
  if (!open || !example || !close) throw new Error("The prompt writes out no story command.");
  return { open, close, example: JSON.parse(example) as Record<string, unknown> };
}

/** The served command as the prompt writes it, holding this story and no field it does not show. */
function served(body: string, story: object): string {
  const { open, close, example } = servedCommand(body);
  const unshown = Object.keys(story).filter((field) => !(field in example));
  if (unshown.length) throw new Error(`The served story shows no ${unshown.join(", ")}`);
  return `${open}${JSON.stringify(story)}${close}`;
}

/** The section the served command says this task needs, answered with the change's reason. */
function neededSection(body: string) {
  const [asked] = (servedCommand(body).example.sections ?? []) as { id: string }[];
  const id = asked?.id.split(" or ").find((each) => each.endsWith("-none"));
  if (!id) throw new Error("The served story names no section for a change with no rule.");
  return { id, data: { reason: NO_RULE_REASON } };
}

const change = (body: string, title: string, after: string[] = []) =>
  mergeShellCall(
    body,
    [
      "printf 'export const meter = 1;\\n' > meter.ts",
      "git add meter.ts",
      `git commit -q -m '${title}'`,
      "git rev-parse main HEAD",
      ...after,
    ].join(" && "),
  );

/**
 * The first mate woken by the report whose story leaves the two findings
 * open: it files the one nobody has and names the task that holds the other,
 * each time with the change the ask names. An ask naming none is answered
 * with none.
 */
function answerFindings(body: string, asked: string): ScriptedCall[] {
  const change = asked.match(/found_on ([\w-]+)/)?.[1];
  const holder = body.match(/Planned ([\w-]+) \\+"Rotate the meter/)?.[1];
  if (!holder) throw new Error("The first mate never filed the task that holds a finding.");
  return [
    {
      name: "create_task",
      args: {
        title: FOUND_NEW_TASK,
        goal: "The needle moves after a restart.",
        ...(change ? { found_on: change } : {}),
      },
    },
    ...(change ? [{ name: "update_task" as const, args: { task: holder, found_on: change } }] : []),
  ];
}

export const changeStoryCard: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (isFirstmate && wantsStream && latestUserTail.includes(FOUND_NEW_OPEN))
      return hasToolResults
        ? { text: "Both findings have a task." }
        : { calls: answerFindings(body, latestUserTail) };
    if (isFirstmate || !wantsStream) return undefined;
    const run = (story: object) => mergeShellCall(body, served(body, story));
    const story = (title: string, extra: object = {}) => ({ title, ...STORY, ...extra });
    const { why: _reason, ...unreasoned } = STORY.risk.deps ?? {};
    const steps: Record<string, (() => ScriptedCall)[]> = {
      [STORY_MARKER]: [() => change(body, STORY_TITLE), () => run(story(STORY_TITLE))],
      [SLIP_MARKER]: [
        () => change(body, SLIP_TITLE),
        () => run(story(SLIP_TITLE, { risk: { ...STORY.risk, deps: unreasoned } })),
        () =>
          run(story(SLIP_TITLE, { checked: [{ ...STORY.checked[0], outcome: "It went well." }] })),
        () => run(story(SLIP_TITLE)),
      ],
      [SECTION_MARKER]: [
        () => change(body, SECTION_TITLE),
        () => run(story(SECTION_TITLE)),
        () => run(story(SECTION_TITLE, { sections: [neededSection(body)] })),
      ],
      // Read before the marker its task began with, which the same conversation still holds.
      [CAREFUL_PASSED_MARKER]: [
        () => run(story(CAREFUL_TITLE, { validationRows: [ACCEPTED_ROW] })),
      ],
      [CAREFUL_MARKER]: [() => change(body, CAREFUL_TITLE)],
      [PUSHED_MARKER]: [
        () => change(body, PUSHED_TITLE, ["git push --quiet origin HEAD"]),
        () => run(story(PUSHED_TITLE)),
      ],
      [FOUND_STORY_MARKER]: [
        () => change(body, FOUND_STORY_TITLE),
        () => run(story(FOUND_STORY_TITLE, { unfinished: [FOUND_NEW_OPEN, FOUND_HELD_OPEN] })),
      ],
      [OLD_WORDS_MARKER]: [
        () => change(body, OLD_WORDS_TITLE),
        () =>
          mergeShellCall(
            body,
            `infinitary-change-axi merge-card --id merge-change --short-story "$(cat <<'STORY'\n${JSON.stringify(OLD_WORDS)}\nSTORY\n)"`,
          ),
      ],
    };
    const marker = Object.keys(steps).find((words) => body.includes(words));
    if (!marker) return undefined;
    const { results, pending } = mergeShellTurn(body, marker);
    if (pending) return { text: "" };
    const next = steps[marker]?.[results.length];
    return next ? { calls: [next()] } : { text: "Waiting for the captain." };
  };
