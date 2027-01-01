import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario, ScenarioAnswer } from "../mockProvider";
import { calledTool, findCrewTaskId } from "../providerRequest";
import { WITHDRAW_REASON } from "./endedCardPicks";

/**
 * A first mate that withdraws its question about a task and asks it again on
 * a new card, in one turn (INF-19801's approved plan, part carry-picks: a
 * person's unsent picks on eight withdrawn cards had to be made again). The
 * captain's message names the card to withdraw; the new one asks for the
 * harbour and the extras as before, and for the boat with one more to pick.
 * Two cards named together are both withdrawn for the one new card.
 */
export const ASK_AGAIN_PROMPT = "ask me again about the card";
export const SURVEY_TASK = "survey01";

export const HARBOURS = ["North Basin", "South Basin"] as const;
export const BOATS = ["Pilot boat", "Survey launch"] as const;
export const MORE_BOATS = [...BOATS, "Tug"] as const;
export const EXTRAS = ["Tide table", "Depth chart"] as const;

const slug = (label: string) => label.toLowerCase().replaceAll(" ", "-");
const radios = (name: string, legend: string, options: readonly string[]) =>
  `<fieldset data-inf-options-only><legend>${legend}</legend>${options
    .map(
      (label) =>
        `<label><input type="radio" name="${name}" value="${slug(label)}" required> ${label}</label>`,
    )
    .join("")}</fieldset>`;

/** The survey's three questions: the extras may be skipped, which sends their Default, the tide table. */
export const surveyBody = (boats: readonly string[]) =>
  `<p>The boat is free on Thursday.</p>${radios("harbour", "Which harbour?", HARBOURS)}${radios("boat", "Which boat goes out?", boats)}<fieldset data-inf-options-only><legend>What goes along?</legend>${EXTRAS.map(
    (label, at) =>
      `<label><input type="checkbox" name="extras" value="${slug(label)}"${at === 0 ? " data-inf-recommended" : ""}> ${label}</label>`,
  ).join("")}</fieldset>`;

export type AskedCard = { id: string; title: string };
export const FIRST: AskedCard = {
  id: "card-fm-survey-first",
  title: "Choose where the survey starts",
};
export const AGAIN: AskedCard = {
  id: "card-fm-survey-again",
  title: "Choose where the moved survey starts",
};
export const ONCE_MORE: AskedCard = {
  id: "card-fm-survey-once-more",
  title: "Choose where the survey starts on Monday",
};
const ASKED = [FIRST, AGAIN, ONCE_MORE];
/** Two cards up at once with the same question, and the one that asks it after both. */
export const PAIR: readonly [AskedCard, AskedCard] = [
  { id: "card-fm-survey-spring", title: "Choose where the spring survey starts" },
  { id: "card-fm-survey-autumn", title: "Choose where the autumn survey starts" },
];
export const AFTER_PAIR: AskedCard = {
  id: "card-fm-survey-both",
  title: "Choose where the two surveys start",
};

const ACTIONS = [
  { id: "start", label: "Start the survey", default: true },
  { id: "later", label: "Not now" },
];

export const carriedPicks: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }): ScenarioAnswer | undefined => {
    if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
    const names = (card: AskedCard) => latestUserTail.includes(`${ASK_AGAIN_PROMPT} ${card.id}`);
    const at = ASKED.findIndex(names);
    const asked = at < 0 ? PAIR.filter(names) : ASKED.slice(at, at + 1);
    const next = at < 0 ? AFTER_PAIR : ASKED[at + 1];
    if (asked.length === 0 || !next) return undefined;
    return {
      calls: [
        ...asked.map(
          ({ id }): ScriptedCall => ({
            name: "close_card",
            args: { card_id: id, reason: WITHDRAW_REASON },
          }),
        ),
        {
          name: "emit_card",
          args: {
            id: next.id.replace("card-fm-", ""),
            title: next.title,
            body: surveyBody(MORE_BOATS),
            task_id: SURVEY_TASK,
            actions: ACTIONS,
          },
        },
      ],
    };
  };

/**
 * The same from a crewmate: it asks on a card of its own, and on the first
 * mate's word withdraws that card and asks again on a new one.
 */
export const CREW_ASKS_PROMPT = "ask me where the crew's survey starts";
export const CREW_ASKS_AGAIN_PROMPT = "have the crew ask me that again";
export const CREW_FIRST = "Choose the harbour for the crew's survey";
export const CREW_AGAIN = "Choose the harbour for the crew's moved survey";
const CREW_TASK_TITLE = "Survey the outer harbour";
const CREW_STEER = "The boat moved. Withdraw your card and ask again.";

export const crewCarriedPicks: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!wantsStream) return undefined;
    if (isFirstmate) {
      if (hasToolResults) return undefined;
      if (latestUserTail.includes(CREW_ASKS_AGAIN_PROMPT)) {
        const task = findCrewTaskId(body, CREW_TASK_TITLE) ?? "missing";
        return {
          calls: [{ name: "steer_crewmate", args: { task_id: task, message: CREW_STEER } }],
        };
      }
      if (!latestUserTail.includes(CREW_ASKS_PROMPT)) return undefined;
      return {
        calls: [
          {
            name: "spawn_crewmate",
            args: {
              title: CREW_TASK_TITLE,
              goal: "Ask the captain which harbour the survey starts in.",
              user_words: CREW_ASKS_PROMPT,
            },
          },
        ],
      };
    }
    if (!body.includes(CREW_ASKS_PROMPT)) return undefined;
    if (hasToolResults) return { text: "Waiting on the captain." };
    if (latestUserTail.includes("the user chose")) return { text: "Starting the survey there." };
    const again = latestUserTail.includes(CREW_STEER);
    if (!again && calledTool(body, "emit_card")) return undefined;
    const first = body.match(/Card shown: [^(]*\((card-[\w-]+)\)/)?.[1] ?? "missing";
    return {
      calls: [
        ...(again
          ? [{ name: "close_card", args: { card_id: first, reason: WITHDRAW_REASON } } as const]
          : []),
        {
          name: "emit_card",
          args: {
            title: again ? CREW_AGAIN : CREW_FIRST,
            body: surveyBody(BOATS),
            asking: true,
            actions: ACTIONS,
          },
        },
      ],
    };
  };
