import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import { drawnBody } from "../../src/renderer/src/app/stage/entryView";
import { cardStylesheet } from "../../src/renderer/src/cards/prototypeSrcdoc";
import type { CardAction } from "../../src/shared/cards";
import { said } from "../../src/shared/i18n/said";
import type { SecretsView } from "../../src/shared/secrets";
import type { SecretUseCard } from "../helpers/browserProvided";

// Intent: INF-4207 piece 6 and DevicesTab.prompt.md: another Mac's window
// shows a use card cut down to what it offers - while it approves, only the
// line for Only this time; while it does not, no allow line at all, since its
// footer offers only Not now. INF-7339's plan, piece 4, added Allow for this
// task's line, which that window leaves out as a lasting allowance.
const use: SecretsView["uses"][number] = {
  request: "release-upload",
  state: "waiting",
  reason: "Upload the signed build for review",
  recipient: "/usr/bin/python3",
  secrets: [{ ref: "release-key", label: "App Store Connect key", version: 1, environment: "" }],
  facts: [{ name: "Program", value: "/usr/bin/python3" }],
  shortReadEligible: false,
  expires: 300_000,
};
const card: SecretUseCard = {
  use,
  ask: {
    task: "Upload the release build",
    run: {
      kind: "program",
      program: "/usr/bin/python3",
      argv: ["python3", "upload.py", "--beta"],
      cwd: "/workspace/release",
      env: { ASC_KEY: "release-key" },
    },
  },
  identities: [{ ref: "release-key", label: "App Store Connect key", environment: "" }],
};

async function shownLines(offers?: "once" | "none"): Promise<string[]> {
  const holder = document.createElement("div");
  holder.innerHTML = await commands.secretUseCardBody(card, offers);
  document.body.replaceChildren(holder);
  return [...holder.querySelectorAll<HTMLElement>("[data-secret-allow] dt")]
    .filter((line) => line.getClientRects().length > 0)
    .map((line) => line.textContent ?? "");
}

test("another Mac's window shows only the allow lines it offers", async () => {
  const all = await shownLines();
  expect(all).toHaveLength(3);
  expect(await shownLines("once")).toEqual(all.slice(0, 1));
  expect(await shownLines("none")).toEqual([]);
});

/** Two yeses, which a window that draws the Allow menu joins in one button. */
const YESES: CardAction[] = (["once", "task"] as const).map((kind) => ({
  id: kind,
  label: kind,
  yes: {
    kind,
    row: said("allowRowTask"),
    detail: said("secretsApprovalOnce"),
    button: said("secretsAllowTask"),
    reach: [said("allowReachRun")],
  },
}));

/**
 * Draws the card's body in a card frame named `name`, with the card stylesheet a window gives it, as a window that
 * draws `actions` in its footer adds to it.
 */
async function framed(
  name: string,
  offers?: "once" | "none",
  actions: CardAction[] = [],
): Promise<void> {
  const frame = document.createElement("iframe");
  frame.name = name;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width:750px;height:900px;border:0";
  addEventListener("message", (event) => {
    const data = event.data as { type?: string; document?: string };
    if (event.source !== frame.contentWindow || data.type !== "ready") return;
    frame.contentWindow?.postMessage(
      { fm: FRAME_BRIDGE_VERSION, type: "initialize", document: data.document },
      "*",
    );
  });
  frame.srcdoc = buildFrameDocument({
    csp: frameCsp([]),
    theme: "dark",
    style: cardStylesheet(),
    html: drawnBody({ body: await commands.secretUseCardBody(card, offers), actions }),
  });
  document.body.append(frame);
}

/**
 * How far under Everything that was checked, folded or open, the next part
 * the card draws starts, in px: the allow list, or the fine print where
 * every allow line is left out.
 */
function gapUnderChecked(name: string, open: boolean): Promise<number> {
  return commands.evaluateInFrame(
    name,
    ((open: boolean) => {
      const checked = document.querySelector<HTMLDetailsElement>(".secret-request details");
      if (!checked) return Number.NaN;
      checked.open = open;
      const next = [
        ...document.querySelectorAll<HTMLElement>(
          ".secret-request > dl.inf-asks-buttons, .secret-request > p.inf-muted",
        ),
      ].find((part) => part.getClientRects().length > 0);
      if (!next) return Number.NaN;
      return next.getBoundingClientRect().top - checked.getBoundingClientRect().bottom;
    }).toString(),
    open,
  ) as Promise<number>;
}

// A window that offers no allow, or draws the Allow menu, leaves the list out, and with it the space the list kept
// above the fine print: the fine print starts where the list would have, so it never touches the disclosure above it
// (clean-ui: "distance shows what belongs together").
test("a window that leaves out every allow line keeps the gap under Everything that was checked", async () => {
  document.body.replaceChildren();
  await framed("every-allow");
  await framed("one-allow", "once");
  await framed("no-allow", "none");
  await framed("menu", undefined, YESES);
  await expect.poll(() => gapUnderChecked("every-allow", false)).toBeGreaterThan(0);
  const gap = await gapUnderChecked("every-allow", false);

  await expect.poll(() => gapUnderChecked("one-allow", false)).toBe(gap);
  await expect.poll(() => gapUnderChecked("no-allow", false)).toBe(gap);
  await expect.poll(() => gapUnderChecked("no-allow", true)).toBe(gap);
  await expect.poll(() => gapUnderChecked("menu", false)).toBe(gap);
  await expect.poll(() => gapUnderChecked("menu", true)).toBe(gap);
});
