/**
 * What GitHub's side answers a person on Discord (docs/outside-intake.md, "Filed from Discord"),
 * through the real reading, gate and posting code. The intent is INF-20737's approved plan, part 3:
 * their issue is read, answered and asked about like any other, and no reply mentions an account,
 * the maintainer's least of all.
 */

import { describe, expect, it } from "vitest";
import { FILING_ACCOUNT, writeDiscordMark } from "../scripts/intake/discord-mark.mjs";
import { checkDraft, renderBugWelcome } from "../scripts/intake/draft-check.mjs";
import { relaysToRead } from "../scripts/intake/owed-items.mjs";
import {
  body,
  CREWMATE,
  FILED,
  fakeGitHub,
  gated,
  type Issue,
  judgedAs,
  type Kind,
  MINUTE,
  post,
  readItems,
  untouched,
} from "./helpers/intakeGitHub";

const PERSON = "discord-thread-1452000000000000001";
const markOf = (thread: string, message: string) =>
  writeDiscordMark({ thread, message, matter: 1 });
const mark = markOf("1452000000000000001", "1452000000000000009");
const fromDiscord = (held = mark): Issue => ({
  ...untouched(["needs triage", "from-discord"]),
  author: FILING_ACCOUNT,
  body: `The board stays empty after an update.\n\n### Infinitary version\n\n0.8.21\n\n${held}`,
});
/** GitHub's side answers `issue` with a draft of `kind` that says `said`. */
async function answers(issue: Issue, kind: Kind, said?: string) {
  const api = fakeGitHub(issue);
  const decisions = await gated(kind, api.gh, undefined, judgedAs(kind), said);
  await post(api, decisions);
  return {
    decision: decisions[0]!,
    draft: decisions[0]!.body,
    posted: issue.comments.map((each) => each.body),
  };
}

describe("a reply to a person on Discord", () => {
  const thanks = (greeting: string) =>
    `${CREWMATE}\n\n${greeting} The task list filters by project from its filter menu.\n\n<!-- infinitary-triage v1 disposition=answered -->`;

  it("takes out whoever the draft addresses, by the page's placeholder or the reader's name for them", async () => {
    for (const greeting of [
      "Thank you, @author, for the report.",
      `Thank you, @${PERSON}, for the report.`,
      `Thank you @${PERSON} for the report.`,
    ])
      expect((await answers(fromDiscord(), "answered", thanks(greeting))).draft, greeting).toBe(
        thanks("Thank you for the report."),
      );
    expect((await answers(fromDiscord(), "answered", thanks("@author, thank you."))).draft).toBe(
      thanks("Thank you."),
    );
  });

  it("is held when it still mentions anyone", async () => {
    for (const login of [FILING_ACCOUNT, "octo-reporter"]) {
      const { decision, posted } = await answers(
        fromDiscord(),
        "answered",
        thanks(`Thank you, @${login}, for the report.`),
      );
      expect(decision.reasons?.join(" "), login).toContain(`Mention @${login}`);
      expect(posted).toEqual([]);
    }
  });

  it("carries the page's own words to a bug a pull request is welcome for", async () => {
    const { posted } = await answers(
      fromDiscord(),
      "welcome",
      renderBugWelcome({ author: PERSON }),
    );
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain(
      "\n\nThank you for this report. The maintainer's crew has not reproduced it.",
    );
    expect(posted[0]).not.toContain("@");
    expect(posted[0]).toContain(
      "cost you work, please say in your Discord thread what happened, and the crew will judge it again.",
    );
  });

  it("asks what the crew missed about a turned-down idea in the thread, and refuses to ask on GitHub", () => {
    const refused = (where: string, fromDiscord: boolean) =>
      checkDraft({
        draft: `${CREWMATE}\n\nThank you for the idea. The crew can be wrong about this, since it judged only what is written here. If it missed something, please say ${where} what happened and what it cost you, and the crew will judge the idea again.\n\n<!-- infinitary-triage v1 disposition=declined -->`,
        ...(fromDiscord ? { fromDiscord } : { author: "octo-reporter" }),
      }).problems.map((each) => each.check);
    expect(refused("in your Discord thread", true)).toEqual([]);
    expect(refused("here", true)).toEqual(["idea-invitation"]);
    expect(refused("here", false)).toEqual([]);
    expect(refused("in your Discord thread", false)).toEqual(["idea-invitation"]);
  });

  it("leaves a GitHub author's reply addressed to them", async () => {
    expect((await answers(untouched(), "answered")).draft).toBe(
      body("The task list filters by project from its filter menu.", "answered"),
    );
  });
});

// INF-20763's brief: the note that a Discord post matches a GitHub author's issue is no reply to
// that author, so a round must read that note's words to know it for one.
it("reads the crew's note on a GitHub author's issue labeled from Discord", () => {
  const issue = (number: number, labels: string[]) => ({
    number,
    created_at: "2026-12-20T10:00:00Z",
    user: { login: `octo-reporter-${number}`, type: "User" },
    author_association: "NONE",
    labels: labels.map((name) => ({ name })),
  });
  const note = (number: number, id: number) => ({
    id,
    issue_url: `https://api.github.com/repos/example-org/infinitary/issues/${number}`,
    created_at: "2026-12-21T10:00:00Z",
    user: { login: FILING_ACCOUNT, type: "User" },
    author_association: "OWNER",
  });
  expect(
    relaysToRead({
      open: [issue(1810, ["from-discord"]), issue(1811, ["bug"])],
      closed: [],
      comments: [note(1810, 7), note(1811, 8)],
      permissions: { [FILING_ACCOUNT]: "admin" },
    } as unknown as Parameters<typeof relaysToRead>[0]),
  ).toEqual([7]);
});

it("gives the reader one name for every issue of one thread, and another for another thread's", async () => {
  const authors = [];
  for (const held of [
    mark,
    markOf("1452000000000000001", "1452000000000000014"),
    markOf("1452000000000000002", "1452000000000000014"),
  ])
    authors.push((await readItems(fakeGitHub(fromDiscord(held)).gh)).items[0].author);
  expect(authors).toEqual([PERSON, PERSON, "discord-thread-1452000000000000002"]);
});

it("gives the reader a carried-over answer as its author's, with the fields they already gave", async () => {
  const issue = fromDiscord();
  issue.comments.push({
    login: FILING_ACCOUNT,
    type: "User",
    body: `It happens after every update.\n\n${mark}`,
    at: FILED + MINUTE,
  });
  const read = await readItems(fakeGitHub(issue).gh);
  const [item] = read.items;
  expect([item.author, item.comments[0].author]).toEqual([PERSON, PERSON]);
  expect(item.body).toContain("### Infinitary version\n\n0.8.21");
});

it("refuses any mention in a sender's draft for one, whatever author is given", () => {
  const check = (words: string, author?: string) =>
    checkDraft({
      draft: `${CREWMATE}\n\n${words}\n\n<!-- infinitary-triage v1 disposition=answered -->`,
      fromDiscord: true,
      author,
    }).problems.map((each) => each.check);
  expect(check("Thank you for this report.")).toEqual([]);
  expect(check(`Thank you, @${FILING_ACCOUNT}.`)).toEqual(["mentions"]);
  expect(check(`Thank you, @${FILING_ACCOUNT}.`, FILING_ACCOUNT)).toEqual(["mentions"]);
});
