import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import { cardStylesheet } from "../../src/renderer/src/cards/prototypeSrcdoc";
import type { SecretCommandCards } from "../helpers/browserProvided";

// Intent: the outside request #3434: a long inline script on a Secrets card
// filled the card as one block, without its line breaks, and pushed who asks,
// why, which secrets, the Allow tick and the next request out of view.
// docs/secrets.md, "Commands on a card". What a person reads is laid-out text
// (innerText), so a style that joins lines fails here.

const SCRIPT = [
  "set -eu",
  "# Upload the usage of the week",
  'curl -s -d "$KEY" https://exports.example/weekly',
  "echo done",
];
const SHOWN = ["/bin/sh -c 'set -eu", ...SCRIPT.slice(1, 3), "echo done'"];

const LONG = [
  "set -eu",
  "# Write one line per region",
  ...Array.from({ length: 23 }, (_, i) => [
    `collect_region_${i + 1}() {`,
    `  region="region-${i + 1}"`,
    '  test -n "$region"',
    "}",
  ]).flat(),
  "echo sent",
];

/** Lays out one card's body as wide as a card gives it, with every fold but a command's own open. */
function show(body: string): HTMLElement {
  const style = document.createElement("style");
  style.textContent = cardStylesheet();
  const holder = document.createElement("div");
  holder.style.width = "720px";
  holder.innerHTML = body;
  document.body.replaceChildren(style, holder);
  return holder;
}

/** The lines each command on the card reads as, trailing space at a line's end aside. */
function commandsRead(holder: HTMLElement): string[][] {
  for (const fold of holder.querySelectorAll("details")) fold.open = true;
  return [...holder.querySelectorAll<HTMLElement>(".secret-cmd")].map((one) =>
    one.innerText.split("\n"),
  );
}

const cards = (script: string[]): Promise<SecretCommandCards> =>
  commands.secretCommandCards(["/bin/sh", "-c", script.join("\n")]);

test("a script under a comment reads line by line everywhere a Secrets card shows it", async () => {
  const { one, rows, bring } = await cards(SCRIPT);
  // Runs and the Arguments line of Everything that was checked, on both cards.
  expect(commandsRead(show(one))).toEqual([SHOWN, SHOWN]);
  expect(commandsRead(show(rows)).slice(0, 2)).toEqual([SHOWN, SHOWN]);
  expect(commandsRead(show(bring))).toEqual([SHOWN]);
});

test("a long command shows its first lines and opens whole on one press", async () => {
  const { one, rows, bring } = await cards(LONG);
  for (const body of [one, rows, bring]) {
    const fold = show(body).querySelector<HTMLDetailsElement>("details.secret-cmd");
    if (!fold) throw new Error("The long command did not fold.");
    expect(fold.innerText.split("\n").slice(0, 4)).toEqual([
      "/bin/sh -c 'set -eu",
      "# Write one line per region",
      "collect_region_1() {",
      '  region="region-1"…',
    ]);
    expect(fold.innerText).not.toContain("echo sent");
    fold.querySelector("summary")?.click();
    // The summary, now Show less, then the whole command.
    expect(fold.innerText.split("\n").filter(Boolean).slice(1)).toEqual([
      "/bin/sh -c 'set -eu",
      ...LONG.slice(1, -1),
      "echo sent'",
    ]);
  }
});

test("a row of a shared card keeps who asks, why, the secret and Allow above a long command", async () => {
  const holder = show((await cards(LONG)).rows);
  const [first, second] = holder.querySelectorAll<HTMLElement>("[data-secret-row]");
  if (!first || !second) throw new Error("The shared card lists two rows.");
  const box = (selector: string) => {
    const found = first.querySelector(selector);
    if (!found) throw new Error(`Missing ${selector}`);
    return found.getBoundingClientRect();
  };
  const command = box(".secret-cmd");
  const above = ["input", "[data-secret-name]", ".inf-ask-why", ".secret-row-task"].map(
    (part) => box(part).bottom,
  );
  expect(Math.max(...above)).toBeLessThan(command.top);
  // Allow stands on the row's first line, and the next request starts within a card's height.
  expect(box("input").top - first.getBoundingClientRect().top).toBeLessThan(24);
  expect(second.getBoundingClientRect().top - first.getBoundingClientRect().top).toBeLessThan(300);
});
