import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { BROWSER_PUSH_SHOWN_PATH } from "@shared/browserPush";
import { BROWSER_CHALLENGE_PATH, BROWSER_PAIR_PATH } from "@shared/browsers";
import { CONNECTION_PATH } from "@shared/connection";
import { afterEach, describe, expect, it } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { type DoorBuildText, writeDoorBuild } from "../../../tests/helpers/doorBuild";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { BrowserPairing } from "../browsers/browserPairing";
import { type BrowserDoorFiles, startBrowserDoor } from "./browserDoor";

/**
 * What a paired browser may keep of the browser door's answers, from the
 * approved plan for a faster web page. Three rules: a browser may keep only
 * the app's own files, each under a name made from their contents; one such
 * name never means two contents; and every file arrives as its smaller copy,
 * whether the browser takes Brotli or not.
 *
 * A bounded check over a real door on loopback and copies the build's own
 * step writes: every kind of answer the door gives, every set of changes to
 * four files of a build. The expected answer is worked out from each case,
 * never from the code under check.
 */

type Answer = { status: number; headers: Record<string, unknown>; body: Buffer };
type Asked = { method?: string; headers?: Record<string, string>; body?: string };

const closing: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

async function opened(files: BrowserDoorFiles) {
  const port = await claimedPort();
  const pairing = new BrowserPairing({ dir: join(scratchDir("browser-copy-keys-"), "browsers") });
  closing.push(() => pairing.close());
  const door = startBrowserDoor({
    browsers: pairing,
    files: () => files,
    accept: (_request, socket) => socket.destroy(),
    allows: () => true,
    tailscale: () => null,
    facts: () => ({ protocolVersion: "1.0.0", appVersion: "0.8.24" }),
    // As the home's frame hosts answer: a card's picture says it may be kept, a missing one is null.
    frames: async (path) => {
      if (path.endsWith("/broken")) throw new Error("the frame host failed");
      return path.endsWith("/berth.png")
        ? new Response(new Uint8Array([137, 80, 78, 71]), {
            headers: {
              "content-type": "image/png",
              "cache-control": "private, max-age=31536000, immutable",
            },
          })
        : null;
    },
    port,
    onProblem: () => {},
  });
  closing.push(() => door.close());
  pairing.invite();
  await door.reconcile();
  const ask = (path: string, asked: Asked = {}) =>
    new Promise<Answer>((done, fail) => {
      const made = request(
        {
          host: "127.0.0.1",
          port,
          path,
          method: asked.method ?? "GET",
          headers: { host: `localhost:${port}`, ...asked.headers },
        },
        (response) => {
          const parts: Buffer[] = [];
          response.on("data", (part: Buffer) => parts.push(part));
          response.on("end", () =>
            done({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(parts),
            }),
          );
        },
      );
      made.on("error", fail);
      made.end(asked.body);
    });
  return { ask, origin: `http://localhost:${port}` };
}

/** A browser may keep an answer unless it says no-store, whatever else it says. */
const mayKeep = (answer: Answer) => !/\bno-store\b/.test(String(answer.headers["cache-control"]));

const FILES = [
  "assets/index-Bx1.js",
  "assets/styles-Dk7.js",
  "assets/de.generated-Ab3.js",
  "assets/index-Cq2.css",
  "assets/spacegrotesk-vietnamese-Zl6.woff2",
  "web/bridge.js",
];

const folderIn = (page: Answer) =>
  page.body.toString("utf8").match(/\/app\/([0-9a-f]{32})\/web\/bridge\.js/)?.[1] ?? "";

// What browsers send, and what a header may say of Brotli: Chromium over any address, Safari
// over plain http, a refusal by weight, none, and any coding at all.
const ENCODINGS = [
  { sent: "gzip, deflate, br, zstd", brotli: true },
  { sent: "gzip;q=0.8, BR;q=0.5", brotli: true },
  { sent: "gzip, deflate", brotli: false },
  { sent: "br;q=0, gzip", brotli: false },
  { sent: "*", brotli: false },
  { sent: undefined, brotli: false },
];

describe("what a browser keeps of the browser door", () => {
  it("is only the app's own files under this build's folder, of every kind of answer", async () => {
    const files = await writeDoorBuild(scratchDir("browser-copy-kinds-"));
    const { ask, origin } = await opened(files);
    const id = folderIn(await ask("/"));
    expect(id).not.toBe("");
    const other = id.replace(/^./, (first) => (first === "0" ? "1" : "0"));
    const json = { "content-type": "application/json", origin };
    const post = (body: string, headers: Record<string, string> = json): Asked => ({
      method: "POST",
      headers,
      body,
    });
    const key = "A".repeat(32);
    const kinds: { label: string; path: string; asked?: Asked; kept?: boolean }[] = [
      ...FILES.map((path) => ({ label: `file ${path}`, path: `/app/${id}/${path}`, kept: true })),
      ...["/", "/index.html", "/pair"].map((path) => ({ label: `page ${path}`, path })),
      ...FILES.flatMap((path) => [
        { label: `another build's ${path}`, path: `/app/${other}/${path}` },
        { label: `no build's ${path}`, path: `/app/${path}` },
        { label: `posted ${path}`, path: `/app/${id}/${path}`, asked: post("{}") },
        {
          label: `another page's ${path}`,
          path: `/app/${id}/${path}`,
          asked: { headers: { origin: "https://elsewhere.example" } },
        },
        {
          label: `another host's ${path}`,
          path: `/app/${id}/${path}`,
          asked: { headers: { host: "elsewhere.example" } },
        },
      ]),
      ...[
        "files.json",
        "assets/index-Bx1.js.br",
        "assets/gone-Aa1.js",
        "index.html",
        "",
        "%2e%2e/files.json",
        "assets/%2e%2e/index.html",
        "constructor",
        "__proto__",
      ].map((name) => ({ label: `unlisted ${name}`, path: `/app/${id}/${name}` })),
      { label: "built file by its plain address", path: "/assets/index-Bx1.js" },
      { label: "entry by its plain address", path: "/web/bridge.js" },
      { label: "manifest", path: "/web/app.webmanifest" },
      { label: "worker", path: "/browser-notifications.js" },
      { label: "malformed address", path: "/%" },
      { label: "challenge", path: BROWSER_CHALLENGE_PATH, asked: post("") },
      {
        label: "challenge for a removed browser",
        path: `${BROWSER_CHALLENGE_PATH}?browser=gone`,
        asked: post(""),
      },
      { label: "challenge read", path: BROWSER_CHALLENGE_PATH, asked: { headers: json } },
      { label: "pairing refused", path: BROWSER_PAIR_PATH, asked: post("{}") },
      {
        label: "pairing from another page",
        path: BROWSER_PAIR_PATH,
        asked: post("{}", { ...json, origin: "https://elsewhere.example" }),
      },
      { label: "notification said shown", path: BROWSER_PUSH_SHOWN_PATH, asked: post("{}") },
      { label: "connection without an upgrade", path: CONNECTION_PATH },
      { label: "card picture", path: `/frame/${key}/berth.png` },
      { label: "missing frame", path: `/frame/${key}/gone` },
      { label: "failed frame", path: `/frame/${key}/broken` },
      { label: "posted frame", path: `/frame/${key}/berth.png`, asked: post("{}") },
    ];
    let cases = 0;
    let kept = 0;
    for (const kind of kinds)
      for (const encoding of ENCODINGS)
        for (const method of ["GET", "HEAD"]) {
          if (method === "HEAD" && kind.asked?.method) continue;
          cases += 1;
          const label = `${method} ${kind.label}, ${encoding.sent ?? "no encodings"}`;
          const answer = await ask(kind.path, {
            method,
            ...kind.asked,
            headers: {
              ...kind.asked?.headers,
              ...(encoding.sent === undefined ? {} : { "accept-encoding": encoding.sent }),
            },
          });
          expect(mayKeep(answer), label).toBe(kind.kept === true);
          if (!mayKeep(answer)) continue;
          kept += 1;
          expect(answer.status, label).toBe(200);
          expect(answer.headers["cache-control"], label).toBe("max-age=31536000, immutable");
          const packs = !kind.path.endsWith(".woff2");
          expect(answer.headers["content-encoding"], label).toBe(
            packs && encoding.brotli ? "br" : undefined,
          );
          // The answer turns on the header, so a cache on the way must know that it does.
          expect(answer.headers.vary, label).toBe(packs ? "Accept-Encoding" : undefined);
          if (method === "GET")
            expect(answer.headers["content-length"], label).toBe(String(answer.body.length));
        }
    expect(kept).toBe(FILES.length * ENCODINGS.length * 2);
    expect(cases).toBeGreaterThan(kept);
  });

  it("arrives as the same smaller file with Brotli and without it", async () => {
    const files = await writeDoorBuild(scratchDir("browser-copy-same-"));
    const { ask } = await opened(files);
    const id = folderIn(await ask("/"));
    const arrived: Record<string, string> = {};
    for (const path of FILES) {
      const packed = await ask(`/app/${id}/${path}`, { headers: { "accept-encoding": "br" } });
      const plain = await ask(`/app/${id}/${path}`);
      const opened = path.endsWith(".woff2") ? packed.body : brotliDecompressSync(packed.body);
      expect(opened.equals(plain.body), path).toBe(true);
      arrived[path] = plain.body.toString("utf8");
    }
    const font = "assets/spacegrotesk-vietnamese-Zl6.woff2";
    const { body } = await ask(`/app/${id}/${font}`);
    expect(body.equals(readFileSync(join(files.renderer, font)))).toBe(true);
    // Comments and spacing go; what the file does and the names in it, which a stack shows, stay.
    const styles = arrived["assets/styles-Dk7.js"] ?? "";
    expect(styles).not.toContain("Each berth");
    const module = (await import(
      `data:text/javascript;base64,${Buffer.from(styles).toString("base64")}`
    )) as {
      berthsFor(harbour: { berths: { number: number; free: boolean }[] }): number[];
      HarbourCard: { type(berths: number[]): string };
    };
    const berths = [
      { number: 4, free: true },
      { number: 7, free: false },
    ];
    expect(module.berthsFor({ berths })).toEqual([4]);
    expect(String(module.berthsFor)).toMatch(/^function berthsFor\(harbour\)/);
    // A view given to `memo` as the build writes one: nothing uses its name but a stack.
    expect(String(module.HarbourCard.type)).toMatch(/^function HarbourCard2\(berths\)/);
    expect(arrived["web/bridge.js"]).toBe(readFileSync(join(files.web, "bridge.js"), "utf8"));
  });

  it("never means two contents by one name, over every set of changes to a build", async () => {
    const changes: Partial<DoorBuildText>[] = [
      { index: "export const drawFirstCard = () => 'berth 9';\n" },
      { styles: "export const berthsFor = () => [9];\n" },
      { sheet: ".card { margin: 4px; }\n" },
      { bridge: "document.title;\n" },
    ];
    const meanings = new Map<string, Buffer>();
    const builds = 2 ** changes.length;
    const ids = new Set<string>();
    for (let set = 0; set < builds; set++) {
      const text = Object.assign({}, ...changes.filter((_change, at) => set & (1 << at)));
      const files = await writeDoorBuild(scratchDir("browser-copy-names-"), text);
      const { ask } = await opened(files);
      ids.add(folderIn(await ask("/")));
      for (const id of ids)
        for (const path of FILES) {
          const name = `/app/${id}/${path}`;
          for (const encoding of ["br", "gzip"]) {
            const answer = await ask(name, { headers: { "accept-encoding": encoding } });
            if (!mayKeep(answer)) continue;
            const meant = `${name} ${encoding}`;
            const before = meanings.get(meant);
            expect(before === undefined || before.equals(answer.body), meant).toBe(true);
            meanings.set(meant, answer.body);
          }
        }
    }
    // Each set of changes is a build of its own, so an open after an update asks for new names.
    expect(ids.size).toBe(builds);
    expect(meanings.size).toBe(builds * FILES.length * 2);
    // The same files make the same names, so an update that leaves them alone loads nothing again.
    const again = await writeDoorBuild(scratchDir("browser-copy-names-"));
    const { ask } = await opened(again);
    expect(ids.has(folderIn(await ask("/")))).toBe(true);
  });

  // A Linux package replaces the app's files while the app runs.
  it("keeps nothing of files replaced under a running door", async () => {
    const files = await writeDoorBuild(scratchDir("browser-copy-running-"));
    const { ask } = await opened(files);
    const id = folderIn(await ask("/"));
    const next = await writeDoorBuild(scratchDir("browser-copy-next-"), {
      index: "export const drawFirstCard = () => 'berth 9';\n",
      styles: "export const berthsFor = () => [9];\n",
      sheet: ".card { margin: 4px; }\n",
      bridge: "document.title;\n",
    });
    cpSync(next.renderer, files.renderer, { recursive: true });
    cpSync(next.copy, files.copy, { recursive: true });
    writeFileSync(join(files.renderer, "assets/spacegrotesk-vietnamese-Zl6.woff2"), "cut short");
    // The language is the one file both builds hold with the same bytes.
    for (const path of FILES)
      expect(mayKeep(await ask(`/app/${id}/${path}`)), path).toBe(
        path === "assets/de.generated-Ab3.js",
      );
  });
});
