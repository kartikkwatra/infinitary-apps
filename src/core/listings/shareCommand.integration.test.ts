import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SENTENCE } from "../../../scripts/contributor-agreement.mjs";
import { PREVIEWS } from "../../../scripts/registry/inside.mjs";
import { pngOf } from "../../../tests/helpers/pngs";
import { readyPanel } from "../../../tests/helpers/readyPanel";
import { AUTHOR, REGISTRY } from "../../../tests/helpers/shareGitHub";
import { type ShareWorld, shareWorld, TASK } from "../../../tests/helpers/shareTask";
import type { TaskShare } from "./shareCommand";
import { keptId } from "./sharedCopyStore";
import { shareStrip } from "./shareStrip";

/**
 * The share command and the card's click, through the real gateway, git and a
 * stand-in GitHub (the approved registry plan, part share-from-app: "a panel
 * with a server.ts is refused with the plain reason", "a tree holding a
 * planted secret is stopped before the share card", "nothing leaves the
 * computer before the click", "without a GitHub sign-in the app says so").
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 60_000 });

/** Made up, in the shape of a GitHub token. */
const PLANTED = `ghp_${"a1B2c3D4e5F6".repeat(3)}`;

let world: ShareWorld;
let { root, hub, tasks, gateway, share, copies, workspace } = {} as ShareWorld;

beforeEach(() => {
  world = shareWorld();
  ({ root, hub, tasks, gateway, share, copies, workspace } = world);
});
afterEach(() => vi.unstubAllEnvs());

const panel = (files: Record<string, string | Buffer> = {}) =>
  readyPanel(join(root, "made"), { files });

const draft = (folder: string, meantPublic: string[] = [], repository?: string) =>
  share.draft({
    folder,
    name: "Tokyo clock",
    description: "The time in Tokyo.",
    license: "MIT",
    meantPublic,
    ...(repository ? { repository } : {}),
  });
const asks = () => tasks.get(TASK)?.delivery?.writeAsks ?? [];
const click = (ask: unknown) => gateway.sendAsk(TASK, String(ask));

describe("what stops a share before its card", () => {
  it.each([
    [
      "background code",
      { "server.ts": "export default () => {};\n" },
      ["server.ts:", "server code"],
    ],
    ["a planted secret", { "notes.md": `key ${PLANTED}\n` }, ["notes.md:", "secret key"]],
    [
      "a home folder's path",
      { "notes.md": "see /Users/monalisa/notes\n" },
      ["notes.md:", "home folder"],
    ],
    [
      "a name the app knows",
      { "notes.md": "made by monalisa\n" },
      ["notes.md:", '"monalisa", the person\'s account name', "--public"],
    ],
    // docs/listing-share.md: "whatever the registry refuses, by the registry's own code".
    [
      "a preview picture the registry refuses",
      { "preview-dark.png": pngOf(320, 200) },
      ["preview-dark.png", "320 pixels wide"],
    ],
  ])("%s", async (_what, files, words) => {
    const folder = panel(files);
    for (const answer of [await share.check({ folder, meantPublic: [] }), await draft(folder)]) {
      expect(answer.refused).toBe("refused");
      for (const word of words) expect(answer.text).toContain(word);
      expect(answer.text).not.toContain(PLANTED);
    }
    expect(asks()).toEqual([]);
    expect(hub.asked).toBe(0);
  });

  it("a name the app knows in the item's id or the repository's name, which no file repeats", async () => {
    const folder = join(root, "made", "monalisa");
    renameSync(panel(), folder);
    for (const answer of [
      await share.check({ folder, meantPublic: [] }),
      await draft(folder),
      await draft(panel(), [], "monalisa"),
    ])
      expect(answer.text).toContain('"monalisa", the person\'s account name');
    expect(asks()).toEqual([]);
    expect(hub.asked).toBe(0);
  });

  // The person's words: "we need to make sure picture is always required for all panel submissions".
  // Every other mix of the two is sharePictures.bounded.integration.test.ts's.
  it("a panel with no pictures, saying how to draw them and what to do when it cannot be drawn", async () => {
    const folder = panel();
    for (const name of PREVIEWS) rmSync(join(folder, name));
    for (const answer of [await share.check({ folder, meantPublic: [] }), await draft(folder)]) {
      expect(answer.refused).toBe("refused");
      for (const words of [
        ...PREVIEWS,
        "infinitary-panel-axi capture --folder",
        "--samples",
        '"Draw a panel\'s pictures"',
        "share nothing and say why on your card",
      ])
        expect(answer.text).toContain(words);
    }
    expect(asks()).toEqual([]);
    expect(hub.asked).toBe(0);
  });

  it("never lets a key through, however it is named", async () => {
    const answer = await draft(panel({ "notes.md": `key ${PLANTED}\n` }), [PLANTED]);
    expect(answer.refused).toBe("refused");
  });

  it("a missing GitHub sign-in, saying how the card offers it", async () => {
    world.signedIn = false;
    const answer = await draft(panel());
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain('{"kind":"open","target":"projects","sign_in":"github.com"}');
    expect(asks()).toEqual([]);
  });
});

describe("the share card and its click", () => {
  it("shows the listing and every file whole, and what the person meant to be public", async () => {
    const notes = "made by monalisa\n<script>alert(1)</script>\n";
    const answer = await draft(panel({ "NOTES.md": notes }), ["monalisa"]);
    expect(answer.data?.meantPublic).toEqual(["monalisa"]);
    const [ask] = asks();
    if (!ask || !("share" in ask) || !ask.share) throw new Error("nothing was kept");
    const strip = await shareStrip(ask.share);
    expect(strip).toContain("made by monalisa\n&lt;script&gt;alert(1)&lt;/script&gt;\n");
    expect(strip).toContain("MIT License\n\nCopyright octocat\n");
    // The page's order: the listing and the project's copy, then the files.
    const order = [
      m.listingStripListing(),
      m.listingStripFork({ project: REGISTRY }),
      m.listingStripFiles(),
      m.listingStripMeantPublic(),
    ].map((words) => strip.indexOf(words));
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    for (const path of ["LICENSE", "NOTES.md", "manifest.json", "panel.tsx"])
      expect(strip).toContain(`data-inf-share-file="${path}"`);
    expect(strip).toContain("octocat/tokyo-clock");
    expect(strip).toContain("&quot;description&quot;: &quot;The time in Tokyo.&quot;");
    expect(strip).toContain('name="inf-share-agreement" value="accept" required');
    expect(strip).toContain("Version 1");
    expect(hub.asked).toBe(0);
  });

  // The approved plan for a picture of every shared panel: "the Share card shows both pictures beside
  // every file before anything is public".
  it("shows a panel's two pictures above its files", async () => {
    await draft(panel());
    const [ask] = asks();
    if (!ask || !("share" in ask) || !ask.share) throw new Error("nothing was kept");
    const strip = await shareStrip(ask.share);
    const above = strip.slice(0, strip.indexOf(m.listingStripFiles()));
    const shown = [
      ...above.matchAll(/<figure><img src="([^"]+)"[^>]*><figcaption>([^<]+)<\/figcaption>/g),
    ];
    expect(shown.map(([, , theme]) => theme)).toEqual([
      m.settingsAppearanceThemeDark(),
      m.settingsAppearanceThemeLight(),
    ]);
    const kept = shown.map(([, src]) => src);
    for (const [at, name] of ["preview-dark.png", "preview-light.png"].entries())
      expect(strip).toContain(`<img src="${kept[at]}" alt="${name}">`);
    expect(new Set(kept).size).toBe(2);
  });

  it("is refused once a file no longer holds the bytes that would be published", async () => {
    await draft(panel());
    const [ask] = asks();
    if (!ask || !("share" in ask) || !ask.share) throw new Error("nothing was kept");
    appendFileSync(join(ask.share.dir, "files", "tokyo-clock", "LICENSE"), "more\n");
    await expect(shareStrip(ask.share)).rejects.toThrow("LICENSE changed since it was drafted");
  });

  it("publishes on the click and follows the listing until it is live", async () => {
    const { data } = await draft(panel());
    expect((await share.status({})).data?.state).toBe("not sent");
    const sent = await click(data?.ask);
    expect(sent).toMatchObject({ ok: true, call: "share tokyo-clock 1.0.0" });
    expect((await share.status({})).data?.state).toBe("waiting");
    hub.accept(100);
    expect(await share.status({})).toMatchObject({
      data: { state: "listed", url: `https://github.com/${REGISTRY}/pull/100` },
    });
    expect((await click(data?.ask)).ok).toBe(false);
    expect(hub.pulls).toHaveLength(1);
  });

  it("says what the review refused, as words from outside", async () => {
    const { data } = await draft(panel());
    await click(data?.ask);
    hub.refuse(100, "Its panel reads more than its listing says.");
    const answer = await share.status({});
    expect(answer.data?.state).toBe("closed");
    expect(String(answer.data?.registrySaid)).toContain("reads more than its listing says");
  });

  it("finishes a share that stopped after the click, with no new click", async () => {
    const { data } = await draft(panel());
    expect((await share.finish()).refused).toBe("refused");
    hub.stop = { at: 2, when: "after" };
    const sent = await click(data?.ask);
    expect(sent.outcome).toMatchObject({ kind: "unknown", why: "the connection dropped" });
    hub.stop = undefined;
    expect((await share.status({})).data?.state).toBe("stopped");
    expect((await share.finish()).data?.published).toBe(true);
    expect(hub.pulls).toHaveLength(1);
    expect(hub.comments.map((said) => said.body)).toEqual([SENTENCE]);
    expect((await share.finish()).refused).toBe("refused");
  });

  it("stays stopped, never unsent, when finishing it cannot even read GitHub", async () => {
    const { data } = await draft(panel());
    hub.stop = { at: 0, when: "after" };
    await click(data?.ask);
    hub.stop = undefined;
    hub.readsLeft = 0;
    expect((await share.finish()).text).toContain("stopped partway");
    expect((await share.status({})).data?.state).toBe("stopped");
    hub.readsLeft = Number.POSITIVE_INFINITY;
    expect((await share.finish()).data?.published).toBe(true);
  });

  it("counts a pushed file as sent, though nothing else was", async () => {
    hub.make(`${AUTHOR.login}/tools`, AUTHOR);
    hub.commit(`${AUTHOR.login}/tools`, "main", { "README.md": "my tools\n" });
    const { data } = await draft(panel(), [], "tools");
    // The account, the agreement and the repository answer; the pull requests read after the push does not.
    hub.readsLeft = 3;
    const sent = await click(data?.ask);
    expect(Object.keys(hub.files(`${AUTHOR.login}/tools`, "main"))).toContain(
      "tokyo-clock/manifest.json",
    );
    expect(sent.outcome?.kind).toBe("unknown");
  });

  it("keeps no copy of what it refused", async () => {
    await draft(panel({ "notes.md": `key ${PLANTED}\n` }));
    expect(readdirSync(join(root, "share"))).toEqual([]);
  });
});

/**
 * The approved plan for linked copies: "Share never starts a second listing",
 * "sharing moves both", and Keep to myself "records what later versions leave out".
 */
describe("a new version of an item already shared", () => {
  const OWN = { kind: "panel" as const, id: "clock" };
  const TOLD = { note: "The clock is easier to read.", changed: ["The clock reads better."] };
  const send = (folder: string, more: Partial<Parameters<TaskShare["draft"]>[0]> = {}) =>
    share.draft({
      folder,
      name: "Tokyo clock",
      description: "The time in Tokyo.",
      license: "MIT",
      meantPublic: [],
      ...more,
    });

  async function sharedOnce(): Promise<string> {
    cpSync(
      join(process.cwd(), "tests/fixtures/personal-skills/tokyo-clock"),
      join(workspace, OWN.id),
      { recursive: true },
    );
    const folder = panel();
    const { data } = await send(folder, { item: OWN.id });
    expect((await click(data?.ask)).ok).toBe(true);
    world.listed = [hub.accept(100)];
    return folder;
  }

  it("links the item to its listing at the click, both copies level", async () => {
    await sharedOnce();
    expect((await copies.view(false)).items).toMatchObject([
      { ...OWN, stands: "shared", listing: "tokyo-clock", copy: { stands: "in-step" } },
    ]);
  });

  it("still goes out from a workspace whose first commit could not happen", async () => {
    execFileSync("git", ["update-ref", "-d", "HEAD"], { cwd: workspace });
    await sharedOnce();
    expect((await copies.view(false)).items).toMatchObject([
      { ...OWN, stands: "shared", listing: "tokyo-clock", copy: { stands: "unread" } },
    ]);
  });

  it("goes to the listing it has, and is refused a second one by name", async () => {
    const folder = await sharedOnce();
    const other = join(root, "made", "octo-clock");
    renameSync(folder, other);
    const answer = await send(other, { item: OWN.id });
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain('already shared as "tokyo-clock", from octocat/tokyo-clock');
    expect(await send(other, { item: "no-such" })).toMatchObject({ refused: "refused" });
    expect(asks()).toHaveLength(1);
  });

  it("holds back each change the captain kept to themself until they say that one may go out", async () => {
    const folder = await sharedOnce();
    const secret = "// Office hours follow my own calendar.\n";
    const other = "// The clock greets me by name.\n";
    for (const line of [secret, other]) {
      appendFileSync(join(workspace, OWN.id, "panel.tsx"), line);
      const seen = (await copies.view(false)).items[0]?.copy?.yours?.seen ?? "";
      expect(await copies.change({ act: "keep", item: OWN, seen })).toEqual({ done: true });
    }
    const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
    writeFileSync(join(folder, "manifest.json"), JSON.stringify({ ...manifest, version: "1.1.0" }));
    const source = readFileSync(join(folder, "panel.tsx"), "utf8");
    writeFileSync(join(folder, "panel.tsx"), source + secret + other);
    const refused = await send(folder, TOLD);
    expect(refused.refused).toBe("refused");
    expect(refused.text).toContain("keeps this change to themself");
    expect(refused.text).toContain('panel.tsx: "// Office hours follow my own calendar."');
    const names = [...(refused.text ?? "").matchAll(/--share-kept ([0-9a-f]+-[0-9a-f]+)/g)].map(
      ([, name]) => name as string,
    );
    expect(names).toHaveLength(2);

    // A yes to the first is no yes to the second, which the draft still holds.
    const one = await send(folder, { ...TOLD, sharesKept: names.slice(0, 1) });
    expect(one.refused).toBe("refused");
    expect(one.text).toContain("The clock greets me by name.");
    expect(one.text).not.toContain("Office hours");

    // Without the second's line the draft goes out, and the second stays kept past the click.
    writeFileSync(join(folder, "panel.tsx"), source + secret);
    const meant = await send(folder, { ...TOLD, sharesKept: names });
    expect(meant.refused).toBeUndefined();
    expect((await click(meant.data?.ask)).ok).toBe(true);
    expect(copies.linkedShare(OWN)?.kept.map(keptId)).toEqual(names.slice(1));
  });
});
