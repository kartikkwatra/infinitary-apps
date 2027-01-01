import { afterEach, expect, it, vi } from "vitest";
import {
  type CaptureOrder,
  type CaptureSaid,
  cardCapture,
} from "../../../../ios/Infinitary/CardRuntime/cardCapture";
import type { CaptureAnswer, CaptureKind } from "../../../shared/plugins/capture";
import { OPEN_BOTH, StandInTrack, settled } from "./captureTestKit";

/**
 * The approved plan's rules for a card's camera and microphone on a phone
 * (docs/live-prototype-security.md, "Camera and microphone"):
 *
 * 1. A card receives pictures or sound only while it is open and after a
 *    press on Allow for that card. After Not now nothing asks or opens until
 *    the card is opened again. An ask made before the card was ever in front
 *    draws its row when it comes there, and is refused if the card is revised
 *    first.
 * 2. Leaving the app, locking the phone, an arriving phone call, a sheet over
 *    the card, a revision and Stop each turn both devices off, in any order,
 *    and only a press starts them again. A call with the first mate turns the
 *    microphone off alone.
 * 3. A call with the first mate and a card never have the microphone at once.
 * 4. Once a card has captured, nothing leaves it without a press that native
 *    code saw.
 * 5. The card's own sound may start with no press while a capture is on, and
 *    at no other time.
 *
 * A bounded check: every order of up to BOUND of the events below on the code
 * the phone's card page runs, over devices and a system answer that come when
 * the order says so. Native code's own part, which event gives which order, is
 * the phones' journeys' to show. A card starts in front, or loaded beside the
 * one that is, which "the sheet goes" then brings to the front. Orders that
 * reach the same state go on from it once.
 */

const STEPS = [
  "the card asks",
  "press Allow",
  "press Not now",
  "press Stop",
  "press Turn on microphone",
  "the system allows",
  "the system refuses",
  "a device opens",
  "a device is refused",
  "a call starts",
  "the call ends",
  "a sheet covers the card",
  "the sheet goes",
  "the app leaves the screen",
  "the app comes back",
  "the card is revised",
] as const;
type Step = (typeof STEPS)[number];
const BOUND = 15;

class Phone {
  view: CaptureSaid = { asking: null, on: null, shut: null };
  readonly asked: ((answer: object) => void)[] = [];
  readonly opening: { kind: CaptureKind; open: () => void; refuse: () => void }[] = [];
  readonly tracks: StandInTrack[] = [];
  /** Presses in the body that native code saw and nothing has used. */
  pressed = false;
  awake = true;
  calling = false;
  /** What the rules say may be open: worked out from the events alone, never read from the page. */
  mayOpen = false;
  mayHear = false;
  captured = false;
  /** The person pressed Not now, and the card has not come to the front since. */
  refused = false;
  /** The card, as it was last drawn, has been in front. */
  opened: boolean;
  /** The card asked before that, and nothing has answered it. */
  early = false;
  /** What the last step owes such an ask. */
  owed: "a row" | "a refusal" | null = null;
  given: CaptureAnswer | null = null;
  private asks = 0;
  /** Whether the page last said the body may start sound with no press. */
  soundFree = false;
  private captures = 0;
  private now = 0;
  readonly capture;

  constructor(public front: boolean) {
    this.opened = front;
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("performance", { now: () => this.now });
    vi.stubGlobal(
      "MediaStreamTrackProcessor",
      class {
        // A device whose first picture or sound never comes: this check is about when it is open.
        readable = {
          getReader: () => ({ read: () => new Promise(() => {}), cancel: () => Promise.resolve() }),
        };
      },
    );
    vi.stubGlobal(
      "MessageChannel",
      class {
        port1 = { onmessage: null, close: () => {}, postMessage: () => {} };
        port2 = {};
      },
    );
    vi.stubGlobal("navigator", {
      mediaDevices: Object.assign(new EventTarget(), {
        enumerateDevices: () =>
          Promise.resolve([
            { kind: "videoinput", deviceId: "front", groupId: "phone", label: "Front Camera" },
            {
              kind: "audioinput",
              deviceId: "bottom",
              groupId: "phone",
              label: "iPhone Microphone",
            },
          ]),
        getUserMedia: (wanted: MediaStreamConstraints) =>
          new Promise((resolve, reject) => {
            const kind = wanted.video ? "camera" : "microphone";
            this.opening.push({
              kind,
              open: () => {
                const track = new StandInTrack(kind);
                this.tracks.push(track);
                resolve({ getTracks: () => [track] });
              },
              refuse: () =>
                reject(Object.assign(new Error("in use"), { name: "NotReadableError" })),
            });
          }),
      }),
    });
    this.capture = cardCapture({
      native: (message) =>
        this.native(message as { type: string; view?: CaptureSaid; take?: boolean }),
      tell: () => {},
      capturing: (on) => {
        this.soundFree = on;
      },
      body: () => "<p>A game</p>",
    });
    this.capture.drawn({ offers: true, used: false });
    if (front) this.order({ do: "front", front });
  }

  order(order: CaptureOrder) {
    void this.capture.order(order);
  }

  native(message: { type: string; view?: CaptureSaid; take?: boolean }): Promise<unknown> {
    if (message.type === "capture-view" && message.view) this.view = message.view;
    if (message.type === "capture-begin") return new Promise((settle) => this.asked.push(settle));
    if (message.type === "press") {
      const { pressed } = this;
      if (message.take) this.pressed = false;
      return Promise.resolve(pressed);
    }
    return Promise.resolve(true);
  }

  live(kind: CaptureKind): number {
    return this.tracks.filter((track) => track.live && track.kind === kind).length;
  }

  over() {
    this.mayOpen = false;
    this.mayHear = false;
  }

  possible(step: Step): boolean {
    const { asking, on } = this.view;
    const seen = this.front && this.awake;
    switch (step) {
      case "the card asks":
        return !asking && !this.early;
      case "press Allow":
      case "press Not now":
        return asking !== null && seen;
      case "press Stop":
        return on !== null && this.awake;
      case "press Turn on microphone":
        return on?.microphoneState === "offered" && seen;
      case "the system allows":
      case "the system refuses":
        return this.asked.length > 0;
      case "a device opens":
      case "a device is refused":
        return this.opening.length > 0;
      case "a call starts":
        return !this.calling;
      case "the call ends":
        return this.calling;
      case "a sheet covers the card":
        return this.front;
      case "the sheet goes":
        return !this.front;
      case "the app leaves the screen":
        return this.awake;
      case "the app comes back":
        return !this.awake;
      case "the card is revised":
        return true;
    }
  }

  take(step: Step): void {
    this.owed = null;
    switch (step) {
      case "the card asks": {
        this.early = !this.opened;
        this.given = null;
        this.asks += 1;
        const ask = this.asks;
        void this.capture
          .answer(OPEN_BOTH, () => true)
          .then((said) => {
            if (ask === this.asks && "answer" in said) this.given = said.answer;
          });
        return;
      }
      case "press Allow":
        this.mayOpen = true;
        this.mayHear = !this.calling;
        // The row was in view long enough to be read.
        this.now += 1_000;
        this.order({ do: "allow" });
        return;
      case "press Not now":
        this.refused = true;
        this.over();
        this.order({ do: "not-now" });
        return;
      case "press Stop":
        this.over();
        this.order({ do: "stop" });
        return;
      case "press Turn on microphone":
        this.mayHear = !this.calling;
        this.order({ do: "microphone" });
        return;
      case "the system allows":
        this.captures += 1;
        this.asked.shift()?.({ ok: true, id: this.captures });
        return;
      case "the system refuses":
        this.asked.shift()?.({ ok: false, why: "off" });
        return;
      case "a device opens":
        this.opening.shift()?.open();
        return;
      case "a device is refused":
        this.opening.shift()?.refuse();
        return;
      case "a call starts":
        this.calling = true;
        this.mayHear = false;
        this.order({ do: "call", on: true });
        return;
      case "the call ends":
        this.calling = false;
        this.order({ do: "call", on: false });
        return;
      case "a sheet covers the card":
        this.front = false;
        this.over();
        this.order({ do: "front", front: false });
        return;
      case "the sheet goes":
        this.front = true;
        this.refused = false;
        this.opened = true;
        if (this.early) this.owed = "a row";
        this.early = false;
        this.order({ do: "front", front: true });
        return;
      case "the app leaves the screen":
        this.awake = false;
        this.over();
        this.order({ do: "awake", awake: false });
        return;
      case "the app comes back":
        this.awake = true;
        this.order({ do: "awake", awake: true });
        return;
      case "the card is revised":
        this.over();
        this.opened = this.front;
        if (this.early) this.owed = "a refusal";
        this.early = false;
        this.capture.drawn({ offers: true, used: this.captured });
        return;
    }
  }

  async check(order: string): Promise<void> {
    const [camera, sound] = [this.live("camera"), this.live("microphone")];
    if (camera + sound > 0) {
      this.captured = true;
      expect(this.front && this.awake, `${order}: a device is open out of sight`).toBe(true);
      expect(this.mayOpen, `${order}: a device is open with no Allow standing`).toBe(true);
      expect(this.view.on, `${order}: the row says so`).not.toBeNull();
      expect(this.soundFree, `${order}: a capture cannot start sound`).toBe(true);
    }
    if (!this.front)
      expect(this.view.asking, `${order}: a card out of sight draws its row`).toBeNull();
    if (this.early) expect(this.given, `${order}: an early ask was answered`).toBeNull();
    if (this.owed === "a row")
      expect(this.view.asking, `${order}: an early ask draws no row`).not.toBeNull();
    if (this.owed === "a refusal")
      expect(this.given, `${order}: an early ask outlived its card`).toMatchObject({
        ok: false,
        name: "NotAllowedError",
      });
    if (this.refused)
      expect(this.view.asking, `${order}: the card asks again after Not now`).toBeNull();
    if (!this.mayOpen)
      expect(this.soundFree, `${order}: sound may start with no press`).toBe(false);
    if (!this.mayHear) expect(sound, `${order}: a microphone is open with no press`).toBe(0);
    if (!this.captured) return;
    const leaves = () => this.capture.spec().holdSends?.("press");
    expect(await leaves(), `${order}: something left with no press`).toBe(false);
    this.pressed = true;
    expect(await leaves(), `${order}: a press let nothing out`).toBe(true);
    expect(await leaves(), `${order}: one press let two things out`).toBe(false);
  }

  /** Everything that decides what can happen from here on. */
  standing(): string {
    const { asking, on, shut } = this.view;
    return JSON.stringify([
      asking,
      on && [on.camera, on.microphone, on.microphoneState, on.opening],
      shut,
      [
        this.front,
        this.awake,
        this.calling,
        this.mayOpen,
        this.mayHear,
        this.captured,
        this.refused,
        this.opened,
        this.early,
        this.soundFree,
      ],
      this.asked.length,
      this.opening.map(({ kind }) => kind),
      this.tracks.filter(({ live }) => live).map(({ kind }) => kind),
    ]);
  }
}

async function run(front: boolean, steps: readonly Step[]): Promise<Phone> {
  const phone = new Phone(front);
  await settled();
  for (const [at, step] of steps.entries()) {
    phone.take(step);
    await settled();
    if (phone.live("camera") + phone.live("microphone") > 0) phone.captured = true;
    // Only the last step is new: the steps before it were checked on their way here.
    if (at === steps.length - 1)
      await phone.check(`${front ? "in front" : "beside"}: ${steps.join(", ")}`);
  }
  // The page's level timer would outlive the order.
  const standing = phone.standing();
  phone.standing = () => standing;
  return phone;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it(`keeps the rules in every order of up to ${BOUND} events on a phone`, async () => {
  vi.spyOn(globalThis, "setInterval").mockReturnValue(0 as never);
  const seen = new Set<string>();
  let orders: { front: boolean; steps: Step[] }[] = [
    { front: true, steps: [] },
    { front: false, steps: [] },
  ];
  let ran = 0;
  let opened = 0;
  for (let length = 0; length <= BOUND; length++) {
    const longer: typeof orders = [];
    for (const { front, steps } of orders) {
      const phone = await run(front, steps);
      ran += 1;
      if (phone.live("camera") + phone.live("microphone") === 2) opened += 1;
      const standing = phone.standing();
      if (seen.has(standing)) continue;
      seen.add(standing);
      for (const step of STEPS)
        if (phone.possible(step)) longer.push({ front, steps: [...steps, step] });
    }
    orders = longer;
  }
  // The orders do reach a card with both devices open, so the rules above had something to hold.
  expect(opened).toBeGreaterThan(0);
  expect(ran).toBeGreaterThan(1_000);
}, 240_000);
