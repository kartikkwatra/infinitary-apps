import { describe, expect, it } from "vitest";
import { connectionsFromSs } from "./taskGroupPrograms";

/**
 * INA-37's goal: a close leaves "a program another task is connected to". The
 * readings are `ss`'s own rows from a Linux desktop: two tasks sharing one
 * Gradle daemon, a Python client of a Java server, whose end names the same
 * IPv4 address in IPv6 form, and a desktop program on its Wayland display. A
 * row misread loses the connection, and the close ends a program in use.
 */

const GRADLE = `LISTEN     0      50                         [::ffff:127.0.0.1]:41839                  *:*     users:(("java",pid=156296,fd=353))
ESTAB      0      0                          [::ffff:127.0.0.1]:41839 [::ffff:127.0.0.1]:45748 users:(("java",pid=156296,fd=357))
ESTAB      0      0                          [::ffff:127.0.0.1]:45748 [::ffff:127.0.0.1]:41839 users:(("java",pid=163814,fd=210))
`;

const JAVA_AND_PYTHON = `ESTAB      0      0                                   127.0.0.1:39964             127.0.0.1:33229 users:(("python3",pid=539739,fd=3))
LISTEN     0      50                                          *:33229                     *:*     users:(("java",pid=539029,fd=5))
ESTAB      0      0                          [::ffff:127.0.0.1]:33229    [::ffff:127.0.0.1]:39964 users:(("java",pid=539029,fd=6))
`;

const WAYLAND = `u_str ESTAB  0      0                                                                /run/user/1000/wayland-1 38133    * 48249    users:(("niri",pid=4338,fd=125),("niri",pid=4338,fd=124))
u_str ESTAB  0      0                                                                                       * 48249    * 38133    users:(("dms",pid=4572,fd=7))
`;

describe("connectionsFromSs", () => {
  it("joins a shared Gradle daemon to the build that uses it", () => {
    expect(connectionsFromSs(GRADLE, "")).toEqual([
      { pids: [156296], peers: [163814], inbound: true, display: false },
      { pids: [163814], peers: [156296], inbound: false, display: false },
    ]);
  });

  it("joins a Java server to a client that names its address in the other form", () => {
    expect(connectionsFromSs(JAVA_AND_PYTHON, "")).toEqual([
      { pids: [539739], peers: [539029], inbound: false, display: false },
      { pids: [539029], peers: [539739], inbound: true, display: false },
    ]);
  });

  it("tells a program with a window by its display's socket", () => {
    expect(connectionsFromSs("", WAYLAND)).toContainEqual({
      pids: [4572],
      peers: [4338, 4338],
      inbound: false,
      display: true,
    });
  });
});
