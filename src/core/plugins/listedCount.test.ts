import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type ManagedPolicy, UNMANAGED } from "@shared/managedPolicy";
import { DEFAULT_SHARING } from "@shared/sharing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { addCounterAt } from "../sharing/addCounter";
import { startHomeSharing } from "../sharing/homeSharing";
import { SharingService } from "../sharing/sharingService";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { addsCounted } from "./listedCount";

/**
 * INF-19745's approved plan: "when an add by listing finishes, send the item's id once to the
 * counter, with no other field, identifier or version; a failed send is dropped, never kept or
 * retried; an update, the person's own item, a source build and a test never count", and with
 * Diagnostics off "nothing is counted". The real decision, sharing service and request, against a
 * counter on this computer that writes down every byte it is sent.
 */

const closing: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const close of closing.splice(0)) close();
});

/** A counter that keeps each request whole, and answers as told. */
async function counterServer(status = 204) {
  const got: { line: string; headers: Record<string, unknown>; body: string }[] = [];
  const at = { status };
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      const { host: _host, ...headers } = request.headers;
      const line = `${request.method} ${request.url}`;
      got.push({ line, headers, body: Buffer.concat(parts).toString("utf8") });
      if (at.status === 0) return void request.socket.destroy();
      response.writeHead(at.status, at.status === 307 ? { Location: "/elsewhere" } : {}).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/adds`;
  return { got, at, url };
}

const listing = (id: string, author = "ana-r") => ({
  ...{ id, author, version: "1.4.2", repositoryId: 123_456_789 },
  folder: "panels/clock",
});

/** A home whose sends can be waited for. */
function home(
  settings: SettingsStore,
  url: string | null,
  { destination = "stats.example" as string | null, locked = (): boolean => false } = {},
) {
  const sends: Promise<void>[] = [];
  const sharing = new SharingService({
    settings,
    emit: () => {},
    raw: { send: async () => false, close: async () => {} },
    telemetryConfig: { websiteID: "site", version: "9.8.7" },
    destination,
    decisions: { list: () => [], count: () => 0 },
    diagnosticsLocked: locked,
    ...(url
      ? {
          addCounter: (id: string) => {
            const send = addCounterAt(url)(id);
            sends.push(send);
            return send;
          },
        }
      : {}),
  });
  return { sharing, sent: () => Promise.all(sends) };
}

const shown = (enabled = true) => ({
  ...DEFAULT_SHARING,
  diagnostics: {
    ...DEFAULT_SHARING.diagnostics,
    enabled,
    installId: enabled ? "11111111-2222-4333-8444-555555555555" : null,
    viewedAt: 5,
  },
});

describe("counting an add", () => {
  it("sends the item's id and nothing else, the same request for every item but for the id", async () => {
    const { got, url } = await counterServer();
    const settings = new SettingsStore(openInMemoryDatabase());
    settings.setSharing(shown());
    const { sharing, sent } = home(settings, url);
    const adds = addsCounted({ counter: sharing, login: () => "sam-r" });
    const next = seededRandom(19_770);
    const letters = [..."abcdefghijklmnopqrstuvwxyz0123456789"];
    const word = () =>
      Array.from({ length: 1 + Math.floor(next() * 9) }, () => pickFrom(next, letters)).join("");
    const ids = Array.from({ length: 200 }, () =>
      Array.from({ length: 1 + Math.floor(next() * 5) }, word).join("-"),
    );
    for (const id of ids) {
      const author = pickFrom(next, ["ana-r", "li-wen", "Tokyo-Ana"]);
      adds.finished({
        listing: listing(id, author),
        installedAt: pickFrom(next, [null, undefined]),
      });
      await sent();
    }
    expect(got.map(({ body }) => body)).toEqual(ids.map((id) => `{"id":"${id}"}`));
    for (const { line, headers, body } of got) {
      expect(line).toBe("POST /v1/adds");
      expect(headers).toEqual({
        accept: "*/*",
        "accept-encoding": "gzip, deflate",
        "accept-language": "*",
        connection: "keep-alive",
        "content-length": String(body.length),
        "content-type": "application/json",
        "sec-fetch-mode": "cors",
        "user-agent": "infinitary",
      });
    }
  });

  it("goes only when every condition holds, in every combination, and never twice", async () => {
    const { got, url } = await counterServer();
    const settings = new SettingsStore(openInMemoryDatabase());
    const yes = [true, false];
    let cases = 0;
    let counted = 0;
    for (const enabled of yes)
      for (const viewed of yes)
        for (const locked of yes)
          for (const destination of yes)
            for (const hasCounter of yes)
              for (const byListing of yes)
                for (const here of yes)
                  for (const login of [undefined, "sam-r", "ana-r", "ANA-R"]) {
                    cases += 1;
                    const row = shown(enabled);
                    settings.setSharing({
                      ...row,
                      diagnostics: { ...row.diagnostics, viewedAt: viewed ? 5 : null },
                    });
                    const { sharing, sent } = home(settings, hasCounter ? url : null, {
                      destination: destination ? "stats.example" : null,
                      locked: () => locked,
                    });
                    const add = {
                      listing: byListing ? listing(`case-${cases}`) : undefined,
                      installedAt: here ? 77 : null,
                    };
                    const goes =
                      enabled &&
                      viewed &&
                      !locked &&
                      destination &&
                      hasCounter &&
                      byListing &&
                      !here &&
                      login !== "ana-r" &&
                      login !== "ANA-R";
                    const adds = addsCounted({ counter: sharing, login: () => login });
                    const before = got.length;
                    expect(adds.counts(add), `case ${cases}`).toBe(goes);
                    adds.finished(add);
                    await sent();
                    expect(
                      got.slice(before).map(({ body }) => body),
                      `case ${cases}`,
                    ).toEqual(goes ? [`{"id":"case-${cases}"}`] : []);
                    counted += goes ? 1 : 0;
                  }
    expect([cases, counted]).toEqual([512, 2]);
  });

  it("drops a send that fails, and keeps nothing of it", async () => {
    const { got, at, url } = await counterServer();
    const settings = new SettingsStore(openInMemoryDatabase());
    settings.setSharing(shown());
    const kept = JSON.stringify(settings.getSharing());
    const { sharing, sent } = home(settings, url);
    const adds = addsCounted({ counter: sharing, login: () => undefined });
    for (const status of [400, 404, 503, 307, 0]) {
      at.status = status;
      adds.finished({ listing: listing("tokyo-clock"), installedAt: null });
      await sent();
    }
    expect(got.map(({ line }) => line)).toEqual(new Array(5).fill("POST /v1/adds"));
    at.status = 204;
    sharing.setSwitch("diagnostics", false);
    sharing.setSwitch("diagnostics", true);
    await sent();
    expect(got).toHaveLength(5);
    expect(kept).not.toContain("tokyo-clock");
    expect(JSON.stringify(settings.getSharing())).not.toContain("tokyo-clock");
    expect(JSON.stringify(sharing.preview())).not.toContain("tokyo-clock");
  });

  it("is a packaged build's alone, and the environment's opt-out stops it", () => {
    const counts = (packaged: boolean, env: Record<string, string>, addCounterUrl?: string) => {
      vi.unstubAllEnvs();
      // A closed port, so the launch event this start sends reaches nobody.
      vi.stubEnv("INFINITARY_UMAMI_HOST", "http://127.0.0.1:9");
      vi.stubEnv("INFINITARY_UMAMI_WEBSITE_ID", "site");
      vi.stubEnv("INFINITARY_TELEMETRY", "");
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      const settings = new SettingsStore(openInMemoryDatabase());
      settings.setSharing(shown());
      const policy = { effective: UNMANAGED as ManagedPolicy };
      const sharing = startHomeSharing({
        host: { app: { packaged, version: "9.8.7" } as never },
        settings,
        emit: () => {},
        tasks: { decisionBacklog: () => [], decisionBacklogCount: () => 0 },
        policy: { current: () => policy as never, subscribe: () => () => {} },
        standIns: addCounterUrl ? { addCounterUrl } : {},
      });
      closing.push(() => void sharing.close(0));
      return sharing.countsAdds();
    };
    expect(counts(true, {})).toBe(true);
    expect(counts(false, {})).toBe(false);
    expect(counts(false, {}, "http://127.0.0.1:9/v1/adds")).toBe(true);
    for (const off of ["0", "false", "off"])
      expect(counts(true, { INFINITARY_TELEMETRY: off })).toBe(false);
  });
});
