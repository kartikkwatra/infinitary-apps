import type { ChangePresentationDraft } from "../../../src/shared/changePresentation";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import { browserShellMessages } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { providerMessages } from "../providerRequest";
import { MOCK_GITHUB_STORY, mockStory } from "./changeStory";
import { FORMAL_RULE } from "./formalVerificationStory";
import { mergeShellCall } from "./mergeShell";

/**
 * A scripted crewmate on a local project shows one merge card far longer
 * than a laptop's window, and shows it again with one more line after the
 * captain's reply. A second crewmate shows a short note to page to. It is a
 * hermetic replay of the host's part, not a claim about a live model.
 */
export const LONG_CARD_MARKER = "show the long meter merge card";
export const LONG_CARD_TITLE =
  "fix: saved meter readings load back whole after the meter restarts part way";
export const LONG_CARD_REPLY = "Say how the gauge behaves too.";
/** The line the shown-again card adds. */
export const LONG_CARD_ADDED = "The gauge keeps its last reading while the meter restarts.";
/** A line far enough down the story to read on to. */
export const LONG_CARD_LATE = "Reading 24 keeps its unit, its time and the meter it came from.";

export const SHORT_CARD_MARKER = "show the short meter note";
export const SHORT_CARD_TITLE = "The meter lamp is green again";
export const SHORT_CARD_TEXT = "The lamp now turns green once the first reading is saved.";

type Story = typeof MOCK_GITHUB_STORY & Partial<ChangePresentationDraft>;
const story = (added: readonly string[], part: string): Story => ({
  ...MOCK_GITHUB_STORY,
  why: ["A meter that restarts part way through a save should still load every reading back."],
  whatChanged: [...added, "Every saved reading keeps its unit, its time and its meter."],
  whatChangedPart: part,
  checked: [{ check: "Meter unit tests", result: "12 of 12 passed three runs in a row." }],
  sections: [{ id: "formal-verification", data: { rules: [FORMAL_RULE] } }],
});

/** What changed as the card draws it, from a file in the crewmate's card body folder. */
const changedPart = (added: readonly string[]) =>
  `<ul>${[
    ...added,
    ...Array.from(
      { length: 30 },
      (_, i) => `Reading ${i + 1} keeps its unit, its time and the meter it came from.`,
    ),
  ]
    .map((line) => `<li>${line}</li>`)
    .join("")}</ul>`;

export const laptopCards: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (isFirstmate || !wantsStream) return undefined;
    if (latestUserTail.includes(SHORT_CARD_MARKER) && !hasToolResults)
      return {
        calls: [
          {
            name: "emit_card",
            args: { title: SHORT_CARD_TITLE, body: `<p>${SHORT_CARD_TEXT}</p>` },
          },
        ],
      };
    if (!body.includes(LONG_CARD_MARKER)) return undefined;
    const { readings, pending } = browserShellMessages(providerMessages(body));
    if (pending) return { text: "" };
    const replied = readings.findLastIndex(
      (message) => message.role === "user" && message.text.includes(LONG_CARD_REPLY),
    );
    const results = readings
      .slice(replied >= 0 ? replied + 1 : 0)
      .flatMap((message) => (message.role === "tool" ? [message.text] : []));
    const file = replied >= 0 ? "gauge" : "meter";
    const added = replied >= 0 ? [LONG_CARD_ADDED] : [];
    const bodies = body.match(
      /Your card body folder is ([^(]+) \(create it if it is missing\)/,
    )?.[1];
    if (!bodies) throw new Error("The long card needs the card body folder");
    const part = `${bodies}/${file}-change.html`;
    const steps: ScriptedCall[] = [
      mergeShellCall(
        body,
        `mkdir -p '${bodies}' && printf '%s' '${changedPart(added)}' > '${part}' && printf '${file}\\n' > ${file}.txt && git add ${file}.txt && git commit -m 'fix: keep the ${file} file' && git rev-parse main HEAD`,
      ),
      {
        name: "show_merge_card",
        args: {
          id: "merge-long-meter",
          after: "continue",
          story: mockStory(LONG_CARD_TITLE, results[0], story(added, part)),
          ...(replied >= 0
            ? {
                since_seen: "I added how the gauge behaves.",
                reply: "The card now says how the gauge behaves.",
                answers_message: 1,
              }
            : {}),
        },
      },
      { name: "report", args: { text: `The ${file} change's merge card is up.` } },
    ];
    const next = steps[results.length];
    return next ? { calls: [next] } : { text: "Waiting for the captain." };
  };
