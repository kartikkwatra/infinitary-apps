import * as m from "@shared/i18n/messages.generated";
import type {
  IntegrationClientView,
  IntegrationKind,
  IntegrationSignInTarget,
  IntegrationsView,
  IntegrationView,
} from "@shared/integrations";
import { useCallback, useRef, useState } from "react";
import { Button } from "../design";

/** Where Google's setup, notice and page open, and the account the home is sent (`IntegrationSignInTarget`). */
export type GoogleAt = { place: string | null; target?: IntegrationSignInTarget };
/** The next Google account, sent as no target, which every home reads the same. */
export const GOOGLE_ADD: GoogleAt = { place: null };
/** The first Google account's row id, which an older home's only row has too. */
export const FIRST_GOOGLE = "google";

/**
 * Google signs in only as the person's own client: with none kept, or one
 * Google refused, its sign-in is the setup, which goes on to the notice.
 */
export const needsSetup = (client: IntegrationClientView | undefined) =>
  client !== undefined && ((!client.kept && !client.runClient) || client.refused !== undefined);

/** The confirm a Google row's remove waits for while another Google row stands. */
export function GoogleRemoveConfirm({
  integration,
  onRemove,
  onCancel,
}: {
  integration: IntegrationView;
  onRemove: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fm-connect-aside fm-forges-aside" data-integration-remove={integration.id}>
      <p className="fm-integrations-notice-lead">
        {m.integrationsGoogleRemoveOthers({
          account: integration.account ?? integration.name,
        })}
      </p>
      <div className="fm-forges-aside-actions">
        <Button variant="danger" size="sm" onClick={onRemove}>
          {m.settingsIntegrationsSignOutRemove()}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          autoFocus
          onClick={() => {
            onCancel();
            document
              .querySelector<HTMLElement>(
                `[data-integration-toggle="${CSS.escape(integration.id)}"]`,
              )
              ?.focus();
          }}
        >
          {m.integrationsGoogleRemoveCancel()}
        </Button>
      </div>
    </div>
  );
}

/** The offer to add the other account a Google row's sign-in came back as. */
export function GoogleOtherAccount({
  integration,
  other,
  adding,
  onAnswer,
}: {
  integration: IntegrationView;
  other: NonNullable<IntegrationsView["otherAccount"]>;
  /** Its Add is with the first mate's computer. */
  adding: boolean;
  onAnswer: (add: boolean) => void;
}) {
  return (
    <div
      className="fm-connect-aside fm-forges-aside"
      role="status"
      data-integration-other-account={integration.id}
    >
      <p className="fm-integrations-notice-lead">
        {m.integrationsGoogleOtherAccountLead({
          account: other.account,
          row: integration.account ?? integration.name,
        })}
      </p>
      <div className="fm-forges-aside-actions">
        <Button variant="secondary" size="sm" pending={adding} onClick={() => onAnswer(true)}>
          {m.integrationsGoogleOtherAccountAdd({ account: other.account })}
        </Button>
        <Button variant="ghost" size="sm" disabled={adding} onClick={() => onAnswer(false)}>
          {m.integrationsGoogleOtherAccountNotNow()}
        </Button>
      </div>
    </div>
  );
}

/** Which Google account the integrations tab's setup, notice, page, confirm and return check are for. */
export function useGoogleAim(view: IntegrationsView) {
  /**
   * `place` is the row they open beside, or null under the chips for an
   * account to add; `target` is what the home is sent. `aimedGoogle` reads
   * the ref, which is current in the same press that sets it, before the
   * state draws.
   */
  const [googleAt, setGoogleAt] = useState<GoogleAt>(GOOGLE_ADD);
  const googleAtNow = useRef<GoogleAt>(GOOGLE_ADD);
  const aimGoogle = useCallback((at: GoogleAt) => {
    googleAtNow.current = at;
    setGoogleAt(at);
  }, []);
  const aimedGoogle = useCallback(() => googleAtNow.current, []);
  /** The Google row whose remove waits for its confirm, by id. */
  const [removing, setRemoving] = useState<string | null>(null);
  /** The Google row whose open or turn-on step was pressed last, whose return is checked. */
  const [returnRow, setReturnRow] = useState<string | null>(null);

  // Each Google account has its own client: a row's, or the next account's
  // on the addable entry.
  const googleRows = view.integrations.filter((row) => row.kind === "google");
  const googleAddClient = view.addable.find((entry) => entry.kind === "google")?.client;
  const googleClient =
    googleAt.place === null
      ? googleAddClient
      : view.integrations.find((row) => row.id === googleAt.place)?.client;

  // An older home takes no target, and with one Google account or none it
  // needs none: its first row and the next account to add are then the same.
  const severalGoogle = googleRows.length > 1;
  const googleRowAt = useCallback(
    (id: string): GoogleAt =>
      severalGoogle || id !== FIRST_GOOGLE
        ? { place: id, target: { connection: id } }
        : { place: id },
    [severalGoogle],
  );
  const googleAdd = (): GoogleAt =>
    googleRows.length > 0 ? { place: null, target: { add: true } } : GOOGLE_ADD;
  // Google's setup, notice and page open beside the row they are for, or under the chips.
  const googleHere = (kind: IntegrationKind, rowId: string | null) =>
    kind !== "google" || googleAt.place === rowId;
  // A kind's notice and page wait under the chips until it has a row; Google's for an account to add.
  const inFoot = (kind: IntegrationKind) =>
    kind === "google"
      ? googleAt.place === null
      : !view.integrations.some((row) => row.kind === kind);

  return {
    googleAt,
    aimedGoogle,
    aimGoogle,
    removing,
    setRemoving,
    returnRow,
    setReturnRow,
    googleRows,
    googleAddClient,
    googleClient,
    googleRowAt,
    googleAdd,
    googleHere,
    inFoot,
  };
}
