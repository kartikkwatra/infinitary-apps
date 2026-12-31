import type { SecretConsumer, SecretsView } from "@shared/secrets";
import { expect, it } from "vitest";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { secretConsumersFor } from "./secretConsumersCompatibility";

// docs/contract.md: an older view reads a Secrets entry's `consumer` as a
// closed set, so a cloud provider's key (`cloud-sandboxes.md`) reaches it
// without one, and the rest of its Secrets page stays readable.
it("answers a cloud provider's key to an older view with no consumer, and to a current one with it", async () => {
  const secrets = integrationKeys();
  const keep = (label: string, consumer: SecretConsumer) =>
    secrets.keys.keepHidden({ label, value: Buffer.from(`invented ${label}`, "utf8"), consumer });
  const cloud = await keep("Cloud sandboxes: E2B", "cloud-sandboxes");
  const report = await keep("Usage reporting: Authorization", "usage-report");
  const view = await secrets.keys.view();
  const consumers = (changes: string[]) => {
    const read = secretConsumersFor("inf:secrets:view", view, changes) as SecretsView;
    return new Map(read.entries.map(({ ref, consumer }) => [ref, consumer]));
  };
  const older = consumers(["web-search-services"]);
  expect([...older.keys()].sort()).toEqual([cloud, report].sort());
  expect(older.get(cloud ?? "")).toBeUndefined();
  expect(older.get(report ?? "")).toBe("usage-report");
  expect(consumers(["cloud-sandboxes"]).get(cloud ?? "")).toBe("cloud-sandboxes");
});
