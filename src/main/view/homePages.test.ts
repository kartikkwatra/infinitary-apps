import { listenOnLoopback } from "@core/integrations/loopback";
import { SignInReturns } from "@core/signInReturns";
import { type CoreInvokeChannel, parseInvokeRequest } from "@shared/ipc";
import { afterEach, expect, it, vi } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { HomePages } from "./homePages";

/**
 * Outside issue #2030: a remote MCP server's sign-in whose browser came back
 * with an address over 4,096 characters was refused between the two
 * computers, and nothing said so. The two computers here are the real parts:
 * the window's listener, the request check, the hand-over and the waiting
 * sign-in, which listens at another port as a second computer's would.
 */
const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
  vi.restoreAllMocks();
});

/**
 * A sign-in waiting on the first mate's computer, its page opened on this one;
 * `endsFirst` says there that it ended before the return's answer comes back.
 */
async function waitingThere(page = "https://auth.acme.example/authorize", endsFirst = false) {
  const ended = new AbortController();
  const wait = await listenOnLoopback({
    state: "s1",
    path: "/callback",
    signal: ended.signal,
    name: "Acme notes",
  });
  wait.answered.catch(() => {});
  const returns = new SignInReturns();
  const id = returns.open({ port: wait.port, ended: ended.signal });
  const opened: string[] = [];
  const pages = new HomePages({
    invoke: async (channel: CoreInvokeChannel, args) => {
      const [back] = parseInvokeRequest(channel as "inf:integrations:sign-in-return", args);
      const answer = await returns.deliver(back.id, back.address);
      if (endsFirst) pages.signInEnded({ id: back.id });
      return answer;
    },
    openPage: async (url) => {
      opened.push(url);
    },
    background: () => false,
    disposed: () => false,
    changed: () => {},
  });
  ends.push(() => {
    ended.abort();
    pages.dispose();
  });
  const port = await claimedPort();
  await pages.openSignInPage({ url: page, id, port }, false);
  return { wait, pages, opened, port };
}

it("hands a return of 16,000 characters to the first mate's computer", async () => {
  const { wait, port } = await waitingThere();
  const code = "c".repeat(16_000);
  const back = await fetch(`http://127.0.0.1:${port}/callback?state=s1&code=${code}`);
  expect(await back.text()).toContain("Acme notes");
  expect(back.status).toBe(200);
  expect((await wait.answered).code).toBe(code);
});

// Found by run-control.spec.ts: a quick service's sign-in is kept, and said to have ended, before
// the answer to its return is back, and the browser then showed a lost connection.
it("shows the browser the signed-in page when the sign-in ends before its answer is back", async () => {
  const { port } = await waitingThere(undefined, true);
  const back = await fetch(`http://127.0.0.1:${port}/callback?state=s1&code=quick`);
  expect(back.status).toBe(200);
  expect(await back.text()).toContain("Acme notes");
  await expect(fetch(`http://127.0.0.1:${port}/callback?state=s1&code=again`)).rejects.toThrow();
});

it("catches a return the server sends to localhost at ::1", async () => {
  const { wait, port } = await waitingThere();
  const back = await fetch(`http://[::1]:${port}/callback?state=s1&code=over-ipv6`);
  expect(back.status).toBe(200);
  expect((await wait.answered).code).toBe("over-ipv6");
});

it("says a return too long to take was refused, and logs its length without its code", async () => {
  const logged = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { pages, port } = await waitingThere();
  const code = "secretcode".repeat(2_000);
  const back = await fetch(`http://127.0.0.1:${port}/callback?state=s1&code=${code}`);
  expect(back.status).toBe(502);
  const shown = await back.text();
  expect(shown).toContain("longer than 16,384 characters");
  // Pasting the same address would be refused too, so the page does not send the person there.
  expect(shown).not.toContain("paste");
  expect(pages.waiting()).toMatchObject({ caught: false, refused: "too-long" });
  const lines = logged.mock.calls.flat().join("\n");
  expect(lines).toContain("a sign-in's return of 20024 characters was not taken");
  expect(lines).not.toContain("secretcode");
});

it("says a return the waiting sign-in turned away was refused, but not a browser's ask for an icon", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { pages, port } = await waitingThere();
  expect((await fetch(`http://127.0.0.1:${port}/favicon.ico`)).status).toBe(404);
  expect(pages.waiting()).not.toHaveProperty("refused");
  const other = await fetch(`http://127.0.0.1:${port}/callback?state=another&code=c`);
  expect(other.status).toBe(404);
  expect(pages.waiting()).toMatchObject({ caught: false, refused: "not-taken" });
  // It still listens, and the right return clears the refusal.
  const right = await fetch(`http://127.0.0.1:${port}/callback?state=s1&code=c`);
  expect(right.status).toBe(200);
  expect(pages.waiting()).toEqual({ id: pages.waiting()?.id, caught: true });
});

it("opens a sign-in page whose own address is over 4,096 characters", async () => {
  const page = `https://auth.acme.example/authorize?scope=${"notes:read+".repeat(500)}`;
  const { opened } = await waitingThere(page);
  expect(opened).toEqual([page]);
});
