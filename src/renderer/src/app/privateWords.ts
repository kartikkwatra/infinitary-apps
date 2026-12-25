import * as m from "@shared/i18n/messages.generated";
import type { OnScreenKind } from "@shared/privateDetails";
import { thisDesktop } from "../design/core/desktop";

/** The words for details hidden on screen (`privateOnScreen.ts`, docs/private-details.md). */
export const PRIVATE_WORDS = {
  /** What pointing at a bar says: what it hides, and that a click shows it. */
  point(kind: OnScreenKind): string {
    if (kind === "email") return m.privateDetailsPointEmail();
    if (kind === "address") return m.privateDetailsPointAddress();
    return m.privateDetailsPointKey();
  },
  /** What the keyboard's focus on a control holding a hidden detail says. */
  focus(kind: OnScreenKind): string {
    // The key as its cap reads: Return on a Mac, Enter elsewhere.
    const key = thisDesktop().mac ? "↩" : "Enter";
    if (kind === "email") return m.privateDetailsFocusEmail({ key });
    if (kind === "address") return m.privateDetailsFocusAddress({ key });
    return m.privateDetailsFocusKey({ key });
  },
  /** The stand-in drawn for the `n`th detail of its kind, where hidden details must be told apart. */
  standIn(kind: OnScreenKind, n: number): string {
    const number = String(n);
    if (kind === "email") return m.privateDetailsStandInEmail({ number });
    if (kind === "address") return m.privateDetailsStandInAddress({ number });
    return m.privateDetailsStandInKey({ number });
  },
} as const;
