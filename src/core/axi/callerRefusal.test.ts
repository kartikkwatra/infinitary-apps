import { describe, expect, it } from "vitest";
import { callerOf } from "../placed/loopbackCaller";
import type { ProcessReading } from "../placed/processResources";
import { callerRefusal, HIDDEN_CALLERS } from "./commandDoor";

const row = (pid: number, parent: number, group = pid): ProcessReading => ({
  pid,
  parent,
  group,
  started: `birth of ${pid}`,
  residentBytes: 0,
});

// A person's terminal on Linux: the system's first program, an administrator's
// login program, then the person's own shell and the curl the launcher runs.
const SYSTEM = row(1, 0);
const LOGIN = row(900, 1);
const SHELL = row(1000, 900);
const CURL = row(1001, 1000, 1000);
const APP = 2000;

describe("callerOf", () => {
  it("reads the person's own program as not the crew's when every program is listed", () => {
    const reading = callerOf([CURL.pid], [SYSTEM, LOGIN, SHELL, CURL], {
      appPid: APP,
      platform: "linux",
    });
    expect(reading).toEqual({ status: "checked", crew: false });
    expect(callerRefusal(reading)).toBeUndefined();
  });

  it("names hidepid when /proc hides the administrator's programs", () => {
    // hidepid=1 or 2: only the account's own programs are listed, so the walk
    // from the caller ends at the login program, and the system's first is gone.
    const reading = callerOf([CURL.pid], [SHELL, CURL], { appPid: APP, platform: "linux" });
    expect(reading).toEqual({ status: "unreadable", hidden: true });
    expect(callerRefusal(reading)).toEqual(HIDDEN_CALLERS);
    expect(HIDDEN_CALLERS.refused).toContain("hidepid");
    expect(HIDDEN_CALLERS.help).not.toMatch(/again/);
  });

  it("still refuses the crew's program when /proc hides other accounts' programs", () => {
    const agent = row(2001, APP);
    const crewCurl = row(2002, 2001);
    const reading = callerOf([crewCurl.pid], [agent, crewCurl], {
      appPid: APP,
      platform: "linux",
    });
    expect(reading).toEqual({ status: "checked", crew: true });
  });

  it("keeps asking again for a parent that ended during the read", () => {
    const reading = callerOf([CURL.pid], [SYSTEM, CURL], { appPid: APP, platform: "linux" });
    expect(reading).toEqual({ status: "unreadable" });
    expect(callerRefusal(reading)?.help).toMatch(/again/);
  });

  it("keeps asking again when the caller itself is gone from the table", () => {
    const reading = callerOf([CURL.pid], [SHELL], { appPid: APP, platform: "linux" });
    expect(reading).toEqual({ status: "unreadable" });
  });

  it("names no hidepid off Linux", () => {
    const reading = callerOf([CURL.pid], [SHELL, CURL], { appPid: APP, platform: "darwin" });
    expect(reading).toEqual({ status: "unreadable" });
  });
});
