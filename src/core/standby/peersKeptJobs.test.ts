import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STANDBY_KEPT_JOBS_CHANGE } from "@shared/standby";
import { COPY_FILES_ORDER, COPY_GATHER_CHANGE, STANDBY_PEERS_CHANGE } from "@shared/standbyPeers";
import { expect, it, onTestFinished } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createKeyIdentity } from "../devices/identity";
import { STANDBY_COPY, STANDBY_DIR } from "./keeper";
import { StandbyPeers } from "./peers";

/**
 * A copy hands the record of kept jobs only to a copy that lists
 * `standby-kept-jobs`: a computer from before would take the old home's
 * jobs for its own on a takeover (docs/leftover-programs.md, "A takeover").
 */
it("lists the record of kept jobs only to a copy whose hello lists the change", async () => {
  const workDir = scratchDir("infinitary-peers-kept-jobs-");
  const copy = join(workDir, STANDBY_DIR, STANDBY_COPY);
  mkdirSync(join(copy, "kept"), { recursive: true });
  mkdirSync(join(copy, "crewmates", "t1"), { recursive: true });
  writeFileSync(join(copy, "kept", "jobs.json"), '{"jobs":[]}\n');
  writeFileSync(join(copy, "crewmates", "t1", "transcript.jsonl"), '{"line":1}\n');
  const own = createKeyIdentity("Firstmate device");
  const peers = new StandbyPeers({
    workDir,
    own: { deviceId: "two", key: own.key, cert: own.cert },
    hosts: () => [],
    port: 0,
    homeNumber: () => 1,
    log: () => {},
  });
  onTestFinished(() => peers.stop());
  // A page holds only the files hashed so far, so the listing follows `next` to its end.
  const listed = async (changes: string[]) => {
    const paths: string[] = [];
    let from: number | null = 0;
    while (from !== null) {
      const answer = (await peers.answerCopy(COPY_FILES_ORDER, [{ from }], changes)) as {
        files: { path: string }[];
        next: number | null;
      };
      paths.push(...answer.files.map((file) => file.path));
      from = answer.next;
    }
    return paths.sort();
  };

  expect(await listed([STANDBY_PEERS_CHANGE, COPY_GATHER_CHANGE])).toEqual([
    "crewmates/t1/transcript.jsonl",
  ]);
  expect(
    await listed([STANDBY_PEERS_CHANGE, COPY_GATHER_CHANGE, STANDBY_KEPT_JOBS_CHANGE]),
  ).toEqual(["crewmates/t1/transcript.jsonl", "kept/jobs.json"]);
});
