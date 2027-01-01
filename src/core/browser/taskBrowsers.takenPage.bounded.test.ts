import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, flush, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostLoadOutcome } from "../host";
import { WebSignIns } from "./webSignIns";

/**
 * Take control of a browser whose crewmate asked for a sign-in moves its page
 * to the kept profile (docs/task-browser.md, "Taking control"). The rule: the
 * app says the captain holds the page only once that move is over, so nothing
 * they type or press goes to a page the take then closes.
 *
 * The phones' sign-in journeys failed on it at random: with a second journey
 * on the same Mac the kept profile's Chrome took seconds to start, and the
 * email went to the page it replaced.
 *
 * Every order of up to two of the events below, before, between and after the
 * move's own steps, on the real browsers over the stand-in host. The captain
 * taps the page after every step, as a phone would that read the fact then.
 */

const SITE = "console.cloud.example";
const PAGE = `https://${SITE}/apis/credentials`;
const TAP = {
  kind: "pointer",
  type: "down",
  x: 10,
  y: 20,
  button: "left",
  clickCount: 1,
  modifiers: 0,
} as const;

const EVENTS = [
  "take again",
  "resize",
  "the page moves",
  "the crewmate reads",
  "return",
  "stop",
] as const;
/** The take's own steps: the kept page opens and then finishes loading, or it never opens. */
const MOVES = {
  "the kept page opens": ["opened", "loaded"],
  "the kept page cannot open": ["refused"],
} as const;
type Move = keyof typeof MOVES;
type Step = (typeof EVENTS)[number] | (typeof MOVES)[Move][number];

/** Every list that keeps `own` in order and puts up to `room` events anywhere around it. */
function orders(own: readonly Step[], room: number): Step[][] {
  const [first, ...rest] = own;
  return [
    ...(first === undefined ? [[]] : orders(rest, room).map((order) => [first, ...order])),
    ...(room === 0
      ? []
      : EVENTS.flatMap((event) => orders(own, room - 1).map((order) => [event, ...order]))),
  ];
}

/** What the rule says is wrong in one order; nothing when it holds. */
async function wrongIn(order: readonly Step[], move: Move): Promise<string[]> {
  let settleOpen: ((opens: boolean) => void) | undefined;
  let endLoad: ((outcome: HostLoadOutcome) => void) | undefined;
  let held = false;
  const h = harness({
    signIns: new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000),
    now: () => 1_000,
    holdOpen: () =>
      held
        ? new Promise((resolve, reject) => {
            settleOpen = (opens) => (opens ? resolve() : reject(new Error("no browser started")));
          })
        : Promise.resolve(),
  });
  const phone = () => undefined;
  h.browsers.watch("t1", phone);
  const crew = h.browsers.forTask("t1");
  await crew.navigate({ url: PAGE });
  const asked = await h.browsers.requestHelp("t1", {
    site: SITE,
    reason: "The credentials page needs your sign-in",
    after: "create the key",
    signIn: true,
  });
  if (!asked.ok) throw new Error(asked.text);
  held = true;
  const add = h.pages.push.bind(h.pages);
  h.pages.push = (...added: FakePage[]) => {
    for (const page of added)
      page.pendingLoad = new Promise((resolve) => {
        endLoad = resolve;
      });
    return add(...added);
  };
  const wrong: string[] = [];
  /** Each page a tap reached while the app said the captain held it. */
  const tapped = new Set<FakePage>();
  let stopped = false;
  /** The crewmate has it back, and no later take ended that. */
  let returned = false;
  const settle = async () => {
    for (let turn = 0; turn < 4; turn += 1) await flush();
  };
  const tap = async (after: string) => {
    const fact = h.browsers.fact("t1");
    const holds = fact?.state === "open" && fact.control === "captain";
    const before = h.pages.map((page) => page.effects.length);
    const answer = await h.browsers.captainInput("t1", TAP);
    const reached = h.pages.filter((page, at) =>
      page.effects.slice(before[at]).includes("input pointer down"),
    );
    if (answer.ok !== holds) wrong.push(`after ${after}: held ${holds}, tap taken ${answer.ok}`);
    if (reached.length !== (holds ? 1 : 0))
      wrong.push(`after ${after}: held ${holds}, tap reached ${reached.length} pages`);
    for (const page of reached) tapped.add(page);
  };

  const run: Record<Step, () => void> = {
    "take again": () => {
      returned = false;
      void h.browsers.takeControl("t1", asked.handle);
    },
    resize: () => h.browsers.sizeView("t1", phone, { width: 393, height: 585 }),
    "the page moves": () => {
      const page = h.pages.findLast((one) => !one.closed);
      page?.opened.onNavigated(`${PAGE}?moved=1`);
    },
    "the crewmate reads": () => void crew.inspect({}),
    return: () => {
      void h.browsers.returnControl("t1", asked.handle).then(({ ok }) => {
        returned ||= ok;
      });
    },
    stop: () => {
      h.browsers.stopByCaptain("t1");
      stopped = true;
    },
    opened: () => settleOpen?.(true),
    refused: () => settleOpen?.(false),
    loaded: () => {
      const page = h.pages.at(-1) as FakePage;
      if (!page.closed) {
        page.current = PAGE;
        page.opened.onNavigated(PAGE);
      }
      endLoad?.({ ok: true });
    },
  };

  const take = h.browsers.takeControl("t1", asked.handle);
  await settle();
  await tap("the take");
  for (const step of order) {
    run[step]();
    await settle();
    await tap(step);
  }
  const answer = await take;
  if (stopped) return wrong;
  for (const page of tapped) if (page.closed) wrong.push("a page the captain tapped was closed");
  if (!answer.ok) wrong.push("the take was refused");
  const fact = h.browsers.fact("t1");
  const control = fact?.state === "open" ? fact.control : undefined;
  if (control !== (returned ? undefined : "captain")) wrong.push(`it ended held by ${control}`);
  const open = h.pages.filter((page) => !page.closed);
  if (open.length !== 1 || (open[0]?.opened.kept === true) !== (move === "the kept page opens"))
    wrong.push("it ended on another page than the take's");
  return wrong;
}

it("bounded check: no order gives the captain a page its take then replaces", async () => {
  const cases = (Object.keys(MOVES) as Move[]).flatMap((move) =>
    orders(MOVES[move], 2).map((order) => ({ move, order })),
  );
  // Six events: 1, 6 or 36 lists of them, around the move's two steps in 1, 3 or 6 ways, or its one in 1, 2 or 3.
  expect(cases).toHaveLength(1 + 6 * 3 + 36 * 6 + (1 + 6 * 2 + 36 * 3));
  const broken: string[] = [];
  for (const { move, order } of cases)
    for (const wrong of await wrongIn(order, move)) broken.push(`${order.join(", ")}: ${wrong}`);
  expect(broken).toEqual([]);
});
