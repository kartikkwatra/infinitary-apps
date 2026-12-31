import type { AccountView } from "@shared/accounts";
import { budgetLines } from "@shared/budgetActions";
import { describe, expect, it } from "vitest";
import { accountTrail } from "./accountTrail";

/**
 * Outside issue #3155: every budget a person saved in Settings stood on the
 * record as "budget removed", so the record never said what they had set.
 */
describe("a spending budget on the record", () => {
  const account = {
    id: "acct_lab",
    providerId: "openrouter",
    label: "Lab key",
    enabled: true,
  } as AccountView;
  const recorded = (budget: unknown) =>
    budgetLines["account-budget"].done(
      accountTrail("account-budget", [account.id, budget], [account], [account]).value,
    );

  it("stands with its amount and period, and only a removed one as removed", () => {
    expect(recorded({ usd: 4, period: "day" })).toBe("account Lab key budget $4 per day");
    expect(recorded({ usd: 12.5, period: "month" })).toBe(
      "account Lab key budget $12.50 per month",
    );
    expect(recorded(null)).toBe("account Lab key budget removed");
  });
});
