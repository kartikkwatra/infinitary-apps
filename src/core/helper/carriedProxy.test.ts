import { readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  CARRIED_PROXY_FILE,
  holdCarriedProxy,
  keepCarriedProxy,
  relaunchHoldingProxy,
  takeUpCarriedProxy,
} from "./carriedProxy";

/**
 * infinitary-labs/infinitary-apps#2149: a proxy address can hold a password, so the
 * kept file is the owner's alone and no failure says what is in it. What
 * is carried is ./carriedProxy.bounded.test.ts.
 */
describe("the kept proxy's privacy", () => {
  const ADDRESS = "http://dev:s3cret@proxy.example.com:8080";
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.skipIf(process.platform === "win32")("is a file only its owner reads", async () => {
    const dataDir = scratchDir("infinitary-carried-proxy-");
    const file = join(dataDir, CARRIED_PROXY_FILE);
    writeFileSync(file, "{}", { mode: 0o644 });
    await keepCarriedProxy(dataDir, { HTTPS_PROXY: ADDRESS });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("is never quoted when its file cannot be read", async () => {
    const dataDir = scratchDir("infinitary-carried-proxy-");
    // An address written in by hand, whose start the JSON parser's own words would quote.
    writeFileSync(join(dataDir, CARRIED_PROXY_FILE), ADDRESS);
    const said = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = { PATH: "/usr/bin" };
    await takeUpCarriedProxy(dataDir, env);
    await holdCarriedProxy(dataDir);
    expect(said).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(said.mock.calls)).not.toContain("dev");
    expect(env).toEqual({ PATH: "/usr/bin" });
  });
});

/**
 * infinitary-labs/infinitary-apps#2149: the app's own requests use the proxy too, by Node's
 * rule, which Node read before the app's first line. The pages' names lead
 * nowhere, so a request that skips the proxy reaches nothing.
 */
describe("the app's own requests", () => {
  type OwnProxies = typeof http & { setGlobalProxyFromEnv: () => () => void };
  const PROXY_NAME = /^(?:https?|all|no)_proxy$|^NODE_USE_ENV_PROXY$/i;

  /** The hosts a stand-in proxy was asked for, once the kept proxy was taken up in this very process. */
  async function askedOfTheProxy(kept: Record<string, string>): Promise<string[]> {
    const asked: string[] = [];
    const proxy = http.createServer((request, response) => {
      asked.push(new URL(request.url ?? "").hostname);
      response.end("hello");
    });
    // What Node tunnels it asks for by host and port alone.
    proxy.on("connect", (request, socket) => {
      asked.push((request.url ?? "").replace(/:\d+$/, ""));
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const before = { ...process.env };
    const told = vi.spyOn(http as OwnProxies, "setGlobalProxyFromEnv");
    try {
      const dataDir = scratchDir("infinitary-carried-proxy-");
      await keepCarriedProxy(dataDir, { HTTP_PROXY: address, HTTPS_PROXY: address, ...kept });
      await takeUpCarriedProxy(dataDir);
      await fetch("https://fetched.example.invalid/").catch(() => undefined);
      await new Promise<void>((done) => {
        http
          .get("http://got.example.invalid/", (response) => response.resume().on("end", done))
          .on("error", () => done());
      });
    } finally {
      for (const { value: restore } of told.mock.results) restore?.();
      told.mockRestore();
      for (const name of Object.keys(process.env))
        if (PROXY_NAME.test(name)) delete process.env[name];
      for (const [name, value] of Object.entries(before))
        if (PROXY_NAME.test(name)) process.env[name] = value;
      proxy.closeAllConnections();
      await new Promise((done) => proxy.close(done));
    }
    return asked;
  }

  it("go through the kept proxy with NODE_USE_ENV_PROXY=1", async () => {
    expect(await askedOfTheProxy({ NODE_USE_ENV_PROXY: "1" })).toEqual([
      "fetched.example.invalid",
      "got.example.invalid",
    ]);
  });

  it("go direct without it", async () => {
    expect(await askedOfTheProxy({})).toEqual([]);
  });
});

// infinitary-labs/infinitary-apps#2149: a Windows installer opens the new copy without the person's
// environment, so its first start keeps the proxy only where this copy held it first.
it("holds the proxy for the next start before an installer's hand-over ends the app", async () => {
  const dataDir = scratchDir("infinitary-carried-proxy-");
  const address = "http://proxy.example.com:8080";
  await keepCarriedProxy(dataDir, { HTTPS_PROXY: address });
  let atTheEnd: unknown;
  await relaunchHoldingProxy(dataDir, () => {
    atTheEnd = JSON.parse(readFileSync(join(dataDir, CARRIED_PROXY_FILE), "utf8"));
  });
  expect(atTheEnd).toEqual({ version: 1, proxy: { HTTPS_PROXY: address }, held: true });
});
