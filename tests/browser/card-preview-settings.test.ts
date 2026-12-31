import { FRAME_BRIDGE_VERSION, type FrameAnswer } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { cardStylesheet } from "../../src/renderer/src/cards/prototypeSrcdoc";

/**
 * Unsent picks follow you (INF-5446), for a playable preview. The captain:
 * "can't we sync the settings in a way that behaves as if the user clicked on
 * those setting values and would also trigger the interactive previews to
 * update its state?", choosing to apply synced settings through the
 * preview's own controls. Through the real bridge script and a preview with
 * a script of its own in a sandboxed frame, the test plays the host as
 * FrameController does: another window's setting and one restored at the
 * body's birth move the preview's own dial and reading, and a press sends
 * what the dial shows; a preview that gives no way to apply a setting, or
 * refuses or fails on one, keeps what it shows and sends; and words the
 * captain types in the preview stay theirs. A preview prepared off screen
 * opens with the newest setting, and each reading names the settings the
 * page set itself, which the window never sends as the captain's.
 */

const FRAME = "preview-settings-card";

const BODY = `
  <p>A glass dial; drag the tilt to try another angle.</p>
  <label>Tilt in degrees <input id="tilt" type="range" min="0" max="90" value="16"></label>
  <output id="reading">16°</output>
  <label>Label on the dial <input id="label" type="text"></label>`;

/**
 * The dial's own script: it stages its tilt and label, the label only once
 * the captain leaves its field, and gives the bridge `apply` to set both;
 * none, or one that throws, as `applies` says.
 */
const dial = (applies: "sets" | "none" | "throws") => `const tilt = document.getElementById("tilt");
const label = document.getElementById("label");
const apply = ${
  applies === "sets"
    ? `function (look) { tilt.value = String(look.tiltDeg); label.value = look.label; stage(); }`
    : applies === "throws"
      ? `function () { throw new Error("This preview no longer knows that setting"); }`
      : "undefined"
};
function stage() {
  document.getElementById("reading").textContent = tilt.value + "°";
  inf.stage("look", { tiltDeg: Number(tilt.value), label: label.value }, apply);
}
tilt.oninput = stage;
label.onchange = stage;
stage();`;

const look = (tiltDeg: number, label = ""): FrameAnswer => ({
  name: "look",
  values: [JSON.stringify({ tiltDeg, label })],
  changed: true,
  json: true,
});

const inFrame = <A = null>(run: (argument: A) => unknown, argument: A | null = null) =>
  commands.evaluateInFrame(FRAME, run.toString(), argument);

type Heard = {
  type: string;
  seq?: number;
  of?: number;
  steps?: number;
  answers?: FrameAnswer[];
  pageSet?: string[];
};

async function scriptHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

const shown = () =>
  commands.evaluateInFrame(
    FRAME,
    (() => document.getElementById("reading")?.textContent ?? null).toString(),
    null,
  ) as Promise<string | null>;

/**
 * The preview's dial, born with `fill` as the host's draft for it. `held`, it is prepared off screen: it waits, its
 * script not started, until `show`.
 */
async function preview(
  script: string,
  fill: FrameAnswer[] | null,
  body = BODY,
  { held = false }: { held?: boolean } = {},
) {
  const heard: Heard[] = [];
  let born: unknown;
  const frame = document.createElement("iframe");
  frame.name = FRAME;
  frame.title = FRAME;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width:480px;height:300px;border:0";
  const post = (message: object) =>
    frame.contentWindow?.postMessage({ fm: FRAME_BRIDGE_VERSION, ...message }, "*");
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const data = event.data as Heard & { document?: unknown };
    heard.push(data);
    if (data.type === "ready") {
      born = data.document;
      post({ type: "initialize", document: born });
      post({ type: "form", fill });
    }
  });
  frame.srcdoc = buildFrameDocument({
    csp: frameCsp([await scriptHash(script)]),
    theme: "dark",
    style: cardStylesheet(),
    html: body,
    script,
    held,
  });
  document.body.replaceChildren(frame);
  await expect
    .poll(() => heard.some((message) => message.type === (held ? "ready" : "answers")))
    .toBe(true);
  /** What a press of the card sends of the setting, as the host collects it at a press. */
  const press = async () => {
    const seq = Math.random();
    post({ type: "collect", seq, focusUnpicked: false });
    await expect
      .poll(() => heard.some((message) => message.type === "answers" && message.seq === seq))
      .toBe(true);
    const answers = heard.find((message) => message.type === "answers" && message.seq === seq);
    const value = answers?.answers?.find((answer) => answer.name === "look")?.values[0];
    return value ? (JSON.parse(value) as { tiltDeg: number; label: string }) : null;
  };
  /** Every message posted to the frame so far has been handled: its answer to a later ping says so. */
  const handled = async () => {
    const seq = Math.random();
    post({ type: "ping", seq });
    await expect
      .poll(() =>
        heard.some(
          (message) => message.type === "pong" && (message as { seq?: number }).seq === seq,
        ),
      )
      .toBe(true);
  };
  return {
    press,
    handled,
    reading: () => heard.findLast((message) => message.type === "answers"),
    fill: (answers: FrameAnswer[]) => post({ type: "fill", answers }),
    show: () => post({ type: "activate" }),
    /** A key the captain pressed outside the page, which the window hands it as `message`. */
    key: (message: object) => post({ document: born, ...message }),
    focus: () => frame.focus(),
  };
}

/** The settings the newest reading names as the page's own. */
const pageSet = (body: { reading: () => Heard | undefined }) => body.reading()?.pageSet ?? [];

test("another window's preview setting moves the preview's own controls, and a press sends what it shows", async () => {
  const body = await preview(dial("sets"), null);
  expect(await shown()).toBe("16°");
  body.fill([look(42, "North")]);
  await expect.poll(shown).toBe("42°");
  expect(await body.press()).toEqual({ tiltDeg: 42, label: "North" });
});

test("a setting restored at the preview's birth shows on its dial and is what a press sends", async () => {
  const body = await preview(dial("sets"), [look(70)]);
  await expect.poll(shown).toBe("70°");
  expect(await body.press()).toEqual({ tiltDeg: 70, label: "" });
});

test("a preview that gives no way to apply a setting, or fails on one, keeps what it shows and sends", async () => {
  for (const applies of ["none", "throws"] as const) {
    const body = await preview(dial(applies), [look(70)]);
    body.fill([look(42)]);
    await body.handled();
    expect(await shown()).toBe("16°");
    expect(await body.press()).toEqual({ tiltDeg: 16, label: "" });
  }
});

test("a preview setting waits while the captain types in the preview, and words typed after it arrived stay theirs", async () => {
  const body = await preview(dial("sets"), null);
  await inFrame(() => (document.getElementById("label") as HTMLInputElement).focus());
  expect(await inFrame(() => document.hasFocus())).toBe(true);
  const type = (words: string) =>
    inFrame((typed: string) => {
      const label = document.getElementById("label") as HTMLInputElement;
      label.value += typed;
      label.dispatchEvent(new Event("input", { bubbles: true }));
    }, words);
  await type("Sou");
  body.fill([look(42, "From the other window")]);
  await body.handled();
  expect(await shown()).toBe("16°");
  // Still typing after the setting arrived; the preview stages the label only on leaving it.
  await type("th");
  await inFrame(() => (document.getElementById("tilt") as HTMLInputElement).focus());
  await body.handled();
  expect(await inFrame(() => (document.getElementById("label") as HTMLInputElement).value)).toBe(
    "South",
  );
  expect(await shown()).toBe("16°");
  // The preview stages the words it now holds, as a field's change on leaving it does.
  await inFrame(() =>
    document.getElementById("label")?.dispatchEvent(new Event("change", { bubbles: true })),
  );
  expect(await body.press()).toEqual({ tiltDeg: 16, label: "South" });
});

test("a preview setting that waited shows once the captain leaves the preview's field without typing more", async () => {
  const body = await preview(dial("sets"), null);
  await inFrame(() => (document.getElementById("label") as HTMLInputElement).focus());
  body.fill([look(42, "North")]);
  await body.handled();
  expect(await shown()).toBe("16°");
  await inFrame(() => (document.getElementById("tilt") as HTMLInputElement).focus());
  await expect.poll(shown).toBe("42°");
  expect(await body.press()).toEqual({ tiltDeg: 42, label: "North" });
});

// INF-21585: "a page prepared off screen shows the newest draft once it comes forward".
test("a setting another window changed while the preview was prepared off screen is the one it shows and sends", async () => {
  const body = await preview(
    dial("sets"),
    [look(70, "Older")],
    `${BODY}
    <label><input type="radio" name="harbour" value="north"> North Basin</label>
    <label><input type="radio" name="harbour" value="south"> South Basin</label>`,
    { held: true },
  );
  body.fill([look(30, "Newer")]);
  body.fill([
    look(42, "Newest"),
    { name: "harbour", values: ["south"], labels: ["South Basin"], changed: true },
  ]);
  await body.handled();
  // Its script has not started, so the page has read nothing yet.
  expect(body.reading()).toBeUndefined();
  body.show();
  await expect.poll(shown).toBe("42°");
  expect(await body.press()).toEqual({ tiltDeg: 42, label: "Newest" });
  expect(body.reading()?.answers?.find(({ name }) => name === "harbour")?.values).toEqual([
    "south",
  ]);
});

// INF-21585: a page "never sends its opening staged value over newer answers from another window or
// phone". The window knows which values are the page's own from what the page says of them (`pageSet`).
test("a preview's setting reads as the page's own until the captain moves it, however the page set it", async () => {
  const click = (selector: string) => commands.clickInFrame(FRAME, selector, { x: 0.5, y: 0.5 });

  // Section: what the page stages as it opens, with no draft or one it cannot show, is its own.
  const stubborn = await preview(dial("none"), [look(70)]);
  expect(await stubborn.press()).toEqual({ tiltDeg: 16, label: "" });
  expect(pageSet(stubborn)).toEqual(["look"]);
  // The captain's own move of the dial is theirs.
  await click("#tilt");
  await expect.poll(shown).toBe("45°");
  expect(await stubborn.press()).toEqual({ tiltDeg: 45, label: "" });
  expect(pageSet(stubborn)).toEqual([]);

  // Section: so is what the page makes of another window's setting, even after the captain moved the dial here.
  const rounding = await preview(
    dial("sets").replace("String(look.tiltDeg)", "String(Math.round(look.tiltDeg / 10) * 10)"),
    null,
  );
  await click("#tilt");
  await expect.poll(() => pageSet(rounding)).toEqual([]);
  rounding.fill([look(42)]);
  await expect.poll(shown).toBe("40°");
  expect(await rounding.press()).toEqual({ tiltDeg: 40, label: "" });
  expect(pageSet(rounding)).toEqual(["look"]);

  // Section: and what the page stages later by itself, in a hidden field too, until the captain acts.
  const late = await preview(
    `${dial("sets")}
    const units = document.querySelector("[name=units]");
    setTimeout(() => { tilt.value = "20"; stage(); units.value = "radians"; }, 0);
    document.getElementById("label").onkeydown = () => { units.value = "turns"; };`,
    null,
    `${BODY}<input type="hidden" name="units" value="degrees">`,
  );
  const units = () => late.reading()?.answers?.find(({ name }) => name === "units")?.values;
  await expect.poll(units).toEqual(["radians"]);
  expect(await late.press()).toEqual({ tiltDeg: 20, label: "" });
  expect(pageSet(late).toSorted()).toEqual(["look", "units"]);
  await click("#label");
  await userEvent.keyboard("x");
  await expect.poll(units).toEqual(["turns"]);
  expect(pageSet(late)).toEqual(["look"]);
});

// "Every feature works from the keyboard" (AGENTS.md): a setting moved with a key the window hands the page is the
// captain's as much as one moved with a press inside it. The page makes that press itself, so the browser does not
// mark it as a person's.
test("a preview setting moved with the card cursor, or a movement command's key, reads as the captain's own", async () => {
  const cursor = await preview(
    `${dial("sets")}
    document.getElementById("steep").onclick = () => { tilt.value = "60"; stage(); };`,
    null,
    `<p><button id="steep" type="button">Steep</button></p>${BODY}`,
  );
  expect(pageSet(cursor)).toEqual(["look"]);
  cursor.key({ type: "visual", on: true, mode: "cursor", top: 0 });
  await expect
    .poll(() => inFrame(() => document.querySelector("[data-inf-cursor]")?.textContent))
    .toBe("S");
  cursor.key({ type: "cursor-key", key: "Enter" });
  await expect.poll(shown).toBe("60°");
  expect(await cursor.press()).toEqual({ tiltDeg: 60, label: "" });
  expect(pageSet(cursor)).toEqual([]);

  const command = await preview(
    `${dial("sets")}
    const angle = document.getElementById("angle");
    angle.onchange = () => { tilt.value = angle.value; stage(); };`,
    null,
    `<label>Angle <select id="angle"><option>16</option><option>35</option></select></label>${BODY}`,
  );
  expect(pageSet(command)).toEqual(["look"]);
  command.focus();
  await inFrame(() => document.getElementById("angle")?.focus());
  command.key({ type: "move", key: "ArrowDown" });
  await expect.poll(shown).toBe("35°");
  expect(await command.press()).toEqual({ tiltDeg: 35, label: "" });
  expect(pageSet(command)).toEqual([]);
});

// INF-8777: a playable card can ask a question without turning its preview settings into steps.
test("the frame reports only the dial preview's reachable named questions as steps", async () => {
  const body = await preview(
    dial("sets"),
    null,
    `${BODY}
    <style>.folded { visibility: hidden } @media (max-width: 400px) { #finish { display: none } }</style>
    <input type="hidden" name="units" value="degrees">
    <label>Dial face <select name="face"><option value="white">White</option></select></label>
    <label>Mount <select name="mount" disabled><option value="wall">Wall</option></select></label>
    <label id="finish">Finish <input name="finish" value="matte"></label>
    <label id="installed-height" hidden>Installed height <input name="height" value="140 cm"></label>
    <fieldset disabled><legend>Bracket</legend><label>Width <input name="bracket" value="4 cm"></label></fieldset>
    <details><summary>Service</summary><label id="interval" class="folded">Service interval <input name="interval" value="1 year"></label></details>`,
  );
  await expect.poll(body.reading).toMatchObject({ of: 7, steps: 2 });
  expect(body.reading()?.answers?.map(({ name }) => name)).toEqual([
    "units",
    "face",
    "finish",
    "height",
    "bracket",
    "interval",
    "look",
  ]);
  await inFrame(() => {
    document.getElementById("installed-height")?.removeAttribute("hidden");
  });
  await expect.poll(body.reading).toMatchObject({ of: 7, steps: 3 });
  await inFrame(() => {
    document.getElementById("interval")?.classList.remove("folded");
  });
  await expect.poll(body.reading).toMatchObject({ of: 7, steps: 4 });
  await inFrame(() => {
    document.getElementById("installed-height")?.setAttribute("hidden", "");
  });
  await expect.poll(body.reading).toMatchObject({ of: 7, steps: 3 });
  const frame = document.querySelector<HTMLIFrameElement>(`iframe[name="${FRAME}"]`);
  if (!frame) throw new Error("The dial preview frame was not mounted");
  frame.style.width = "360px";
  await expect.poll(body.reading).toMatchObject({ of: 7, steps: 2 });
  await inFrame(() => {
    document.querySelector("details")?.setAttribute("inert", "");
  });
  await expect.poll(body.reading).toMatchObject({ of: 7, steps: 1 });
  await inFrame(() => {
    document.querySelector("details")?.removeAttribute("inert");
  });
  await expect.poll(body.reading).toMatchObject({ of: 7, steps: 2 });
});
