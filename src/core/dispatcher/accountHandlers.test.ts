import { expect, it } from "vitest";
import type { AccountChange } from "../computers/computers";
import type { CoreServices } from "../coreServices";
import { accountHandlers } from "./accountHandlers";
import { catalogLines } from "./catalogDispatch";

// Outside issue #2408, and the captain's answer on the row's two buttons: Try
// again ends the refusal where the account lives, and starts no sign-in.
it("ends a refusal on the computer the row's Try again names", async () => {
  const asked: [string | null, AccountChange][] = [];
  const services = {
    computerPort: {
      at: (deviceId: string | null) => ({
        signIns: { set: async (change: AccountChange) => void asked.push([deviceId, change]) },
      }),
    },
  } as unknown as CoreServices;
  const tryAgain = accountHandlers(services)["inf:accounts:try-again"];
  await tryAgain("max");
  await tryAgain("max", "mini");
  const ended = { kind: "refusal", accountId: "max", refused: false };
  expect(asked).toEqual([
    [null, ended],
    ["mini", ended],
  ]);
});

// The review of outside issue #2408's fix: Activity said "account sign-in
// requested" for a press that starts none.
it("leaves a sign-in line for the row's Sign in, and none for its Try again", () => {
  const captain = { kind: "captain" } as const;
  expect(catalogLines("inf:accounts:sign-in", captain)).toEqual(["account-sign-in"]);
  expect(catalogLines("inf:accounts:try-again", captain)).toEqual([]);
});
