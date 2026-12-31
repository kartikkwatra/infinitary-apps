import * as m from "@shared/i18n/messages.generated";
import {
  type TaskBrowserDialog as PageDialog,
  TASK_BROWSER_DIALOG_TEXT_MAX,
} from "@shared/taskBrowser";
import type React from "react";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { Button, Input } from "../design";

/**
 * A page's dialog the captain answers (docs/task-browser.md, "A page's
 * dialog"), drawn over the page's picture, which takes no input while it
 * shows: its site and message, a prompt's answer field, then Cancel and OK.
 * Enter is OK and Escape is Cancel. Focus comes to it from the page, and goes
 * back to the page once it goes. Keyed by the dialog's number, so a new
 * dialog starts with its own answer.
 */
export function TaskBrowserDialog({
  taskId,
  dialog,
  off,
  offNote,
  page,
}: {
  taskId: string;
  dialog: PageDialog;
  /** Why the captain cannot answer from this window now, or null. */
  off: string | null;
  offNote: string | undefined;
  /** The page's own area, which focus leaves for the dialog and comes back to. */
  page: React.RefObject<HTMLDivElement | null>;
}) {
  const [text, setText] = useState(dialog.text ?? "");
  const [answering, setAnswering] = useState<boolean | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const panel = useRef<HTMLFormElement | null>(null);
  const first = useRef<HTMLElement | null>(null);
  const title = useId();
  const message = useId();

  // Reads the page as focus goes back, never as the dialog opened: an area
  // drawn again since would leave focus nowhere.
  const focusPage = useCallback(() => page.current?.focus({ preventScroll: true }), [page]);
  useLayoutEffect(() => {
    const node = panel.current;
    const active = document.activeElement;
    // Only from the page it covers, or from nowhere: focus resting elsewhere stays.
    if (!active || active === document.body || page.current?.contains(active)) {
      first.current?.focus({ preventScroll: true });
    }
    // Before the panel leaves the document, so focus never falls to the window's fallback.
    return () => {
      if (node?.contains(document.activeElement)) focusPage();
    };
  }, [page, focusPage]);

  const answer = async (accept: boolean) => {
    if (off !== null || answering !== null) return;
    setAnswering(accept);
    setFailed(null);
    try {
      const result = await window.infinitary.browser.input(taskId, {
        kind: "dialog",
        id: dialog.id,
        accept,
        ...(accept && dialog.kind === "prompt" ? { text } : {}),
      });
      if (!result.ok) setFailed(result.text);
    } catch {
      setFailed(m.cardBrowserDialogFailed());
    } finally {
      setAnswering(null);
    }
  };

  return (
    // The page's picture stays in sight under the scrim, and takes no press while it shows.
    <div
      data-browser-dialog-scrim=""
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        padding: "var(--space-4)",
        boxSizing: "border-box",
        background: "color-mix(in srgb, var(--bg-0) 60%, transparent)",
        zIndex: 1,
      }}
    >
      <form
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title}
        aria-describedby={message}
        data-browser-dialog={dialog.kind}
        onSubmit={(event) => {
          event.preventDefault();
          void answer(true);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          void answer(false);
        }}
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "var(--space-3)",
          width: "min(calc(5 * var(--space-9)), 100%)",
          maxHeight: "100%",
          boxSizing: "border-box",
          padding: "var(--space-5)",
          background: "var(--bg-2)",
          border: "1px solid var(--line-2)",
          borderRadius: "var(--radius-l)",
          boxShadow: "var(--shadow-2)",
          color: "var(--fg-1)",
        }}
      >
        <h2
          id={title}
          style={{
            margin: 0,
            fontSize: "var(--text-md)",
            fontWeight: 500,
            overflowWrap: "anywhere",
          }}
        >
          {m.cardBrowserDialogSays({ site: dialog.site })}
        </h2>
        <p
          id={message}
          data-browser-dialog-message=""
          style={{
            margin: 0,
            minHeight: 0,
            overflowY: "auto",
            fontSize: "var(--text-sm)",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          {dialog.message}
        </p>
        {dialog.kind === "prompt" && (
          <Input
            ref={(node) => {
              first.current = node;
            }}
            aria-label={m.cardBrowserDialogAnswer()}
            maxLength={TASK_BROWSER_DIALOG_TEXT_MAX}
            value={text}
            onChange={(event) => setText(event.target.value)}
            style={{ flexShrink: 0 }}
          />
        )}
        {failed && (
          <p role="status" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--fg-2)" }}>
            {failed}
          </p>
        )}
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: "var(--space-2)",
            flexShrink: 0,
          }}
        >
          {dialog.kind !== "alert" && (
            <Button
              type="button"
              variant="ghost"
              keys="Esc"
              aria-keyshortcuts="Escape"
              pending={answering === false}
              off={off !== null}
              note={offNote}
              onClick={() => void answer(false)}
            >
              {m.cardBrowserDialogCancel()}
            </Button>
          )}
          <Button
            ref={(node) => {
              if (dialog.kind !== "prompt") first.current = node;
            }}
            type="submit"
            variant="primary"
            aria-keyshortcuts="Enter"
            pending={answering === true}
            off={off !== null}
            note={offNote}
          >
            {m.cardBrowserDialogOk()}
          </Button>
        </div>
      </form>
    </div>
  );
}
