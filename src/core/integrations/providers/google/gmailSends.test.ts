import { NOTICE_ACCEPTED } from "@shared/integrations";
import { fencedSpans } from "@shared/outsideData";
import { afterEach, describe, expect, it } from "vitest";
import { type GoogleWorld, googleWorld } from "../../../../../tests/helpers/googleWorld";

/**
 * Issue #3301: Gmail's server turned a website's name into a Google
 * redirect link as it stored an email, and nobody heard of it. The app
 * writes the name as a hyperlink, so the reader sees the approved words and
 * the crewmate hears which links open through Google's page. When the draft
 * is still not the email as approved, nothing is sent, and the crewmate and
 * the captain hear which words changed and where the draft is; saving a
 * draft answers with the same comparison. Which drafts pass is
 * draftCheck.test.ts's, and every order of questions, restarts and edits is
 * gmailSends.bounded.test.ts's.
 */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

const EMAIL = {
  to: ["Lena Ortiz <lena@ortiz-studio.com>"],
  subject: "Our DNS settings",
  body: "Hi Lena,\n\nPlease type ada-park.com into the form.\n\nAda",
};
const REDIRECT =
  "https://www.google.com/url?q=http://ada-park.com&source=gmail&ust=1792771200000000&sa=E";

/** Google's server puts its link in the words a reader sees, as it does with a plain email's. */
function rewritesWords(world: GoogleWorld): void {
  world.google.knobs.onStored = (draft) => {
    draft.html = draft.html.replace(
      ">ada-park.com<",
      () => `>${REDIRECT.replaceAll("&", "&amp;")}<`,
    );
  };
}

async function signedIn(): Promise<GoogleWorld> {
  const world = await googleWorld(cleanup);
  await world.integrations.signIn("google", NOTICE_ACCEPTED);
  return world;
}

const call = (world: GoogleWorld, action: string, input: unknown) =>
  world.integrations
    .forTask("task-1")
    .call("Google", action, input, undefined, "To help Lena set up the site.");

/** The captain's click on the waiting card. */
const click = (world: GoogleWorld, choice: "once" | "always") => {
  const ask = world.tasks.get("task-1")?.delivery?.writeAsks?.find((kept) => !kept.sentAt);
  return world.integrations.sendAsk("task-1", ask?.id ?? "", choice);
};

const timeline = (world: GoogleWorld) => world.tasks.timeline("task-1").map((event) => event.text);

/** Every span of Google's words in a text, and what the app says around them. */
const told = (text: string) => ({
  quoted: fencedSpans(text).map((span) => span.words),
  own: text.slice(0, fencedSpans(text)[0]?.start),
});

/** What the crewmate reads of an answer that ran, inside the marks around Google's words. */
const answered = (text: string) =>
  JSON.parse(told(text).quoted[0] ?? "") as Record<string, unknown>;

const THROUGH_GOOGLE = {
  links_through_google: ["ada-park.com"],
  note: expect.stringContaining("a click on one opens Google's notice page first"),
};

describe("an email that names a website", () => {
  it("tells its approval card that Google's page opens behind the link, even one only Google makes, as one that names none does not", async () => {
    const world = await signedIn();
    const onlyGoogle = { ...EMAIL, body: "The frames are on allegro.pl." };
    await call(world, "send_message", EMAIL);
    await call(world, "send_message", onlyGoogle);
    await call(world, "send_message", { ...EMAIL, body: "Paid. Write to ada@ada-park.com." });
    const asks = world.tasks.get("task-1")?.delivery?.writeAsks ?? [];
    const warned = asks.flatMap((ask) =>
      ask.kind === "integration" ? [[JSON.parse(ask.input).body, ask.warns]] : [],
    );
    expect(Object.fromEntries(warned)).toEqual({
      [EMAIL.body]: "google-links",
      [onlyGoogle.body]: "google-links",
      "Paid. Write to ada@ada-park.com.": undefined,
    });
  });

  it("goes out on the captain's click with the name as they approved it, Google's redirect behind it", async () => {
    const world = await signedIn();
    await call(world, "send_message", EMAIL);
    expect((await click(world, "always")).outcome).toEqual({ kind: "ran" });
    const [sent] = world.google.sent;
    expect(sent?.htmlBody).toMatch(
      /Please type <a href="https:\/\/www\.google\.com\/url\?q=http:\/\/ada-park\.com&amp;[^"]*">ada-park\.com<\/a> into the form\./,
    );

    // Under Always allow no card comes first, so the answer is what says it.
    const again = await call(world, "send_message", EMAIL);
    expect(world.google.sent).toHaveLength(2);
    expect(answered(again.text)).toMatchObject({ sent: expect.any(String), ...THROUGH_GOOGLE });

    world.google.knobs.keepsLinks = true;
    const direct = await call(world, "send_message", EMAIL);
    expect(answered(direct.text)).not.toHaveProperty("links_through_google");
  });
});

describe("an email Gmail's server changed", () => {
  it("is not sent on the captain's click, which hears the words that changed and where the draft is", async () => {
    const world = await signedIn();
    rewritesWords(world);
    await call(world, "send_message", EMAIL);
    const { outcome } = await click(world, "once");

    expect(world.google.sent).toEqual([]);
    const [draft] = world.google.held.values();
    const why = outcome.kind === "refused" ? outcome.why : outcome.kind;
    expect(told(why)).toEqual({
      own: `Gmail holds this email with "ada-park.com" changed, so the app did not send it. It is a draft at https://mail.google.com/mail/u/0/#drafts/${draft?.messageId}: the captain can correct it in Gmail and send it from there. Gmail put other words in their place: `,
      quoted: [REDIRECT],
    });
  });

  it("is not sent under Always allow either, and the task's timeline tells the captain what the crewmate hears", async () => {
    const world = await signedIn();
    await call(world, "send_message", EMAIL);
    expect((await click(world, "always")).outcome).toEqual({ kind: "ran" });
    expect(world.google.sent).toHaveLength(1);

    rewritesWords(world);
    const answer = await call(world, "send_message", EMAIL);
    expect(world.google.sent).toHaveLength(1);
    expect(answer.refused).toBe("refused");
    expect(told(answer.text).own).toContain('Gmail holds this email with "ada-park.com" changed');
    const [draft] = world.google.held.values();
    expect(timeline(world).at(-1)).toBe(
      `Google's send_message sent nothing: Gmail holds this email with "ada-park.com" changed, so the app did not send it. It is a draft at https://mail.google.com/mail/u/0/#drafts/${draft?.messageId}: the captain can correct it in Gmail and send it from there. Gmail put other words in their place.`,
    );
  });

  it("is refused as unsent when Gmail took its draft and then dropped the connection", async () => {
    const world = await signedIn();
    await call(world, "send_message", EMAIL);
    world.google.knobs.afterTaking.push("drop");
    const { outcome } = await click(world, "once");
    expect(world.google.sent).toEqual([]);
    expect(outcome).toEqual({
      kind: "refused",
      why: expect.stringContaining("Nothing was sent."),
    });
  });

  it("answers a saved draft with the words Gmail changed, or that it changed none and which links open through Google", async () => {
    const world = await signedIn();
    // Google's own rule decides a draft's question, and it asks none for the person's own draft.
    const save = async () => answered((await call(world, "draft_message", EMAIL)).text);
    const kept = await save();
    expect(kept).toMatchObject({ as_written: true, ...THROUGH_GOOGLE });
    expect(kept).not.toHaveProperty("changed");

    rewritesWords(world);
    expect(await save()).toMatchObject({
      as_written: false,
      url: expect.stringMatching(
        /^https:\/\/mail\.google\.com\/mail\/u\/0\/#drafts\/[0-9a-f]{16}$/,
      ),
      changed: [{ where: "text", approved: "ada-park.com", gmail_holds: REDIRECT }],
    });
  });
});
