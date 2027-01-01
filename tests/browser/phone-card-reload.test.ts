import { expect, test } from "vitest";
import { commands } from "vitest/browser";

/**
 * A card body whose own code reloads its frame, as a Restart button running `location.reload()` does, on a phone's own
 * card page (`cardHost.ts`, which the iPhone, iPad and Android apps share). The page takes the reloaded document as the
 * one that answers, as the Mac's frame controller does: the card's own button is answered and its picks reach the
 * phone's native code, and the picks made before the reload fill the new document. The page runs beside a stand-in for
 * the phone's native code.
 */

const BODY =
  `<fieldset><legend>Level</legend>` +
  `<label><input type="radio" name="level" value="easy"> Easy</label>` +
  `<label><input type="radio" name="level" value="hard"> Hard</label></fieldset>` +
  `<p role="status">Not pressed</p>` +
  `<button id="go">Go</button> <button id="restart">Restart</button>` +
  `<script>` +
  `document.getElementById("restart").onclick = () => location.reload();` +
  `document.getElementById("go").onclick = () => inf.action("go", "now").then(` +
  `(result) => { document.querySelector("[role=status]").textContent = "Answered " + result; },` +
  `(error) => { document.querySelector("[role=status]").textContent = "Refused " + error.message; });` +
  `</script>`;

/** Two questions, so another screen can change one and leave the other as it was. */
const TWO_BODY =
  BODY.slice(0, BODY.indexOf("<p role")) +
  `<fieldset><legend>Boat</legend>` +
  `<label><input type="radio" name="boat" value="skiff"> Skiff</label>` +
  `<label><input type="radio" name="boat" value="launch"> Launch</label></fieldset>` +
  BODY.slice(BODY.indexOf("<p role"));

/** The phone's answer to the page's ask for its scripts' hashes, as CardBody.kt and CardWebView.swift give it. */
async function scriptHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

const inBody = <T>(read: () => T) =>
  commands.evaluateInFrame({ title: "Card body" }, read.toString()) as Promise<T>;
const status = () => inBody(() => document.querySelector("[role=status]")?.textContent ?? "");
const picked = () =>
  inBody(
    () => document.querySelector<HTMLInputElement>("input[name=level]:checked")?.value ?? "none",
  );

test("a body that reloads itself is answered, and its picks reach the phone and survive the reload", async () => {
  const told: {
    type: string;
    id?: string;
    value?: unknown;
    reading?: { answers: { name: string; values: string[] }[] };
  }[] = [];
  window.webkit = {
    messageHandlers: {
      cardHost: {
        postMessage: async (message) => {
          const asked = message as (typeof told)[number] & { scripts?: string[] };
          told.push(asked);
          if (asked.type === "hash") return Promise.all((asked.scripts ?? []).map(scriptHash));
          if (asked.type === "action") return `${asked.id} ${String(asked.value)}`;
          return null;
        },
      },
    },
  };
  await import("../../ios/Infinitary/CardRuntime/cardHost");
  void window.phoneCard.mount({
    body: BODY,
    theme: "dark",
    fill: [],
    readOnly: false,
    actions: ["go"],
    width: "wide",
  });
  const level = () =>
    told
      .filter((message) => message.type === "answers")
      .map(
        (message) =>
          message.reading?.answers.find((answer) => answer.name === "level")?.values[0] ?? "none",
      )
      .at(-1);
  const readies = () => told.filter((message) => message.type === "ready").length;

  await expect.poll(status).toBe("Not pressed");
  await commands.clickInFrame("Card body", "input[value=easy]", { x: 0.5, y: 0.5 });
  await expect.poll(level).toBe("easy");

  await commands.clickInFrame("Card body", "#restart", { x: 0.5, y: 0.5 });
  await expect.poll(readies).toBe(2);
  // The pick made before the reload fills the new document, as the Mac's draft does.
  await expect.poll(picked).toBe("easy");
  await expect.poll(status).toBe("Not pressed");

  await commands.clickInFrame("Card body", "#go", { x: 0.5, y: 0.5 });
  await expect.poll(status).toBe("Answered go now");
  expect(told.filter((message) => message.type === "action").map((message) => message.id)).toEqual([
    "go",
  ]);

  await commands.clickInFrame("Card body", "input[value=hard]", { x: 0.5, y: 0.5 });
  await expect.poll(level).toBe("hard");
});

// INF-21585: a page "never sends its opening staged value over newer answers from another window or phone". The phone
// hands the page only the answers another screen changed, so a page that starts again as they arrive keeps the rest.
test("another screen's change that arrives as the body reloads joins the picks made here instead of replacing them", async () => {
  type Told = { type: string; reading?: { answers: { name: string; values: string[] }[] } };
  const readings: Record<string, string[]>[] = [];
  let readies = 0;
  window.webkit = {
    messageHandlers: {
      cardHost: {
        postMessage: async (message) => {
          const asked = message as Told & { scripts?: string[] };
          if (asked.type === "hash") return Promise.all((asked.scripts ?? []).map(scriptHash));
          if (asked.type === "answers")
            readings.push(
              Object.fromEntries(
                (asked.reading?.answers ?? []).map(({ name, values }) => [name, values]),
              ),
            );
          if (asked.type === "ready" && ++readies === 2)
            window.phoneCard.fill([
              { name: "boat", values: ["launch"], labels: ["Launch"], changed: true },
            ]);
          return null;
        },
      },
    },
  };
  await import("../../ios/Infinitary/CardRuntime/cardHost");
  void window.phoneCard.mount({
    body: TWO_BODY,
    theme: "dark",
    fill: [],
    readOnly: false,
    actions: ["go"],
    width: "wide",
  });
  await expect.poll(() => readings.at(-1)).toMatchObject({ level: [], boat: [] });
  await commands.clickInFrame("Card body", "input[value=easy]", { x: 0.5, y: 0.5 });
  await expect.poll(() => readings.at(-1)).toMatchObject({ level: ["easy"], boat: [] });

  const before = readings.length;
  await commands.clickInFrame("Card body", "#restart", { x: 0.5, y: 0.5 });
  await expect.poll(() => readings.length).toBeGreaterThan(before);
  // The reloaded page's first reading is what the phone would send: a blank Level would go over the pick made before.
  expect(readings[before]).toMatchObject({ level: ["easy"], boat: ["launch"] });
});
