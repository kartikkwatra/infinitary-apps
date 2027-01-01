/**
 * Issue #3301, the captain's choice on links: an email naming a website goes
 * out with Google's redirect behind the name, and the card that approves it
 * says so. Which emails carry the fact is gmailSends.test.ts's.
 */
import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { integrationAheadCard } from "./integrationAheadCard";
import { integrationApprovalCard } from "./integrationApprovalCard";

const LINE =
  "A click on a link in this email opens a Google notice page first. That page leads to the address you see here.";

const ask: IntegrationAsk = {
  id: "paid",
  kind: "integration",
  integration: "google",
  connection: "google#1",
  place: "Google",
  action: "send_message",
  label: "Send a message",
  description: "Sends a message from Gmail.",
  effect: "sends",
  reason: "Lena asked for the receipt.",
  signature: "send_message:sends",
  input: JSON.stringify({
    to: ["lena@ortiz-studio.com"],
    subject: "Paid: invoice 2214",
    body: "The receipt is on ada-park.com.",
  }),
  warns: "google-links",
  at: 1,
};
const plain: IntegrationAsk = { ...ask, id: "plain" };
delete plain.warns;
const scope = { key: "lena@ortiz-studio.com", words: "emails to lena@ortiz-studio.com" };
const task = { id: "task-1", title: "Tell Lena the invoice is paid" };
const question = {
  message: "Send an email?",
  options: [
    { value: "ALLOW_ONCE", label: "Allow once" },
    { value: "DENY_ONCE", label: "Don't allow" },
  ],
  state: "s",
};

const CARDS: { name: string; body: (ask: IntegrationAsk) => string | undefined }[] = [
  {
    name: "a crewmate's card",
    body: (one) => integrationApprovalCard({ ...one, scope }, task).body,
  },
  {
    name: "the first mate's card",
    body: (one) => integrationApprovalCard({ ...one, by: "firstmate" }).body,
  },
  {
    name: "one row of a card listing several calls",
    body: (one) =>
      integrationApprovalCard(
        [
          { ...one, scope },
          { ...plain, scope },
        ],
        task,
      ).body,
  },
  {
    name: "a card asked ahead of the call",
    body: (one) =>
      integrationAheadCard([{ ...one, scope, ahead: { signature: "s", request: 1 } }], task).body,
  },
  {
    name: "Google's own question about a send no card came before",
    body: (one) =>
      integrationApprovalCard({ ...one, confirm: { ...question, unasked: true } }, task).body,
  },
];

describe("the line on Google's page behind an email's links", () => {
  it.each(CARDS)("stands once on $name, and not for an email with no link", ({ body }) => {
    expect((body(ask) ?? "").split(LINE)).toHaveLength(2);
    expect(body(plain)).not.toContain(LINE);
  });

  it("is not said again on Google's question about a send the captain already approved", () => {
    expect(integrationApprovalCard({ ...ask, confirm: question }, task).body).not.toContain(LINE);
  });
});
