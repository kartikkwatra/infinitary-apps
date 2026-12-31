import * as m from "@shared/i18n/messages.generated";
import type { LinkedItem, UnmatchedListing } from "@shared/sharedCopies";
import { useState } from "react";
import { Button } from "../design/core/Button";
import { WorkingMark } from "../design/core/WorkingMark";
import { FIRSTMATE_SELECT_STYLE } from "./GeneralTab";
import { ROW_GAP, SettingRow } from "./settingRows";

/**
 * A listing of the person's that none of their items is linked to, such as
 * one they shared from their own terminal: Mine asks which item it belongs
 * to, and takes that it is none of them (docs/listing-share.md, "Linked copies").
 */

const unmatchedKey = ({ kind, listing }: UnmatchedListing) => `${kind}-${listing}`;
export const unmatchedRowId = (listing: UnmatchedListing) =>
  `community-unmatched-${unmatchedKey(listing)}`;

/** No item's id: an id holds no space. */
const NONE = " none";

export function UnmatchedRow({
  listing,
  items,
  off,
  match,
}: {
  listing: UnmatchedListing;
  /** The person's items of its kind with no shared copy yet. */
  items: readonly LinkedItem[];
  /** Why nothing can change now, for a home out of reach. */
  off: string | undefined;
  match: (item: string | null) => Promise<boolean>;
}) {
  /** The option just picked, shown until the first mate's computer has judged it. */
  const [picked, setPicked] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const { kind, name, version, none } = listing;
  const choose = async (value: string) => {
    if (value === "" || picked !== null) return;
    setPicked(value);
    setFailed(false);
    setFailed(!(await match(value === NONE ? null : value)));
    setPicked(null);
  };
  const line = none
    ? kind === "panel"
      ? m.communityMatchNoPanel({ version })
      : m.communityMatchNoRunbook({ version })
    : kind === "panel"
      ? m.communityMatchPanel({ version })
      : m.communityMatchRunbook({ version });
  return (
    <SettingRow
      id={`community-unmatched-${unmatchedKey(listing)}`}
      title={name}
      description={
        <span data-mine-stands="unmatched" tabIndex={-1}>
          {line}
        </span>
      }
      error={failed ? m.communityCopyNotSaved() : null}
      control={
        <div style={{ display: "flex", alignItems: "center", gap: ROW_GAP }}>
          {picked !== null && <WorkingMark />}
          <select
            aria-label={m.communityMatchNamed({ name })}
            value={picked ?? (none ? NONE : "")}
            aria-busy={picked !== null || undefined}
            aria-disabled={picked !== null || undefined}
            disabled={off !== undefined}
            title={off}
            onChange={(event) => void choose(event.target.value)}
            style={{ ...FIRSTMATE_SELECT_STYLE, fontFamily: "var(--font-ui)" }}
          >
            {!none && <option value="">{m.communityMatchChoose()}</option>}
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
            <option value={NONE}>{m.communityMatchNone()}</option>
          </select>
        </div>
      }
    />
  );
}

/** Takes back a choice made in an `UnmatchedRow`. */
export function Unlink({
  name,
  off,
  unlink,
}: {
  name: string;
  off: string | undefined;
  unlink: () => Promise<unknown>;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={m.communityUnlinkNamed({ name })}
      pending={saving}
      disabled={saving}
      off={off !== undefined}
      note={off}
      onClick={() => {
        setSaving(true);
        void unlink().finally(() => setSaving(false));
      }}
    >
      {m.communityUnlink()}
    </Button>
  );
}
