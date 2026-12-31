import type { HostBrowserProxy, HostChromeFallback, HostSignInCheck } from "@core/host";
import type { CdpPipe } from "./cdpPipe";
import { challengeAnswer } from "./chromePage";

/**
 * Have an opening browser sign in to its connection guard once, from a blank
 * page of the engine's own, and say why it cannot be used if it did not
 * (docs/task-browser.md, "Installed browser engines"): an organization's
 * policy may leave it no sign-in the guard offers, or send it around the
 * guard. Asked for from script, since a policy's URLBlocklist refuses a page's
 * address and never a request its script makes. Signed in here, Chrome sends
 * the sign-in with every later connection, those it answers no challenge for
 * among them, such as a service worker's (outside issue #2334).
 */
export async function askGuard(input: {
  pipe: CdpPipe;
  /** Makes the blank page, held before anything runs in it. */
  page: () => Promise<{ targetId: string; sessionId: string }>;
  proxy: HostBrowserProxy;
  check: HostSignInCheck;
  waitMs: number;
}): Promise<"signed-in" | Extract<HostChromeFallback, "sign-in-off" | "guard-bypassed">> {
  const { pipe, proxy, check } = input;
  let close: (() => Promise<unknown>) | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopHearing: (() => void) | undefined;
  try {
    const { targetId, sessionId } = await input.page();
    close = () => pipe.send("Target.closeTarget", { targetId });
    const send = (method: string, params: Record<string, unknown> = {}): Promise<unknown> =>
      pipe.send(method, params, sessionId);
    stopHearing = pipe.on((method, params, from) => {
      if (from !== sessionId) return;
      const { requestId } = params;
      if (method === "Fetch.requestPaused") {
        void send("Fetch.continueRequest", { requestId }).catch(() => undefined);
      } else if (method === "Fetch.authRequired") {
        void send("Fetch.continueWithAuth", {
          requestId,
          authChallengeResponse: challengeAnswer(params, proxy),
        }).catch(() => undefined);
      }
    });
    await send("Fetch.enable", { handleAuthRequests: true, patterns: [{ urlPattern: "*" }] });
    await send("Runtime.runIfWaitingForDebugger");
    // The guard answers with no tunnel, so the request ends in an error, as it should.
    const asked = send("Runtime.evaluate", {
      expression: `fetch(${JSON.stringify(check.url)}, { mode: "no-cors" }).catch(() => undefined)`,
      awaitPromise: true,
    });
    asked.catch(() => undefined);
    await Promise.race([
      asked,
      new Promise((resolve) => {
        timer = setTimeout(resolve, input.waitMs);
      }),
    ]);
    const answer = check.answer();
    if (answer === "signed-in") return answer;
    return answer === "unanswered" ? "sign-in-off" : "guard-bypassed";
  } finally {
    clearTimeout(timer);
    stopHearing?.();
    check.end();
    await close?.().catch(() => undefined);
  }
}
