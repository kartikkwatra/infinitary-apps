import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CARD_LOG_TYPES } from "@shared/cardPictures";
import { expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

it("returns an empty recording piece beyond the end without changing its size", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  const userData = scratchDir("dispatcher-media-");
  const core = await startCore(fakeHost(userData).host);
  try {
    const recording = readFileSync("tests/fixtures/demo/moving-box.mp4");
    const name = `task-media-${"a".repeat(32)}.mp4`;
    const directory = join(core.paths.crewmatesDir, "task-media", "cards");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, name), recording);
    expect(await core.dispatch("inf:cards:media", [name, recording.length + 1, 10])).toEqual({
      contentType: "video/mp4",
      size: recording.length,
      data: "",
    });
  } finally {
    await core.dispose();
    await catalogRefreshesSettled();
    rmSync(userData, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 20_000);

// INF-3887: a view or a phone reads a merge card's proof log by its kept name,
// as the window's log reader reads it from the frame scheme.
it("answers a kept proof log's text by its name, and refuses a name it never keeps", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  const userData = scratchDir("dispatcher-log-");
  const core = await startCore(fakeHost(userData).host);
  try {
    const text = Buffer.from(JSON.stringify({ check: "Sample chart", result: "Labels visible" }));
    const name = `task-log-${createHash("sha256").update(text).digest("hex")}.json`;
    const directory = join(core.paths.crewmatesDir, "task-log", "cards");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, name), text);
    expect(await core.dispatch("inf:cards:log", [name])).toEqual({
      contentType: CARD_LOG_TYPES.json,
      data: text.toString("base64"),
    });
    await expect(core.dispatch("inf:cards:log", ["task-log-session.jsonl"])).rejects.toThrow();
    // Issue #2231 and the choice on PR #2232 to decode at the home. The rule:
    // a kept log in any supported encoding is answered as its text in UTF-8,
    // and the kept file is left as written.
    const alphabet = ["a", "\u00e9", "\u20ac", "\ud83d\ude00", "\r\n"];
    const texts = [""];
    for (const first of alphabet) {
      texts.push(first);
      for (const second of alphabet) texts.push(first + second);
    }
    for (const body of texts) {
      const marked = Buffer.from(`\ufeff${body}`, "utf16le");
      // UTF-8 without a mark, UTF-8 with one, then both UTF-16 orders.
      const encodings = [
        Buffer.from(body),
        Buffer.from(`\ufeff${body}`),
        marked,
        Buffer.from(marked).swap16(),
      ];
      for (const [encoding, kept] of encodings.entries()) {
        const keptName = `task-log-${createHash("sha256").update(kept).digest("hex")}.txt`;
        writeFileSync(join(directory, keptName), kept);
        const which = `encoding ${encoding} of ${JSON.stringify(body)}`;
        expect(await core.dispatch("inf:cards:log", [keptName]), which).toEqual({
          contentType: CARD_LOG_TYPES.txt,
          data: Buffer.from(body).toString("base64"),
        });
        expect(readFileSync(join(directory, keptName)), which).toEqual(kept);
      }
    }
  } finally {
    await core.dispose();
    await catalogRefreshesSettled();
    rmSync(userData, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 20_000);
