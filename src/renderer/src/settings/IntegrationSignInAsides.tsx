import * as m from "@shared/i18n/messages.generated";
import type { IntegrationKind, IntegrationNotice } from "@shared/integrations";
import { type ReturnRefusal, SIGN_IN_ADDRESS_MAX } from "@shared/signInAddress";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { Button, Input } from "../design";
import { RETURN_PASTE_WORDS, type ViewMac } from "../devices/viewWords";

/**
 * A kind's notice before its sign-in (INF-949; design skill
 * `components/integrations/IntegrationRow`): what it uses and where it
 * goes, then Accept, which starts the sign-in, beside Cancel, which asks
 * nothing. It takes the focus when it opens, so it is read from the top
 * and Tab reaches Accept; it never closes by itself.
 */
export function IntegrationNoticeAside({
  kind,
  notice,
  there,
  onAccept,
  onCancel,
  onReplaceClient,
  onRemoveClient,
}: {
  kind: IntegrationKind;
  notice: IntegrationNotice;
  /**
   * On a computer that controls a first mate too old to take this sign-in
   * from here: the update it needs, in place of the accept.
   */
  there?: string;
  onAccept: () => void;
  onCancel: () => void;
  /** Given while a client file is kept and its account is not connected. */
  onReplaceClient?: (() => void) | undefined;
  /** Settles once the file is gone, which closes the notice, or the home refused. */
  onRemoveClient?: (() => Promise<void>) | undefined;
}) {
  const ids = useId();
  const box = useRef<HTMLElement>(null);
  const [removing, setRemoving] = useState(false);
  const remove = async () => {
    setRemoving(true);
    await onRemoveClient?.();
    setRemoving(false);
    // The pressed button lost the focus while it was off.
    box.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    box.current?.focus();
  }, []);
  return (
    <div className="fm-connect-aside fm-forges-aside">
      <section
        ref={box}
        tabIndex={-1}
        className="fm-integrations-notice"
        data-integration-notice={kind}
        aria-labelledby={`${ids}-title`}
      >
        <div id={`${ids}-title`} className="fm-integrations-notice-title">
          {notice.title}
        </div>
        <p className="fm-integrations-notice-lead">{notice.lead}</p>
        {there && (
          <p className="fm-integrations-notice-lead" data-integration-notice-there="">
            {there}
          </p>
        )}
        {notice.groups.map((group, index) => (
          <div key={group.heading} className="fm-integrations-notice-group">
            <div id={`${ids}-${index}`} className="fm-integrations-notice-head">
              {group.heading}
            </div>
            <ul aria-labelledby={`${ids}-${index}`}>
              {group.items.map((item) => (
                <li key={item.text}>
                  {item.name && <span className="fm-integrations-notice-name">{item.name}</span>}
                  {item.text}
                </li>
              ))}
            </ul>
          </div>
        ))}
        <p className="fm-integrations-notice-closing">{notice.closing}</p>
        <div className="fm-forges-aside-actions">
          <Button
            variant="primary"
            size="sm"
            onClick={onAccept}
            disabled={there !== undefined || removing}
          >
            {notice.accept}
          </Button>
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={removing}>
            {notice.cancel}
          </Button>
          {onReplaceClient && (
            <Button variant="ghost" size="sm" onClick={onReplaceClient} disabled={removing}>
              {m.integrationsGoogleClientReplace()}
            </Button>
          )}
          {onRemoveClient && (
            <Button
              variant="ghost"
              size="sm"
              pending={removing}
              pendingLabel={m.integrationsGoogleClientRemoving()}
              onClick={() => void remove()}
            >
              {m.integrationsGoogleClientRemove()}
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}

/**
 * The address the browser ended on, pasted, for a sign-in whose return may
 * not reach the first mate's computer by itself: sent there, where it is
 * handed to the waiting sign-in; its refusal shows under the field. It leads
 * with why the browser's own return was refused, when it was. It is
 * never a form, since an MCP server's wait draws it inside the form that adds
 * the server, which Enter here must not submit.
 */
export function ReturnPaste({
  mac,
  id,
  name,
  caught,
  refused,
}: {
  mac: ViewMac;
  id: string;
  name: string;
  /** This computer still listens for the browser, so the address may never be needed. */
  caught: boolean;
  refused?: ReturnRefusal | undefined;
}) {
  const [typed, setTyped] = useState("");
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const send = () => {
    if (!typed.trim() || sending) return;
    const address = typed.trim();
    setSending(true);
    setRefusal(null);
    window.infinitary.integrations
      .signInReturn(id, address)
      .then(({ status }) => {
        if (status !== 200) setRefusal(RETURN_PASTE_WORDS.refused);
      })
      .catch((caught: unknown) => {
        // In a web browser the request check answers a too long address, in words for no person.
        if (address.length > SIGN_IN_ADDRESS_MAX)
          setRefusal(RETURN_PASTE_WORDS.notTaken(mac, "too-long"));
        else setRefusal(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => setSending(false));
  };
  return (
    <div data-integration-return-paste="">
      <div
        role="status"
        data-integration-return-refused={refused}
        style={{ fontSize: "var(--text-sm)", color: refused ? "var(--danger)" : "var(--fg-2)" }}
      >
        {refused
          ? RETURN_PASTE_WORDS.notTaken(mac, refused)
          : caught
            ? RETURN_PASTE_WORDS.stuck
            : RETURN_PASTE_WORDS.lead(name)}
      </div>
      <div
        style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}
      >
        <div style={{ flex: 1, minWidth: 200 }}>
          <Input
            mono
            value={typed}
            wordHint
            placeholder={RETURN_PASTE_WORDS.placeholder}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event: KeyboardEvent) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              send();
            }}
            aria-label={RETURN_PASTE_WORDS.label(name)}
          />
        </div>
        <Button
          variant="primary"
          size="sm"
          onClick={send}
          pending={sending}
          disabled={!typed.trim()}
        >
          {RETURN_PASTE_WORDS.send(mac)}
        </Button>
      </div>
      {refusal && (
        <div
          role="alert"
          style={{ fontSize: "var(--text-sm)", color: "var(--danger)", marginTop: 8 }}
        >
          {refusal}
        </div>
      )}
    </div>
  );
}
