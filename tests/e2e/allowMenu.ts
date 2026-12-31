import { expect, type Locator } from "@playwright/test";
import type { AllowKind } from "../../src/shared/allowMenu";
import * as m from "../../src/shared/i18n/messages.generated";
import { INTEGRATION_APPROVAL_WORDS, INTEGRATION_ASK_WORDS } from "../../src/shared/integrations";
import { SECRETS_WORDS, SHORT_READ_SECONDS } from "../../src/shared/secrets";
import { taskShortTitle } from "../../src/shared/taskTitle";
import { pressKey } from "./windowKeys";

/**
 * A host card's Allow button and its menu of which yes
 * (primitives/cards-and-consent.md, "One Allow button with a menu"), as every
 * journey picks and presses a yes. A card that offers one yes draws no menu:
 * find its button by its own words.
 */

type JourneyYes = Exclude<AllowKind, "more"> | "each-task" | "each-project";

/** Each yes's menu row and the words the button carries while it is picked. */
const words = (yes: JourneyYes): { row: string; button: string } =>
  ({
    once: { row: INTEGRATION_APPROVAL_WORDS.once, button: m.allowButtonOnce() },
    short: {
      row: m.allowRowShort({ minutes: SHORT_READ_SECONDS / 60 }),
      button: SECRETS_WORDS.short,
    },
    task: { row: m.allowRowTask(), button: SECRETS_WORDS.task },
    "each-task": { row: m.allowRowEachTask(), button: m.secretsAllowEachTask() },
    project: { row: m.allowRowProject(), button: SECRETS_WORDS.project },
    "each-project": { row: m.allowRowEachProject(), button: SECRETS_WORDS.eachProject },
    "no-limit": { row: m.allowRowNoLimit(), button: m.allowButtonNoLimit() },
    place: { row: m.allowRowAlwaysHere(), button: INTEGRATION_ASK_WORDS.alwaysHere },
    always: { row: m.allowRowAlways(), button: SECRETS_WORDS.always },
    standing: { row: m.allowRowStanding(), button: m.allowButtonStanding() },
  })[yes];

const chevron = (card: Locator) => card.locator("[data-allow-menu]");
const rows = (card: Locator) =>
  card
    .page()
    .getByRole("menu", { name: m.allowMenuHead(), exact: true })
    .getByRole("menuitemradio");

/** The card's Allow button once it names `yes`, picked from its menu by keys when it does not already. */
export async function allowButton(card: Locator, yes: JourneyYes): Promise<Locator> {
  const { row, button } = words(yes);
  const named = card.getByRole("button", { name: button, exact: true });
  await expect(chevron(card)).toBeVisible();
  if ((await named.count()) === 0) {
    await pressKey(chevron(card), "ArrowDown");
    const choice = rows(card).filter({ has: card.page().getByText(row, { exact: true }) });
    await expect(choice).toHaveCount(1);
    await pressKey(choice, "Enter");
    await expect(chevron(card)).toBeFocused();
  }
  await expect(named).toBeVisible();
  return named;
}

/** Gives `yes` on the card with one press, by keys alone. */
export async function pressAllow(card: Locator, yes: JourneyYes): Promise<void> {
  await pressKey(await allowButton(card, yes), "Enter");
}

/** The card's menu offers exactly these yeses, in this order, and it closes again with nothing picked. */
export async function expectYeses(card: Locator, yeses: readonly JourneyYes[]): Promise<void> {
  await pressKey(chevron(card), "ArrowDown");
  await expect(rows(card)).toHaveText(yeses.map((yes) => new RegExp(`^${words(yes).row}`)));
  await card.page().keyboard.press("Escape");
  await expect(rows(card)).toHaveCount(0);
}

/** How a card names the task that asks, from its full title. */
const asking = (title: string) => taskShortTitle({ title });

/** The titles of the cards that ask for a task, by the task's title. */
export const askTitle = {
  change: (task: string, project: string, place = "GitHub") =>
    m.allowTitleChange({ task: asking(task), project, place }),
  removal: (task: string, project: string, place = "GitHub") =>
    m.allowTitleRemoval({ task: asking(task), project, place }),
  action: (task: string, action: string, place: string) =>
    m.allowTitleActionOn({ task: asking(task), action, place }),
  actions: (task: string, count: number, place: string) =>
    m.allowTitleActions({ task: asking(task), count, place }),
  ahead: (task: string, place: string) => m.allowTitleAhead({ task: asking(task), place }),
  secret: (task: string, name: string) => m.allowTitleSecretOne({ task: asking(task), name }),
};
