import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AppDataWatch } from "./appDataWatch";

// The Mac privacy control in the approved any-window plan: stop the waiting command only.
const lines = readFileSync(
  join(__dirname, "../../../tests/fixtures/privacy-log/whole-disk-search.ndjson"),
  "utf8",
)
  .split("\n")
  .filter((line) => line.includes("msgID=4855.321,"));
it("stops only a live, unanswered request belonging to this task and process", async () => {
  for (const changed of [false, true])
    for (const moved of [false, true])
      for (const closed of ["open", "answered", "unheard"])
        for (const stale of [false, true])
          for (const other of [false, true]) {
            const stopped: number[] = [];
            let release: (() => void) | undefined;
            const waiting = new Promise<void>((done) => {
              release = done;
            });
            let read = 0;
            let task = "search";
            const watch = new AppDataWatch({
              self: 58701,
              run: () => ({ stop: () => {} }),
              findTask: async () => task,
              processOf: async (pid) => ({
                pid,
                parent: 58701,
                group: pid,
                residentBytes: 0,
                started:
                  read++ && changed ? "Sun Oct 25 12:53:00 2026" : "Sat Oct 24 12:53:00 2026",
              }),
              note: () => release?.(),
              stopProcess: (pid) => stopped.push(pid),
            });
            for (const line of lines) if (!line.includes("AUTHREQ_RESULT")) watch.heard(line);
            await waiting;
            const token = watch.waitingOn(task);
            if (!token) throw new Error("No question on the task");
            if (moved) task = "different";
            const command = watch.stopCommand(
              other ? "other" : "search",
              stale ? "earlier" : token,
            );
            if (closed === "answered")
              for (const line of lines) if (line.includes("AUTHREQ_RESULT")) watch.heard(line);
            if (closed === "unheard") watch.dispose();
            const expected = !changed && !moved && closed === "open" && !stale && !other;
            expect(await command).toBe(expected);
            expect(stopped).toEqual(expected ? [35236] : []);
            if (expected) expect(await watch.stopCommand("search", token)).toBe(false);
            watch.dispose();
          }
});
