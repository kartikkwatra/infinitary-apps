import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileSizeWords, REFERENCED_FILE_MAX_BYTES, safeDisplayName } from "@shared/attachments";
import {
  MESSAGE_FILES_MAX_BYTES,
  messageFilesBytes,
  takeFilesWithinBudget,
} from "@shared/pictureSets";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { initAttachmentsDir, keepFiles } from "./attachments";
import { prepareComposerTurn } from "./composerTurn";
import { referencedFilesLines } from "./orchestrator/handedPictures";
import { handOverFiles } from "./orchestrator/pictureHandover";
import { ATTACHED_FILE_FIRSTMATE_HINT, REFERENCED_FILE_FIRSTMATE_HINT } from "./overflow";
import { LOCAL_MACHINE_ID } from "./session/session";

/** Deterministic PRNG (Mulberry32) so property checks are reproducible. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The largest file rule 1 tries, as whole base64 groups, then with one and two bytes more. */
const GROUPS = Math.ceil((MESSAGE_FILES_MAX_BYTES + 2 * 1024 * 1024) / 3);
const LARGEST = ["", "AA==", "AAA="].map((end) => "AAAA".repeat(GROUPS) + end);

/**
 * A base64 string whose decoded byte length is exact. It is a slice, which V8 keeps as a view of the
 * largest: built for each case instead, the strings held over 2 GB before V8 collected them.
 */
function syntheticBase64(bytes: number): string {
  return (LARGEST[bytes % 3] as string).slice(4 * (GROUPS - Math.floor(bytes / 3)));
}

describe("formal verification: message attached files", () => {
  const SEED = 20261205;

  it("rule 1 (budget): held plus taken stays within 25 MB, held files stay, and every refused file would not have fit", () => {
    const next = rng(SEED);
    const CASES = 500;
    const edgeSizes = [
      0,
      1,
      2,
      3,
      1024,
      5 * 1024 * 1024,
      MESSAGE_FILES_MAX_BYTES - 1,
      MESSAGE_FILES_MAX_BYTES,
      MESSAGE_FILES_MAX_BYTES + 1,
    ];
    for (let c = 0; c < CASES; c++) {
      const heldCount = Math.floor(next() * 4);
      const addCount = Math.floor(next() * 6);
      const pickSize = () =>
        next() < 0.35
          ? (edgeSizes[Math.floor(next() * edgeSizes.length)] ?? 0)
          : Math.floor(next() * (MESSAGE_FILES_MAX_BYTES + 2 * 1024 * 1024));
      let heldSum = 0;
      const held: { id: string; data: string; bytes: number }[] = [];
      for (let i = 0; i < heldCount; i++) {
        const bytes = Math.floor(next() * Math.max(1, MESSAGE_FILES_MAX_BYTES - heldSum + 1));
        if (heldSum + bytes <= MESSAGE_FILES_MAX_BYTES) {
          held.push({ id: `h-${i}`, data: syntheticBase64(bytes), bytes });
          heldSum += bytes;
        }
      }
      const heldSnapshot = held.map((item) => item.id);
      const items = Array.from({ length: addCount }, (_, idx) => {
        const bytes = pickSize();
        return { id: `a-${idx}`, data: syntheticBase64(bytes), bytes };
      });

      const { taken, leftOver } = takeFilesWithinBudget(held, items);
      // Held files stay untouched.
      expect(held.map((item) => item.id)).toEqual(heldSnapshot);
      // Total bytes across held + taken never exceeds 25 MB.
      const combined = [...held, ...taken];
      const exactTotal = combined.reduce((sum, item) => sum + item.bytes, 0);
      expect(messageFilesBytes(combined)).toBe(exactTotal);
      expect(exactTotal).toBeLessThanOrEqual(MESSAGE_FILES_MAX_BYTES);
      expect(taken.length + leftOver.length).toBe(items.length);

      // Taken and leftOver partition items in order, and every left-over item would not have fit
      // in the remaining room when considered.
      let takenCursor = 0;
      let leftOverCursor = 0;
      let used = heldSum;
      for (const item of items) {
        if (taken[takenCursor] === item) {
          used += item.bytes;
          takenCursor++;
        } else {
          expect(leftOver[leftOverCursor]).toBe(item);
          leftOverCursor++;
          expect(used + item.bytes).toBeGreaterThan(MESSAGE_FILES_MAX_BYTES);
        }
      }
      expect(takenCursor).toBe(taken.length);
      expect(leftOverCursor).toBe(leftOver.length);
    }
  });

  it("rule 2 (kept-copy integrity): keepFiles stores 0700/0600 copies matching sha256 and handOverFiles detects tampering or absence", async () => {
    const dir = scratchDir("infinitary-fv-files-");
    initAttachmentsDir(join(dir, "attachments"));
    const next = rng(SEED + 1);
    const CASES = 40;
    for (let c = 0; c < CASES; c++) {
      const count = 1 + Math.floor(next() * 3);
      const originals = Array.from({ length: count }, (_, idx) => {
        const len = Math.floor(next() * 4096);
        const bytes = Buffer.alloc(len);
        for (let b = 0; b < len; b++) bytes[b] = Math.floor(next() * 256);
        return { name: `doc-${c}-${idx}.pdf`, bytes };
      });
      const kept = keepFiles(
        randomUUID(),
        originals.map((o) => ({ name: o.name, data: o.bytes.toString("base64") })),
      );
      expect(kept).toHaveLength(originals.length);
      for (let i = 0; i < kept.length; i++) {
        const ref = kept[i];
        const orig = originals[i];
        if (!ref || !orig) throw new Error("missing ref");
        const expectedDigest = createHash("sha256").update(orig.bytes).digest("hex");
        expect(ref.kind).toBe("file");
        expect(ref.bytes).toBe(orig.bytes.length);
        expect(ref.sha256).toBe(expectedDigest);
        expect(readFileSync(ref.path).equals(orig.bytes)).toBe(true);
        expect(statSync(ref.path).mode & 0o777).toBe(0o600);
        expect(statSync(dirname(ref.path)).mode & 0o777).toBe(0o700);
      }

      // Intact delivery succeeds for all files.
      const intactResult = await handOverFiles(
        { receives: true, deliver: async (path) => `/handover/${path.split("/").pop()}` },
        kept,
      );
      expect(intactResult.handed).toHaveLength(kept.length);
      expect(intactResult.missing).toEqual([]);

      // Tamper or remove the first file: handOverFiles must report it missing and never deliver it.
      const first = kept[0];
      if (!first) throw new Error("no first");
      if (c % 2 === 0) {
        writeFileSync(first.path, Buffer.from("tampered-bytes"));
      } else {
        rmSync(first.path);
      }
      const deliveredPaths: string[] = [];
      const afterTamper = await handOverFiles(
        {
          receives: true,
          deliver: async (path) => {
            deliveredPaths.push(path);
            return `/handover/${path.split("/").pop()}`;
          },
        },
        kept,
      );
      expect(deliveredPaths).not.toContain(first.path);
      expect(afterTamper.missing.map((m) => m.name)).toContain(first.name);
      expect(afterTamper.handed).toHaveLength(kept.length - 1);
    }
  });

  it("rule 3 (path privacy): prepareComposerTurn emits [attached file: name, size] and never leaks private copy or local paths", () => {
    const dir = scratchDir("infinitary-fv-privacy-");
    initAttachmentsDir(join(dir, "attachments"));
    const next = rng(SEED + 2);
    const names = [
      "report.pdf",
      "Q4 budget été.xlsx",
      "archive (1).zip",
      "data\u0000bad.bin",
      "slides.pptx",
    ];
    for (let c = 0; c < 100; c++) {
      const name = names[Math.floor(next() * names.length)] ?? "report.pdf";
      const len = 1 + Math.floor(next() * 2048);
      const payload = Buffer.alloc(len, (c % 251) + 1);
      const turn = prepareComposerTurn({
        text: `Check file ${c}`,
        attachedFiles: [{ name, data: payload.toString("base64") }],
      });
      const kept = turn.messageFiles[0];
      if (!kept) throw new Error("missing kept file");
      const label = `[attached file: ${safeDisplayName(name)}, ${fileSizeWords(payload.length)}]`;
      expect(turn.text).toContain(label);
      expect(turn.text).toContain(ATTACHED_FILE_FIRSTMATE_HINT);
      expect(turn.text).not.toContain(kept.path);
      expect(turn.text).not.toContain(dir);
      expect(turn.receipt).toBe(`Check file ${c}`);
      expect(turn.receipt).not.toContain(kept.path);
    }
  });

  it("rule 4 (big-file references): reference files copy zero bytes at send, take zero kept-file budget, and emit unified home/work brief instructions", () => {
    const dir = scratchDir("infinitary-fv-refs-");
    const attachDir = join(dir, "attachments");
    initAttachmentsDir(attachDir);
    const next = rng(SEED + 3);
    const computers = [
      { computer: "home", computerId: LOCAL_MACHINE_ID },
      { computer: "MacBook Pro", computerId: "dev-mbp" },
      { computer: "BuildBox", computerId: "dev-build" },
    ];
    const targetMachines = [LOCAL_MACHINE_ID, "dev-mbp", "dev-build"];
    const CASES = 200;

    for (let c = 0; c < CASES; c++) {
      const source = computers[Math.floor(next() * computers.length)] ?? computers[0];
      if (!source) throw new Error("missing source");
      const taskMachine =
        targetMachines[Math.floor(next() * targetMachines.length)] ?? LOCAL_MACHINE_ID;
      const bytes =
        MESSAGE_FILES_MAX_BYTES +
        1 +
        Math.floor(next() * (REFERENCED_FILE_MAX_BYTES - MESSAGE_FILES_MAX_BYTES));
      const sha256 = createHash("sha256").update(`ref-${c}-${bytes}`).digest("hex");
      const name = `dataset-${c}.bin`;
      const path = `/Users/alice/files/my data/${name}`;

      // Reference files consume 0 bytes of the 25 MB kept-file budget and are always taken.
      const heldKept = [{ id: "h", data: syntheticBase64(MESSAGE_FILES_MAX_BYTES) }];
      const refChip = { id: "r", data: "", reference: true as const };
      const budget = takeFilesWithinBudget(heldKept, [refChip]);
      expect(budget.taken).toEqual([refChip]);
      expect(budget.leftOver).toEqual([]);
      expect(messageFilesBytes([...heldKept, ...budget.taken])).toBe(MESSAGE_FILES_MAX_BYTES);

      // prepareComposerTurn writes zero files for references and stamps the authenticated computer.
      const turn = prepareComposerTurn(
        {
          text: `Inspect ${name}`,
          attachedFiles: [{ kind: "reference", name, path, bytes, sha256 }],
        },
        source,
      );
      expect(existsSync(attachDir)).toBe(false);
      expect(turn.messageFiles).toEqual([
        {
          kind: "reference",
          name,
          path,
          bytes,
          sha256,
          computer: source.computer,
          computerId: source.computerId,
        },
      ]);
      expect(turn.text).toContain(
        `[attached file: ${name}, ${fileSizeWords(bytes)}, stays on ${source.computer}: ${path}]`,
      );
      expect(turn.text).toContain(REFERENCED_FILE_FIRSTMATE_HINT);

      // Unified brief/steer formatter handles both home and work computers.
      const brief = referencedFilesLines(
        turn.messageFiles.filter((f) => f.kind === "reference"),
        taskMachine,
      );
      expect(brief).toContain(name);
      expect(brief).toContain(path);
      expect(brief).toContain(sha256);
      expect(brief).toContain("infinitary-files-axi get");
      if (source.computerId === taskMachine) {
        expect(brief).toContain("stays on this computer");
        expect(brief).toContain("Read it there directly");
      } else {
        expect(brief).toContain(`stays on ${source.computer}`);
        expect(brief).toContain("Copy it into your hand-over folder with");
        expect(brief).toContain("out of reach");
      }
    }
  });
});
