import { expect, it } from "vitest";
import { deferred } from "../../../../tests/helpers/deferred";
import { solidSwitch } from "./windowSolid";

// Intent: the captain's plan for Window wash at 100% ("fade the wash to 100%,
// then switch; switch back before fading down"). A see-through page over a
// solid window loses the desktop in one frame, and a solid window left under a
// 40% wash never shows it again.

type Step = "wash 40" | "wash 100" | "reduce" | "fade ends" | "answer" | "refuse";

/** The body's fade and the window, moved one step at a time; a fade gives way as a CSS transition does. */
function desk() {
  let wash = 40;
  let reduce = false;
  let held = false;
  let shown = 0.4;
  let fade: { to: number; settle: Promise<void>; end: () => void; cancel: () => void } | null =
    null;
  let ask: { solid: boolean; answer: () => void; refuse: () => void } | null = null;
  let windowMaybeSolid = false;
  let faults = 0;
  const covers = () => wash === 100 || reduce;

  const restyle = () => {
    const to = held || covers() ? 1 : wash / 100;
    if (to === (fade?.to ?? shown)) return;
    fade?.cancel();
    const { promise, resolve, reject } = deferred<void>();
    promise.catch(() => {});
    fade = {
      to,
      settle: promise,
      end: () => resolve(),
      cancel: () => reject(new Error("cancelled")),
    };
  };
  const look = () => {
    if (windowMaybeSolid && (shown !== 1 || fade !== null)) faults += 1;
  };
  const settle = solidSwitch({
    covers,
    fades: () => (fade ? [fade.settle] : []),
    hold: (on) => {
      held = on;
      restyle();
    },
    ask: (solid) => {
      const { promise, resolve, reject } = deferred<void>();
      // The switch lands somewhere between the ask and its answer.
      if (solid) windowMaybeSolid = true;
      look();
      const done = (end: () => void) => () => {
        ask = null;
        end();
      };
      ask = {
        solid,
        answer: done(() => {
          windowMaybeSolid = solid;
          resolve();
        }),
        refuse: done(() => reject(new Error("refused"))),
      };
      return promise;
    },
  });
  const change = (make: () => void) => () => {
    make();
    restyle();
    settle();
  };
  const steps: Record<Step, () => (() => void) | null> = {
    "wash 40": () => (wash === 40 ? null : change(() => (wash = 40))),
    "wash 100": () => (wash === 100 ? null : change(() => (wash = 100))),
    reduce: () => change(() => (reduce = !reduce)),
    "fade ends": () => {
      const ending = fade;
      if (!ending) return null;
      return () => {
        shown = ending.to;
        fade = null;
        ending.end();
      };
    },
    answer: () => ask?.answer ?? null,
    refuse: () => ask?.refuse ?? null,
  };
  return {
    /** Whether the step could happen here; it is taken when it could. */
    async take(step: Step): Promise<boolean> {
      const run = steps[step]();
      if (!run) return false;
      run();
      look();
      // Every promise the switch chains on settles before the next step.
      await new Promise<void>((resolve) => setImmediate(resolve));
      look();
      return true;
    },
    read: () => ({ covers: covers(), windowMaybeSolid, shown, faults }),
  };
}

const STEPS: Step[] = ["wash 40", "wash 100", "reduce", "fade ends", "answer", "refuse"];

/** Every order of up to `length` steps that can happen, each played from a fresh desk. */
async function everyOrder(
  length: number,
  end: (at: ReturnType<typeof desk>, order: Step[]) => Promise<void>,
): Promise<number> {
  let played = 0;
  let orders: Step[][] = [[]];
  for (let size = 1; size <= length; size += 1) {
    const longer = await Promise.all(
      orders
        .flatMap((order) => STEPS.map((step) => [...order, step]))
        .map(async (order) => {
          const at = desk();
          for (const step of order) if (!(await at.take(step))) return null;
          await end(at, order);
          return order;
        }),
    );
    orders = longer.filter((order) => order !== null);
    played += orders.length;
  }
  return played;
}

it("never leaves a see-through page over a solid window, and ends as the wash says, in every order of 9 steps", async () => {
  const wrong: string[] = [];
  const played = await everyOrder(9, async (at, order) => {
    if (at.read().faults > 0) wrong.push(`${order.join(", ")}: see-through over solid`);
    // A refused ask leaves the page held opaque until the next change asks again.
    if (order.includes("refuse")) return;
    while ((await at.take("fade ends")) || (await at.take("answer")));
    const { covers, windowMaybeSolid, shown, faults } = at.read();
    if (faults > 0 || windowMaybeSolid !== covers || shown !== (covers ? 1 : 0.4))
      wrong.push(`${order.join(", ")}: ended ${JSON.stringify(at.read())}`);
  });
  expect(wrong.slice(0, 5)).toEqual([]);
  // The orders really ran: 100% reached and left again takes six steps alone.
  expect(played).toBeGreaterThan(5000);
});

it("shows the desktop again after a refused switch back, on the next change", async () => {
  const at = desk();
  for (const step of ["wash 100", "fade ends", "answer", "wash 40", "refuse"] as const)
    expect(await at.take(step)).toBe(true);
  expect(at.read()).toMatchObject({ shown: 1, windowMaybeSolid: true, faults: 0 });
  for (const step of ["reduce", "reduce", "answer", "fade ends"] as const)
    expect(await at.take(step)).toBe(true);
  expect(at.read()).toMatchObject({ shown: 0.4, windowMaybeSolid: false, faults: 0 });
});
