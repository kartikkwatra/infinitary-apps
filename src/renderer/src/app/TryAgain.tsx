import * as m from "@shared/i18n/messages.generated";
import { changesOff } from "../devices/viewWords";
import { useShellStore } from "./store";
import "./tryAgain.css";

/**
 * Beside a reply that says Interrupted: puts that message back to the first
 * mate (docs/composer.md, "Interrupting your first mate"). Its press is its
 * own, never the round's, so it opens no conversation. A window that may
 * change nothing draws none.
 */
export function TryAgain({ askId }: { askId: string }) {
  const off = useShellStore((s) => changesOff(s.thisMac));
  if (off) return null;
  return (
    <button
      type="button"
      className="try-again"
      data-try-again={askId}
      onClick={(event) => {
        event.stopPropagation();
        void useShellStore.getState().tryAgain(askId);
      }}
    >
      {m.shellTryAgain()}
    </button>
  );
}
