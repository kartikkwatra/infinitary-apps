import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HostCapabilities, HostTaskBrowser } from "@core/host";
import type { Core } from "@core/index";
import { BROWSER_RETURNED_OPENING } from "@core/orchestrator/captainWakes";
import { BROWSER_SIGN_IN_STEP } from "@core/pi/cardTool";
import { forkChildProcess } from "@core/sql/forkChildProcess";
import { seedTask } from "@core/tasks/seedTask";
import { type ChromeEngine, createChromeEngine } from "../../src/main/host/chrome/chromeEngine";
import { findChrome } from "../../src/main/host/chrome/findChrome";
import type { Scenario, ScenarioAnswer } from "../e2e/mockProvider";
import { providerMessages } from "../e2e/providerRequest";
import { hangsOnce } from "../e2e/scenarios/interruptFirstmate";
import { buildAxiProcess } from "./axiProcessBuild";
import { BEFORE_CALLS, callAsks } from "./phoneCall";
import { clearPhoneCards } from "./phoneCrewCards";
import { scratchDir } from "./scratchDirs";

/**
 * The phones' browser part (docs/ios.md, "A task's browser"): the test home's task browsers are the Google
 * Chrome installed on the computer that runs it, driven by the app's own engine, on a small site served beside it that
 * asks for an email, a password and then a code, and whose account page raises a dialog and asks to notify. A scripted
 * crewmate opens the site, asks the captain to sign in and ends its turn; once the captain returns its browser it
 * raises a card with the browser's button. Everything between the phone's touch and the site is the product's own.
 */
const EMAIL = "sam@example.com";
const PASSWORD = "harbour-light-42";
const CODE = "314159";
/** What the crewmate's brief says, which `phoneBrowserCrew` answers. */
const CREW_MARKER = "Read the harbour account at ";
const REQUEST_TITLE = "Sign in to the harbour account";
const BACK_TITLE = "The harbour account is open";

const shell = (
  title: string,
  body: string,
) => `<!doctype html><html lang="en"><head><title>${title}</title>
<meta name="viewport" content="width=device-width"><style>
body { margin: 0; padding: 24px; background: #f4f7f9; color: #17212b; font: 17px system-ui, sans-serif; }
label { display: block; margin: 16px 0 6px; } h1 { font-size: 26px; }
input, button { display: block; box-sizing: border-box; width: 100%; max-width: 360px; height: 48px; padding: 0 14px; border: 1px solid #9fb0bf; border-radius: 10px; font: inherit; }
button { margin-top: 24px; border: 0; background: #14507a; color: #fff; }
li { height: 72px; }
</style></head><body>${body}</body></html>`;

const signInPage = shell(
  "Harbour account",
  `<h1>Harbour account</h1><form method="post" action="/password">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username">
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
<button id="go">Sign in</button></form>`,
);
const codePage = shell(
  "Enter your code",
  `<h1>Enter your code</h1><p>We sent a code to your phone.</p><form method="post" action="/code">
<label for="code">Code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code">
<button id="go">Continue</button></form>`,
);
const accountPage = shell(
  "Your harbour account",
  `<h1>Signed in</h1><button id="book">Book berth 3</button><button id="alerts">Tell me when one is free</button>
<p id="said"></p><p>Your berths this season</p><ol>${Array.from({ length: 40 }, (_, at) => `<li>Berth ${at + 1}</li>`).join("")}</ol>
<script>
const said = (words) => { document.getElementById("said").textContent = words; };
document.getElementById("book").onclick = () => said(confirm("Book berth 3 for June?") ? "booked" : "not booked");
document.getElementById("alerts").onclick = async () => said("alerts " + (await Notification.requestPermission()));
</script>`,
);

/** The site a crewmate cannot sign in to itself, and what it was given: whether each word was right, never the words. */
function harbourSite() {
  const heard = { email: false, password: false, code: false, tries: 0 };
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    let body = "";
    for await (const chunk of request) body += chunk.toString();
    const sent = new URLSearchParams(body);
    const path = new URL(request.url ?? "/", "http://site").pathname;
    const signedIn = (request.headers.cookie ?? "").includes("harbour=in");
    const to = (location: string, cookie?: string) => {
      response.writeHead(303, { location, ...(cookie ? { "set-cookie": cookie } : {}) }).end();
    };
    if (request.method === "POST" && path === "/password") {
      heard.tries += 1;
      heard.email = sent.get("email") === EMAIL;
      heard.password = sent.get("password") === PASSWORD;
      return to(heard.email && heard.password ? "/code" : "/");
    }
    if (request.method === "POST" && path === "/code") {
      heard.code = sent.get("code") === CODE;
      return heard.code
        ? to("/account", "harbour=in; Max-Age=86400; HttpOnly; Path=/")
        : to("/code");
    }
    const page = path === "/code" ? codePage : path === "/account" && signedIn ? accountPage : null;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(page ?? (signedIn ? accountPage : signInPage));
  };
  let server: Server | undefined;
  return {
    heard,
    async url(): Promise<string> {
      if (!server) {
        server = createServer((request, response) => void answer(request, response));
        await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
      }
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    },
    async stop() {
      server?.closeAllConnections();
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    },
  };
}

/** The test home's task browsers, in the Chrome installed here. Nothing starts until a part opens a page. */
function chromeHost(root: string) {
  /** Pages Chrome is photographing now, for whoever watches. */
  let photographed = 0;
  const engine = (name: string, kept?: { kept: true }): ChromeEngine =>
    createChromeEngine({
      ...kept,
      executable: () => findChrome(process.platform, process.env, homedir()),
      platform: process.platform,
      profileDir: join(root, name),
      downloadsDir: join(root, `${name}-downloads`),
      env: () => process.env,
      // A page here never reads or writes the clipboard of the computer that runs the part.
      clipboard: {
        readText: () => "",
        keep: () => undefined,
        clear: () => undefined,
        empty: () => true,
        read: () => ({ text: "", html: "", png: "" }),
        write: () => undefined,
      },
      log: (line) => console.info(line),
    });
  const engines = { empty: engine("chrome"), kept: engine("chrome-kept", { kept: true }) };
  const browser: HostTaskBrowser = {
    open: async (input) => {
      const page = await (input.kept ? engines.kept : engines.empty).open(input);
      const watch = page.watch.bind(page);
      page.watch = (onFrame) => {
        photographed += 1;
        const stop = watch(onFrame);
        let stopped = false;
        return () => {
          if (!stopped) photographed -= 1;
          stopped = true;
          stop();
        };
      };
      return page;
    },
    kept: {
      forget: async (...asked) => engines.kept.forget?.(...asked),
      forgetAll: async () => engines.kept.forgetAll?.(),
    },
  };
  return {
    browser,
    photographed: () => photographed,
    pages: () => [...engines.empty.pages(), ...engines.kept.pages()],
    async stop() {
      await Promise.all([engines.empty.stop(), engines.kept.stop()]);
    },
  };
}

/** The crewmate's own turns: it asks for the sign-in, and once its browser is back it says so on a card. */
const phoneBrowserCrew: Scenario =
  () =>
  (request): ScenarioAnswer | undefined => {
    if (request.isFirstmate || !request.wantsStream || !request.body.includes(CREW_MARKER))
      return undefined;
    if (request.hasToolResults) return { text: "Waiting on the captain." };
    if (request.latestUserTail.includes(BROWSER_RETURNED_OPENING))
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              id: "harbour-open",
              title: BACK_TITLE,
              body: "<p>I can read the berths now. The page is behind this card's button.</p>",
              browser_button: "The harbour account",
              actions: [
                { id: "book", label: "Book berth 3", default: true },
                { id: "wait", label: "Not yet" },
              ],
            },
          },
        ],
      };
    const site = /Read the harbour account at http:\/\/([\d.]+:\d+)/.exec(request.body)?.[1] ?? "";
    return {
      calls: [
        {
          name: "emit_card",
          args: {
            id: "harbour-sign-in",
            title: REQUEST_TITLE,
            body: "<p>The harbour site asks for your password and the code it texts you.</p>",
            browser_handoff: {
              site,
              reason: "The harbour account needs your sign-in",
              after: "read the berths and ask which one to book",
            },
            browser_sign_in: true,
            actions: [
              { id: "leave", label: "Leave waiting" },
              {
                id: "sign-in",
                label: BROWSER_SIGN_IN_STEP,
                default: true,
                effect: { kind: "open", target: "browser" },
              },
            ],
          },
        },
      ],
    };
  };

/** What the page itself says of its size and place, and where its controls stand. */
const PAGE_READING = `(() => {
  const box = (id) => {
    const at = document.getElementById(id)?.getBoundingClientRect();
    return at ? { x: at.x + at.width / 2, y: at.y + at.height / 2 } : null;
  };
  return JSON.stringify({
    path: location.pathname, width: innerWidth, height: innerHeight, scrolled: scrollY, search: location.search,
    focus: document.activeElement?.id ?? "",
    typed: document.activeElement?.value?.length ?? 0,
    said: document.getElementById("said")?.textContent ?? "",
    boxes: Object.fromEntries(["email", "password", "code", "go", "book", "alerts"].map((id) => [id, box(id)])),
  });
})()`;

type Until = (predicate: () => boolean) => Promise<void>;

/** The part's controls. `heard` is told every call the phone makes, as it arrives. */
function browserControls(
  core: Core,
  host: ReturnType<typeof chromeHost>,
  until: Until,
  bodies: () => readonly string[],
) {
  const site = harbourSite();
  const calls: string[] = [];
  let taskId = "";
  const cards = core.services.supervisor.cards;
  const card = (title: string) =>
    cards.snapshot().find((one) => one.taskId === taskId && one.title === title);
  /** How often the crewmate's model was told its browser is back, as its newest conversation holds it. */
  const wakes = () =>
    (bodies().findLast((body) => body.includes(CREW_MARKER)) ?? "").split(BROWSER_RETURNED_OPENING)
      .length - 1;
  return {
    /** Names each call the phone made on a task's browser, and each press of a card: never what it carried. */
    heard(channel: string): void {
      if (channel.startsWith("inf:browser:") || channel === "inf:cards:act") calls.push(channel);
    },
    async command(command: string): Promise<unknown> {
      switch (command) {
        case "POST browser-request": {
          await clearPhoneCards(core);
          const url = await site.url();
          const words = `${CREW_MARKER}${url}`;
          const task = seedTask(core.services.tasks, {
            id: "phone-harbour",
            title: "Book a berth in the harbour",
            status: "queued",
            startPolicy: "on-request",
            prompt: words,
            intent: { goal: words, userWords: words },
            shape: { kind: "unclear", kind_source: "none", deliverable: "answer" },
          });
          taskId = task.id;
          const opened = await core.services.browsers?.forTask(taskId).navigate({ url });
          if (core.services.browsers?.fact(taskId)?.state !== "open")
            throw new Error(`The harbour site did not open: ${JSON.stringify(opened)}`);
          // `direct`: this part scripts no first mate, so the start waits for no answer from one.
          const started = await core.services.supervisor.starts.startQueuedNow(taskId, {
            audience: "captain",
            direct: true,
          });
          await until(() => card(REQUEST_TITLE) !== undefined).catch((error: Error) => {
            const asked = bodies().findLast((body) => body.includes(CREW_MARKER));
            const heard = asked ? JSON.stringify(providerMessages(asked).slice(1)) : "nothing";
            const held = JSON.stringify(core.services.browsers?.fact(taskId));
            const raised = cards.snapshot().map((one) => `${one.taskId} ${one.title}`);
            throw new Error(
              `${error.message}: no sign-in card (${started}). Its browser: ${held}. Cards: ${raised.join(", ")}. Its model heard after its brief: ${heard.slice(-1500)}`,
            );
          });
          cards.flushBroadcast();
          return {
            task: taskId,
            title: REQUEST_TITLE,
            back: BACK_TITLE,
            site: new URL(url).host,
            ...{ email: EMAIL, password: PASSWORD, code: CODE },
          };
        }
        case "POST browser-taken-elsewhere":
          return core.services.browsers?.takeControl(taskId);
        case "GET browser-state": {
          const readings = await Promise.all(
            host.pages().map((page) => page.evaluate(PAGE_READING).catch(() => undefined)),
          );
          const page = readings.find((one) => typeof one === "string") as string | undefined;
          const fact = core.services.browsers?.fact(taskId);
          return {
            held: fact?.state === "open" && fact.control === "captain",
            open: fact?.state === "open",
            page: page ? JSON.parse(page) : null,
            photographed: host.photographed(),
            calls,
            signedIn: site.heard,
            request: card(REQUEST_TITLE) !== undefined,
            wakes: wakes(),
          };
        }
        default:
          return undefined;
      }
    },
    stop: async () => {
      await host.stop();
      await site.stop();
    },
  };
}

/**
 * The part's Chrome, which starts only once the part opens a page, and its controls once the core that uses it stands.
 * `browser` is the part's own home: a crewmate is given its browser only beside a real command process, and once there is
 * one its card and report go through its shell. Any other home names none, so its crewmates run the app's commands in
 * the home's own process.
 */
export async function phoneBrowser(root: string, { browser }: { browser?: boolean }) {
  const host = chromeHost(root);
  return {
    capabilities: {
      browser: host.browser,
      ...(browser && {
        axiProcess: forkChildProcess(await buildAxiProcess(scratchDir("infinitary-axi-process-"))),
      }),
    } satisfies Pick<HostCapabilities, "browser" | "axiProcess">,
    controls: (core: Core, until: Until, bodies: () => readonly string[]) =>
      browserControls(core, host, until, bodies),
  };
}

/** A computer from before a change is this build's home whose welcome leaves it out: what each leaves out, by its command. */
const OLDER: Record<string, readonly string[]> = {
  "browser-older-home": ["paced-browser-pictures"],
  "community-older-home": ["community-item-pages", "listed-pictures"],
  "carried-older-home": BEFORE_CALLS,
};
export const olderHome = (command = ""): readonly string[] => {
  const without = OLDER[command];
  if (!without) throw new Error(`no older computer is named ${command}`);
  return without;
};

/** The scripted answers the browser, call and talk-compose parts ask for. */
export const crewAsks = (options: { call?: boolean }) => [
  phoneBrowserCrew,
  hangsOnce,
  ...callAsks(options),
];
