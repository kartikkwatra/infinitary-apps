import type { InvokeResponse } from "@shared/ipc";
import { releaseNoteToShow } from "@shared/releaseTracking";
import { seatTool } from "../axi/appToolWords";
import type { CoreServices } from "../coreServices";
import type { HostCapabilities } from "../host";
import { releaseNotesView } from "../releaseNotes/shown";

/**
 * What's new (docs/release-notes.md "Reading a note again"): the notes the
 * app showed, and the one door that brings one forward as it was shown.
 */
export function releaseNoteHandlers(
  services: Pick<CoreServices, "broadcastEvent" | "settings" | "supervisor">,
  app: HostCapabilities["app"],
) {
  const shown = () => releaseNotesView(services.settings.getReleaseTracking(), app);
  return {
    "inf:release-notes:list": shown,
    "inf:release-notes:show": (
      version: string | null,
    ): InvokeResponse<"inf:release-notes:show"> => {
      const note = releaseNoteToShow(shown().notes, version);
      if (!note)
        throw new Error(
          version
            ? `No release note for ${version} was shown here. Read the versions from ${seatTool("app_state")}.`
            : "No release notes yet.",
        );
      const open = services.supervisor.cards.has(note.cardId);
      if (!open && !services.supervisor.cards.past(note.cardId))
        throw new Error(`The release note for ${note.version} can no longer be read.`);
      services.broadcastEvent({
        type: open ? "open_card_shown" : "past_card_shown",
        cardId: note.cardId,
      });
      return { ...note, open };
    },
  };
}
