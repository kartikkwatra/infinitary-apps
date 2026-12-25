import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { BrowserCommandContext } from "vitest/node";
import { commandChromiumOptions } from "./browserChromiumTemp";
import type { GuardMediaCase, GuardMediaReading } from "./browserProvided";

/**
 * The task browser's page guard (`pickerGuard`, src/main/host/pageGuard.ts)
 * in a real Chromium page, installed as the host installs it, with the
 * host's own answer to each ask (`answerScript`, src/main/host/pageHold.ts):
 * no, as the core answers while the crewmate drives, or yes, as the
 * captain's Allow once is. Each case clicks a site's button, as the
 * crewmate's own click does, which asks for the camera, the microphone or
 * both as the case says: through the page's own function, one from a frame
 * on the page, or one of the two older callback functions on Navigator. The
 * site holds the camera and microphone grants, as a site does
 * in Chrome's kept profile while another browser there holds the captain's
 * Allow once. The browser's camera and microphone are Chromium's stand-ins,
 * never the computer's. A reading gives the kinds of the tracks the page
 * got, or the error it met, and the kind of each ask the host heard.
 */
export async function pageGuardMedia(
  context: BrowserCommandContext,
  cases: GuardMediaCase[],
): Promise<GuardMediaReading[]> {
  const { pickerGuard } = await context.project.import<
    typeof import("../../src/main/host/pageGuard")
  >(join(context.project.config.root, "src/main/host/pageGuard.ts"));
  const { answerScript } = await context.project.import<
    typeof import("../../src/main/host/pageHold")
  >(join(context.project.config.root, "src/main/host/pageHold.ts"));
  const kind = context.page.context().browser()?.browserType();
  if (!kind) throw new Error("The test's page has no browser to launch another of its kind from");
  const browser = await kind.launch(
    commandChromiumOptions({
      headless: true,
      args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
    }),
  );
  try {
    const own = await browser.newContext();
    await own.grantPermissions(["camera", "microphone"], { origin: SITE_ORIGIN });
    await own.route(`${SITE_ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: MEDIA_PAGE }),
    );
    const page = await own.newPage();
    const session = await own.newCDPSession(page);
    const binding = `b${randomUUID().replaceAll("-", "")}`;
    const answer = `a${randomUUID().replaceAll("-", "")}`;
    const key = randomUUID();
    let allow = false;
    let asked: string[] = [];
    session.on("Runtime.bindingCalled", (event) => {
      if (event.name !== binding) return;
      const [said, n, asking] = event.payload.split(" ");
      if (said !== "ask") return;
      asked.push(asking ?? "");
      void session
        .send("Runtime.evaluate", {
          expression: answerScript(answer, key, Number(n), allow),
          contextId: event.executionContextId,
        })
        .catch(() => undefined);
    });
    // Without its page domain on, this second session's scripts never run in a new document.
    await session.send("Page.enable");
    await session.send("Runtime.enable");
    await session.send("Runtime.addBinding", { name: binding });
    await session.send("Page.addScriptToEvaluateOnNewDocument", {
      source: pickerGuard(binding, answer, key),
      runImmediately: true,
    });
    const readings: GuardMediaReading[] = [];
    for (const each of cases) {
      await page.goto(`${SITE_ORIGIN}/`);
      allow = each.who === "captain";
      asked = [];
      await page.evaluate((chosen) => {
        (globalThis as unknown as { mediaCase: GuardMediaCase }).mediaCase = chosen;
      }, each);
      await page.click("#ask");
      const got = await page.evaluate(
        () =>
          new Promise<{ tracks: string[]; error: string }>((resolve) => {
            const site = globalThis as unknown as {
              answered: Promise<{ tracks: string[]; error: string }>;
            };
            void site.answered.then(resolve);
            setTimeout(() => resolve({ tracks: [], error: "no answer" }), 2_000);
          }),
      );
      readings.push({ case: each, ...got, asked: [...asked] });
    }
    return readings;
  } finally {
    await browser.close();
  }
}

const SITE_ORIGIN = "https://media.example";

/**
 * A site whose button asks for what the page's `mediaCase` says. `answered`
 * settles with the kinds of the stream's tracks, each stopped at once, or the
 * name of the error the request met.
 */
const MEDIA_PAGE = `<!doctype html>
<meta charset="utf-8">
<button id="ask" style="width: 200px; height: 80px">Start the camera</button>
<script>
  const WANTED = { camera: ["video"], microphone: ["audio"], both: ["audio", "video"] };
  const VALUES = {
    plain: () => true,
    "track constraints": (member) => (member === "video" ? { width: 320 } : { echoCancellation: false }),
    null: () => null,
    "document.all": () => document.all,
  };
  const constraintsOf = (chosen) => {
    const wanted = WANTED[chosen.wants];
    const last = wanted[wanted.length - 1];
    if (chosen.form === "proxy") {
      let reads = 0;
      return new Proxy({}, {
        get: (_, member) => (member === last ? reads++ > 0 : wanted.includes(member) || undefined),
      });
    }
    const made = {};
    for (const member of wanted) {
      if (chosen.form === "getter" && member === last) {
        let reads = 0;
        Object.defineProperty(made, member, { get: () => reads++ > 0, enumerable: true });
      } else {
        made[member] = (VALUES[chosen.form] || VALUES.plain)(member);
      }
    }
    return chosen.form === "inherited" ? Object.create(made) : made;
  };
  const called = (call, owner, constraints) =>
    new Promise((resolve, reject) => {
      try { call.call(owner, constraints, resolve, reject); } catch (error) { reject(error); }
    });
  const request = (chosen, constraints) => {
    switch (chosen.path) {
      case "own":
        return navigator.mediaDevices.getUserMedia(constraints);
      case "frame": {
        const frame = document.createElement("iframe");
        document.body.appendChild(frame);
        return frame.contentWindow.MediaDevices.prototype.getUserMedia.call(navigator.mediaDevices, constraints);
      }
      case "webkitGetUserMedia":
        return called(navigator.webkitGetUserMedia, navigator, constraints);
      case "navigator.getUserMedia":
        return called(navigator.getUserMedia, navigator, constraints);
    }
  };
  document.getElementById("ask").addEventListener("click", () => {
    const chosen = globalThis.mediaCase;
    globalThis.answered = (async () => {
      try {
        const stream = await request(chosen, constraintsOf(chosen));
        const tracks = stream.getTracks();
        for (const track of tracks) track.stop();
        return { tracks: tracks.map((track) => track.kind).sort(), error: "" };
      } catch (error) {
        return { tracks: [], error: error && error.name ? error.name : String(error) };
      }
    })();
  });
</script>`;
