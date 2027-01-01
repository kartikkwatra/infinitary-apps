import { type CardAnswer, questionAnswers } from "@shared/cards";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { commands } from "vitest/browser";

/**
 * A phone's card page and the camera a body asks for (docs/live-prototype-security.md, "Camera and microphone"). The
 * phones keep every rule of the desktop's, where a card that loads its own frame again, as a Restart button does, ends its
 * capture: the document that had the pictures is gone. The phone's own card page (`cardHost.ts`) mounts the body here
 * beside a stand-in for the phone's native code, over a drawn picture in the camera's place.
 */

const BODY = `<p role="status">Waiting</p><script>
  navigator.mediaDevices.getUserMedia({ video: true }).then(
    () => { document.querySelector("[role=status]").textContent = "Playing"; },
    (error) => { document.querySelector("[role=status]").textContent = error.name; },
  );
</script>`;

const CARD_PAGE = new URL("../../ios/Infinitary/CardRuntime/cardHost.ts", import.meta.url).pathname;
let pages = 0;

type View = { asking: unknown; on: { opening: boolean } | null };
let view: View;
let camera: MediaStreamTrack;
/** Whether native code counts a press as standing, how often the page asked it, and the picks it was given to keep. */
let press: { stands: boolean; asked: number };
let kept: string[][];

beforeEach(async () => {
  view = { asking: null, on: null };
  press = { stands: false, asked: 0 };
  kept = [];
  document.body.replaceChildren();
  const canvas = document.createElement("canvas");
  canvas.getContext("2d")?.fillRect(0, 0, 10, 10);
  const stream = canvas.captureStream(10);
  camera = stream.getVideoTracks()[0] as MediaStreamTrack;
  vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(stream);
  vi.spyOn(navigator.mediaDevices, "enumerateDevices").mockResolvedValue([
    { kind: "videoinput", deviceId: "front", groupId: "phone", label: "Front Camera" },
  ] as MediaDeviceInfo[]);
  window.webkit = {
    messageHandlers: {
      cardHost: {
        postMessage: async (message) => {
          const said = message as {
            type: string;
            view: View;
            reading: { answers: CardAnswer[] };
          };
          if (said.type === "capture-view") view = said.view;
          if (said.type === "answers")
            kept.push(...questionAnswers(said.reading.answers).map(({ values }) => values));
          if (said.type === "press") {
            press.asked += 1;
            return press.stands;
          }
          return said.type === "capture-begin" ? { ok: true, id: 1 } : true;
        },
      },
    },
  };
  // The app loads a page for each card. A browser keeps a module it loaded, so a new address loads the page's code afresh.
  pages += 1;
  await import(/* @vite-ignore */ `${CARD_PAGE}?card=${pages}`);
});

afterEach(() => vi.restoreAllMocks());

test("a card that loads its own frame again closes the camera it had", async () => {
  await window.phoneCard.capture({ do: "front", front: true });
  await window.phoneCard.mount({
    body: BODY,
    theme: "dark",
    fill: [],
    readOnly: false,
    actions: [],
    width: "wide",
    capture: { offers: true, used: false },
  });
  await expect.poll(() => view.asking).not.toBeNull();
  // An ask takes Allow only once it was in view long enough to be read, so the press is made until it counts.
  await expect
    .poll(async () => {
      await window.phoneCard.capture({ do: "allow" });
      return view.on?.opening;
    })
    .toBe(false);
  expect(camera.readyState).toBe("live");

  await commands.evaluateInFrame({ title: "Card body" }, (() => location.reload()).toString());
  await expect.poll(() => camera.readyState).toBe("ended");
  expect(view.on).toBeNull();
});

/**
 * docs/live-prototype-security.md, "Camera and microphone": "A phone also runs the code of the cards loaded beside the
 * shown one, so there an ask made before the body was ever in front waits until it is".
 */
test("a card that asks as it loads beside the shown one draws its row when it comes to the front", async () => {
  await window.phoneCard.capture({ do: "front", front: false });
  await window.phoneCard.mount({
    body: BODY,
    theme: "dark",
    fill: [],
    readOnly: false,
    actions: [],
    width: "wide",
    capture: { offers: true, used: false },
  });
  // The mount returns with the frame still blank, whose answers go with it when the body's document takes its place.
  await expect
    .poll(() =>
      commands.evaluateInFrame(
        { title: "Card body" },
        (() => document.querySelector("[role=status]")?.textContent).toString(),
      ),
    )
    .toBe("Waiting");
  // A document's messages arrive in order, so its ask has reached the page once this later one is answered.
  await commands.evaluateInFrame(
    { title: "Card body" },
    (() => navigator.mediaDevices.enumerateDevices().then(() => true)).toString(),
  );
  expect(view.asking).toBeNull();
  await window.phoneCard.capture({ do: "front", front: true });
  await expect.poll(() => view.asking).not.toBeNull();
});

/**
 * Android's web engine never tells the app of an option picked from the system's list, so no press stands as it arrives.
 * docs/live-prototype-security.md, "On a phone": "An answer changed with no press the app heard is held back, and the
 * newest one goes with the next press."
 */
test("an option picked with no press the app heard is kept with the next press, and not before", async () => {
  await window.phoneCard.mount({
    body: `<label>Key <select name="scale"><option value="">Choose</option><option>Major</option><option>Minor</option></select></label>`,
    theme: "dark",
    fill: [],
    readOnly: false,
    actions: [],
    width: "wide",
    capture: { offers: true, used: true },
  });
  const inBody = (code: () => void) =>
    commands.evaluateInFrame({ title: "Card body" }, code.toString());
  const heardBy = async (act: () => Promise<unknown>) => {
    const before = press.asked;
    await act();
    await expect.poll(() => press.asked).toBeGreaterThan(before);
  };
  const pick = (value: string) =>
    commands.evaluateInFrame(
      { title: "Card body" },
      ((next: string) => {
        const list = document.querySelector("select") as HTMLSelectElement;
        list.value = next;
        list.dispatchEvent(new Event("change", { bubbles: true }));
      }).toString(),
      value,
    );
  await expect.poll(() => press.asked).toBeGreaterThan(0);

  await heardBy(() => pick("Major"));
  await heardBy(() => pick("Minor"));
  await heardBy(() => inBody(() => document.body.click()));
  expect(kept).toEqual([]);

  press.stands = true;
  await inBody(() => document.body.click());
  await expect.poll(() => kept).toEqual([["Minor"]]);

  await inBody(() => document.body.click());
  await heardBy(() => pick("Major"));
  await expect.poll(() => kept).toEqual([["Minor"], ["Major"]]);
});
