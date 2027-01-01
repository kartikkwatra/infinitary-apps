import { frameCsp } from "@shared/plugins/containment";
import { guardFrameScripts } from "@shared/plugins/frameBodyGuard";
import { buildFrameDocument, cardMountUrl } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { sha256Pin } from "../../ios/Infinitary/CardRuntime/sha256";
import { ANNOTATE, NOTE_COMMENT_LABEL, POINT_AT, pointedAtLines } from "../../src/shared/cardNotes";
import { withNoteWhere } from "../../src/shared/cardNoteWhere";
import {
  PREVIEW_BANNER,
  PREVIEW_BODY,
  PREVIEW_CAPTION,
  PREVIEW_HEADING,
  PREVIEW_NAME,
  PREVIEW_PROPOSED_BANNER,
  PREVIEW_TITLE,
} from "../fixtures/previewCard";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { bodyDrawn, cardBodyFrame, inCardBody, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * Intent: the captain, on a note whose words a card's script had drawn: "it's not clear what my words were
 * annotating... it should be made clear so this is a bug" (INF-23304). Their own case, in the window: a playable
 * preview says "Live today" three times, they select the one under today's banner and write "keep this", and the
 * author's line names that banner; then they mark the picture beside it in the viewer. The page serves the card's
 * document as the app's frame host does (`mountCard`).
 */
test("notes on a caption and a banner a preview drew each tell the author what they are beside", async () => {
  await openSize();
  const bridge = fakeBridge(
    await seededHome({
      title: PREVIEW_TITLE,
      body: PREVIEW_BODY,
      actions: [
        { id: "build", label: "Build it", default: true },
        { id: "later", label: "Not now", declines: true },
      ],
    }),
  );
  let mounted = "";
  bridge.answer("inf:frames:mount", (request) => {
    if (request.kind !== "card") throw new Error("only the card's body is mounted here");
    const { html, scripts } = guardFrameScripts(request.template.html);
    const served = buildFrameDocument({
      csp: frameCsp(scripts.map(sha256Pin)),
      theme: request.theme,
      title: request.title,
      style: request.style,
      html,
      held: true,
    });
    mounted = URL.createObjectURL(new Blob([served], { type: "text/html" }));
    return { mountId: "preview", url: cardMountUrl("preview") };
  });
  bridge.answer("inf:frames:focused", () =>
    document.activeElement instanceof HTMLIFrameElement ? document.activeElement.name : null,
  );
  await openWindow(bridge);
  // The browser loads no address of the app's own frame scheme, so the frame is pointed at the page the mount made.
  await expect.poll(() => cardBodyFrame(PREVIEW_TITLE)).not.toBeNull();
  (cardBodyFrame(PREVIEW_TITLE) as HTMLIFrameElement).src = mounted;
  const frame = await bodyDrawn(PREVIEW_TITLE);
  await stageAtRest();
  const { useShellStore } = await import("../../src/renderer/src/app/store");

  frame.focus();
  await inCardBody(PREVIEW_TITLE, () => {
    const caption = document.querySelector('[data-out="banners"] .caption') as Element;
    getSelection()?.selectAllChildren(caption);
    caption.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await expect
    .element(page.getByRole("button", { name: new RegExp(`^${ANNOTATE}`) }))
    .toBeVisible();
  await userEvent.keyboard("{Tab}");
  const comment = page.getByRole("textbox", { name: NOTE_COMMENT_LABEL });
  await userEvent.fill(comment, "keep this");
  await userEvent.keyboard("{Enter}");
  await expect.element(comment).not.toBeInTheDocument();

  // The proposed banner, a picture the script drew, marked in the viewer.
  const { runWindowCommand } = await import("../../src/renderer/src/app/shellCommands");
  // The closing note hands focus to Point at on the next animation frame, which would take it from the picture.
  const pointAt = page.getByRole("button", { name: new RegExp(`^${POINT_AT}`) });
  await expect.poll(() => document.activeElement === pointAt.element()).toBe(true);
  frame.focus();
  await inCardBody(PREVIEW_TITLE, () => {
    getSelection()?.removeAllRanges();
    document.querySelectorAll<HTMLElement>('[data-out="banners"] img')[1]?.focus();
  });
  await userEvent.keyboard("{Enter}");
  const viewer = page.getByRole("dialog", { name: `Pictures from ${PREVIEW_TITLE}` });
  await expect.element(viewer).toBeVisible();
  expect(runWindowCommand("cards.point-at", "key")).toBe(true);
  await expect
    .poll(() => document.querySelector("[data-viewer-point-at]")?.getAttribute("aria-pressed"))
    .toBe("true");
  await userEvent.keyboard("{ArrowRight}{Enter}");
  await expect.element(comment).toBeVisible();
  await userEvent.fill(comment, "use this one");
  await userEvent.keyboard("{Enter}");
  await expect.element(comment).not.toBeInTheDocument();

  const queued = Object.values(useShellStore.getState().replyNotes).flat();
  const [, line, marked] = pointedAtLines(withNoteWhere({ body: PREVIEW_BODY }, queued));
  expect(marked?.replace(/ box \d+,\d+ \d+×\d+/, "")).toBe(
    `- picture "${PREVIEW_PROPOSED_BANNER}", mark 1, in the 240×60 picture, picture 2 of its part, body line 3, as the card's own script drew it, beside the words "Proposed", under heading "${PREVIEW_HEADING}", in the part "${PREVIEW_NAME}", with "SHOW: Proposed", "DEVICE: Phone", "Show Harbour large" chosen, the captain wrote: "use this one"`,
  );
  expect(line?.replace(/ \(characters \d+–\d+\)/, "")).toBe(
    `- text "${PREVIEW_CAPTION}", body line 3, as the card's own script drew it, beside the picture "${PREVIEW_BANNER}", under heading "${PREVIEW_HEADING}", in the part "${PREVIEW_NAME}", with "SHOW: Proposed", "DEVICE: Phone", "Show Harbour large" chosen, the captain wrote: "keep this"`,
  );
});
