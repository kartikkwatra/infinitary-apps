import type { ChangePresentationDraft } from "../../../src/shared/changePresentation";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { MOCK_GITHUB_STORY, mockStory } from "./changeStory";
import { mergeShellCall, mergeShellTurn } from "./mergeShell";

/**
 * INF-8227 and INF-8259: a scripted crewmate on a local project commits and
 * shows its merge card with a story whose sections, declared by the
 * Formal verification runbook, name what formal verification found: one
 * rule checked by a property test, or no rule and why. A third shows its
 * card first with no section while the runbook is on, is refused, and shows
 * it again with its no-rule section. A fourth shows the rule again, in the
 * data shape older builds send, for a window in another language. A fifth shows the rule while a person's copy
 * of the runbook with an edited card template is on. A sixth gives a
 * section of its own, written to its card body folder, beside the no-rule
 * section that copy asks an implement task for. A hermetic replay
 * of the host's part, not a claim that a live model writes a good rule.
 */
export const FORMAL_RULE_MARKER = "show the meter card with its checked rule";
export const FORMAL_NO_RULE_MARKER = "show the meter card with no rule";
export const FORMAL_ASKED_MARKER = "show the meter card the guidance asks about";
export const FORMAL_WORDED_MARKER = "show the translated meter card";
export const FORMAL_COPY_MARKER = "show the meter card under my own runbook";
export const FREE_SECTION_MARKER = "show the meter card with a load test of its own";

export const FORMAL_RULE_TITLE = "fix: saved meter readings load back whole";
export const FORMAL_NO_RULE_TITLE = "fix: the meter label reads Reading";
export const FORMAL_ASKED_TITLE = "fix: the meter label keeps its unit";
export const FORMAL_WORDED_TITLE = "fix: saved meter readings keep their unit";
export const FORMAL_COPY_TITLE = "fix: saved meter readings round trip";
export const FREE_SECTION_TITLE = "perf: the meter answers under load";

const FREE_SECTION = {
  title: "Load test",
  card: "<p>Held 200 readings a second for ten minutes with no reading lost.</p>",
  text: ["Held 200 readings a second for 10 minutes with no reading lost."],
};

/** The rule in the list shape INF-8540's approved plan added. */
export const FORMAL_RULE = {
  rule: "Loading a saved meter reading gives back exactly the reading that was saved, unit included.",
  conditions: ["The reading's number is the same.", "The reading's unit is the same."],
  method: "property" as const,
  cases: 2000,
  seed: "20261201",
  eachCase: "A reading of 0 to 10,000 in liters, gallons or cubic meters, saved and loaded back.",
  breaks: ["Dropping the unit on save", "Rounding the reading to a whole number"],
  unknown: ["Readings saved by an earlier version of the meter."],
  test: "src/meter/readings.test.ts",
};
/** The same rule in the earlier sentence shape, which a work computer on an older build still sends. */
export const FORMAL_RULE_EARLIER = {
  rule: FORMAL_RULE.rule,
  method: "property" as const,
  cases: 2000,
  seed: "20261201",
  breakCheck: "Dropping the unit on save failed 37 of 2,000 cases, then the code was restored.",
  unchecked: "Readings saved by an earlier version of the meter.",
};
export const FORMAL_NO_RULE_REASON =
  "This change only renames a label, so no rule must hold in every case.";

type Story = typeof MOCK_GITHUB_STORY & Partial<ChangePresentationDraft>;
const NO_RULE: Story = {
  ...MOCK_GITHUB_STORY,
  checked: [{ check: "Labels", result: "The catalog check passed." }],
  sections: [{ id: "formal-verification-none", data: { reason: FORMAL_NO_RULE_REASON } }],
};
const RULE: Story = {
  ...MOCK_GITHUB_STORY,
  checked: [{ check: "Meter unit tests", result: "12 of 12 passed three runs in a row." }],
  sections: [{ id: "formal-verification", data: { rules: [FORMAL_RULE] } }],
};
const EARLIER: Story = {
  ...RULE,
  sections: [{ id: "formal-verification", data: { rules: [FORMAL_RULE_EARLIER] } }],
};
const STORIES: Record<string, { title: string; file: string; stories: Story[]; free?: boolean }> = {
  [FORMAL_RULE_MARKER]: { title: FORMAL_RULE_TITLE, file: "reading", stories: [RULE] },
  [FORMAL_NO_RULE_MARKER]: { title: FORMAL_NO_RULE_TITLE, file: "label", stories: [NO_RULE] },
  // The first story says nothing of formal verification; the second answers the refusal.
  [FORMAL_ASKED_MARKER]: {
    title: FORMAL_ASKED_TITLE,
    file: "unit",
    stories: [{ ...MOCK_GITHUB_STORY, checked: NO_RULE.checked }, NO_RULE],
  },
  [FORMAL_WORDED_MARKER]: { title: FORMAL_WORDED_TITLE, file: "worded", stories: [EARLIER] },
  [FORMAL_COPY_MARKER]: { title: FORMAL_COPY_TITLE, file: "copy", stories: [RULE] },
  [FREE_SECTION_MARKER]: { title: FREE_SECTION_TITLE, file: "load", stories: [], free: true },
};

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export const formalVerificationStory: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream) return undefined;
    const marker = Object.keys(STORIES).find((each) => body.includes(each));
    const chosen = marker ? STORIES[marker] : undefined;
    if (!marker || !chosen) return undefined;
    const { results, pending } = mergeShellTurn(body, marker);
    if (pending) return { text: "" };
    const card = (story: Story): ScriptedCall => ({
      name: "show_merge_card",
      args: { id: `merge-${chosen.file}`, story: mockStory(chosen.title, results[0], story) },
    });
    // The crewmate's own section is an HTML file in its card body folder.
    const bodies = body.match(
      /Your card body folder is ([^(]+) \(create it if it is missing\)/,
    )?.[1];
    const freeBody = bodies && `${bodies}/load-test.html`;
    if (chosen.free && !freeBody) throw new Error("The free section needs the card body folder");
    const free: Story = {
      ...MOCK_GITHUB_STORY,
      sections: [
        ...(NO_RULE.sections ?? []),
        {
          title: FREE_SECTION.title,
          place: "checked",
          body: freeBody ?? "",
          text: FREE_SECTION.text,
        },
      ],
    };
    const [first, retry] = chosen.free ? [free] : chosen.stories;
    if (!first) return undefined;
    const writeBody =
      chosen.free && bodies
        ? `mkdir -p ${quote(bodies)} && printf '%s' ${quote(FREE_SECTION.card)} > ${quote(freeBody ?? "")} && `
        : "";
    const steps: ScriptedCall[] = [
      mergeShellCall(
        body,
        `${writeBody}printf '${chosen.file}\\n' > ${chosen.file}.txt && git add ${chosen.file}.txt && git commit -m '${chosen.title}' && git rev-parse main HEAD`,
      ),
      card(first),
      // Only a refusal of the first story is answered with the second.
      ...(retry &&
      results[1]?.includes("Refused") &&
      results[1].includes("formal-verification-none")
        ? [card(retry)]
        : []),
      {
        name: "report",
        args: { text: `The ${chosen.file} change is committed and its merge card is up.` },
      },
    ];
    const next = steps[results.length];
    return next ? { calls: [next] } : { text: "Waiting for the captain." };
  };
