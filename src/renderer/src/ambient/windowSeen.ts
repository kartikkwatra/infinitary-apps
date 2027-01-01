import type { Seen } from "../plugins/reads/renewWhileSeen";
import { usePresence } from "./presence";

/**
 * Whether this window can be seen. Chromium marks the page hidden while the
 * window is minimized, hidden, covered or on another Space; on a locked
 * screen, a sleeping display or a screen saver it marks no window hidden, so
 * the main process's presence reading (src/main/presence.ts) covers those.
 */
export const windowSeen: Seen = {
  now: () => !document.hidden && !usePresence.getState().away,
  onChange: (listener) => {
    document.addEventListener("visibilitychange", listener);
    const unbindPresence = usePresence.subscribe((now, before) => {
      if (now.away !== before.away) listener();
    });
    return () => {
      document.removeEventListener("visibilitychange", listener);
      unbindPresence();
    };
  },
};
