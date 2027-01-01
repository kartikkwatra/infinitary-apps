import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { makeHalf, makeLock } from "../standby/sealedSecrets";
import { sealApprovers } from "./carriedApprovers";
import { openLocks, sealLocks } from "./carriedLocks";
import { canonical } from "./custody";

// Intent: INF-7303's choice "Protect the list": a first mate that takes the
// copies' Secrets over seals them again only to the locks the earlier home's
// Secrets held, carried sealed beside that exact archive, so another archive,
// a changed byte or another kind of sealed list opens none.
describe("the confirmed locks a sealed file carries", () => {
  const files = () => ({ archive: randomBytes(4096), key: randomBytes(32) });
  const mini = { device: "mini", key: makeLock().publicKey, at: 1 };
  const locks = [
    mini,
    { device: "laptop", key: makeLock().publicKey, pq: makeHalf()?.publicKey ?? "cHE=", at: 2 },
  ];

  it("opens with the archive it was sealed beside, and with no other", () => {
    const these = files();
    const sealed = sealLocks(these, locks);
    expect(openLocks(these, sealed)).toEqual(locks);
    expect(openLocks(files(), sealed)).toBeUndefined();
    expect(openLocks({ archive: these.archive, key: randomBytes(32) }, sealed)).toBeUndefined();
  });

  it("opens nothing from a changed byte or from a move's sealed approving devices", () => {
    const these = files();
    const bytes = Buffer.from(sealLocks(these, locks), "base64");
    // The laptop's "at" digit, 2 turned 3: the list would still parse, so only
    // the seal's authentication refuses it.
    const body = canonical({ format: 1, locks });
    const start = "infinitary-standby-locks/1\n".length + 12 + 16;
    const at = start + body.indexOf('"at":2') + 5;
    bytes[at] = (bytes[at] ?? 0) ^ 1;
    expect(openLocks(these, bytes.toString("base64"))).toBeUndefined();
    expect(openLocks(these, sealApprovers(these, mini.key, []))).toBeUndefined();
  });

  it("refuses to seal two locks for one computer", () => {
    expect(() => sealLocks(files(), [mini, { ...mini, at: 3 }])).toThrow();
  });
});
