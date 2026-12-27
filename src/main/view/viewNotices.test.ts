import { HomeOutOfReachError } from "@core/devices/homeLink";
import type { CoreInvokeChannel } from "@shared/ipc";
import { describe, expect, it, vi } from "vitest";
import { shown } from "../../../tests/helpers/shellStandIns";
import { ViewNotices } from "./viewNotices";

// The ask: while focus is on, a note arrives in silence on every computer
// that shows the first mate's cards (docs/project-focus.md, "Focus mode").
// The failure: a connection lost while a window asked for the setting.

/** Each focus read takes the next of `answers`; an Error is a read that failed. */
function view(...answers: (boolean | Error)[]) {
  const posted: (string | undefined)[] = [];
  const notices = new ViewNotices(
    {
      supported: () => true,
      focused: () => false,
      show: ({ cardId }) => void posted.push(cardId),
    },
    async (channel: CoreInvokeChannel) => {
      if (channel === "inf:cards:list") return [];
      if (channel === "inf:settings:notifications:get") return true;
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
  );
  notices.observe([]);
  return { notices, posted, settled: () => new Promise((done) => setTimeout(done)) };
}

const note = shown("report");
const later = shown("tide-note");
const decision = shown("decision", {
  actions: [{ id: "evening", label: "Evening", default: true }],
});

describe("a view's notices when the focus read is lost", () => {
  it("asks again at the next note, and stays silent with focus on", async () => {
    const { notices, posted, settled } = view(new HomeOutOfReachError(), true);
    notices.observe([note]);
    await settled();
    notices.observe([note, later]);
    notices.observe([note, later, decision]);
    await vi.waitFor(() => expect(posted).toContain("decision"));
    expect(posted).toEqual(["decision"]);
  });

  it("asks again at the next note, and posts it with focus off", async () => {
    const { notices, posted, settled } = view(new HomeOutOfReachError(), false);
    notices.observe([note]);
    await settled();
    notices.observe([note, later]);
    await vi.waitFor(() => expect(posted).toEqual(["tide-note"]));
  });

  it("drops an answer to a read that began before everything was read again", async () => {
    const { notices, posted, settled } = view(true, false);
    notices.observe([note]);
    // Sent, and not yet answered.
    await Promise.resolve();
    notices.startOver();
    await settled();
    notices.observe([]);
    notices.observe([later]);
    await vi.waitFor(() => expect(posted).toEqual(["tide-note"]));
  });
});
