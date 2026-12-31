import * as m from "@shared/i18n/messages.generated";
import type { ShareAskKind } from "@shared/listingShare";
import type { LinkedItem } from "@shared/sharedCopies";
import type React from "react";
import { useEffect, useRef } from "react";
import { useShellStore } from "../app/store";
import { Button } from "../design/core/Button";
import { focusWithRing } from "../design/focus";
import { changesOff, changesOffWords, isView } from "../devices/viewWords";
import type { OpenedItem } from "./CommunityItem";
import { CommunityNotice, LINE } from "./CommunityLists";
import { CopyStory, copyLine } from "./CopyStory";
import {
  bringPress,
  type MinePress,
  minePage,
  minePresses,
  mineStandsLine,
} from "./communityWords";
import { addsWords } from "./listedAddsWords";
import { ShareSaid, useShare } from "./ShareItem";
import { ROW_GAP, SECTION_GAP, SectionLabel, SettingRow } from "./settingRows";
import { Unlink, UnmatchedRow, unmatchedRowId } from "./UnmatchedRow";
import type { Community } from "./useCommunity";
import { useFocusThroughSave } from "./useFocusThroughSave";

/**
 * Community's Mine (docs/listing-share.md, "Mine"): every runbook and panel
 * the person made, with how each stands in the public list, and Share, Share
 * new version, Bring it in and Take back. A shared one also says which copy changed since
 * (CopyStory.tsx), and a listing no item matches asks which it is
 * (UnmatchedRow.tsx). Each press starts the item's share task, whose card asks
 * before anything is public or taken back.
 */

/** Keeps the focus ring off the letters, with the text where the other rows' text is. */
const FOCUS_ROOM: React.CSSProperties = {
  padding: "0 var(--space-2)",
  margin: "0 calc(-1 * var(--space-2))",
  borderRadius: "var(--radius-s)",
};

const itemKey = ({ kind, id }: Pick<LinkedItem, "kind" | "id">) => `${kind}-${id}`;

/** Its line then says what changed, so how often it was added stands beside it. */
const copyChanged = ({ copy }: LinkedItem) =>
  copy?.yours !== undefined || copy?.theirs !== undefined;

/** Where the item stands: which copy changed, or once both are level how many times it was added. */
const standsLine = (item: LinkedItem): string =>
  item.open === undefined && item.stands === "shared" && copyChanged(item)
    ? copyLine(item)
    : mineStandsLine(item);

export function CommunityMine({
  community,
  onOpen,
}: {
  community: Community;
  onOpen: (item: OpenedItem) => void;
}) {
  const { mine, unmatched, mineFailed, readMine, tabsOlder } = community;
  const sharing = useShare();
  const thisMac = useShellStore((s) => s.thisMac);
  const keepsGitHub = !isView(thisMac) || thisMac.versionsKeepGitHub === true;
  const brings = !isView(thisMac) || thisMac.bringsShared === true;
  const off = isView(thisMac) && changesOff(thisMac) ? changesOffWords(thisMac) : undefined;
  const keepFocus = useFocusThroughSave(sharing.busy);
  const box = useRef<HTMLDivElement>(null);
  const pressed = useRef<string | null>(null);
  // A row whose share is open has no buttons, so the focus its press had goes to the line that says so.
  useEffect(() => {
    if (pressed.current === null || document.activeElement !== document.body) return;
    const line = box.current?.querySelector<HTMLElement>(
      `[data-setting="${CSS.escape(`community-mine-${pressed.current}`)}"] [data-mine-open]`,
    );
    if (!line) return;
    pressed.current = null;
    focusWithRing(line);
  });
  if (tabsOlder !== null)
    return (
      <p role="status" data-community-older="mine" style={{ ...LINE, margin: 0 }}>
        {m.communityTabsUpdateThere({ computer: tabsOlder })}
      </p>
    );

  const press = async (item: LinkedItem, ask: ShareAskKind) => {
    pressed.current = itemKey(item);
    await sharing.share(item, ask);
    await readMine();
  };
  /** A press that took its own button away leaves the focus on the line it changed. */
  const again = async (row: string) => {
    await readMine();
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const line = box.current?.querySelector<HTMLElement>(
        `[data-setting="${CSS.escape(row)}"] [data-mine-stands]`,
      );
      if (line) focusWithRing(line);
    });
  };
  const rowId = (item: Pick<LinkedItem, "kind" | "id">) => `community-mine-${itemKey(item)}`;
  const button = (item: LinkedItem, { ask, label, name }: MinePress) => (
    <Button
      key={ask}
      size="sm"
      variant={ask === "take-back" ? "ghost" : "secondary"}
      aria-label={name}
      pending={sharing.pending(item, ask)}
      disabled={sharing.busy}
      off={off !== undefined}
      note={off}
      onClick={() => void press(item, ask)}
    >
      {label}
    </Button>
  );
  /** Whether the answer was kept. */
  const match = async (listing: string, id: string | null, row: string) => {
    const answer = await window.infinitary.listings
      .link({ act: "match", listing, item: id })
      .catch(() => null);
    await again(row);
    return answer?.done === true;
  };
  const row = (item: LinkedItem) => {
    const said = sharing.line(item);
    const bring = brings ? bringPress(item) : undefined;
    const page = minePage(item);
    // Nothing of theirs is new, or a first mate from before versions kept GitHub's changes would undo one.
    const behind =
      item.copy?.stands === "theirs" || (item.copy?.theirs !== undefined && !keepsGitHub);
    const presses = [
      ...(bring ? [bring] : []),
      ...minePresses(item).filter(({ ask }) => ask !== "share" || !(bring || behind)),
    ];
    return (
      <SettingRow
        key={itemKey(item)}
        id={`community-mine-${itemKey(item)}`}
        title={item.name}
        onTitle={page && (() => onOpen(page))}
        description={
          <span className="fm-mine-line">
            <span
              data-mine-stands={item.stands}
              data-mine-open={item.open}
              tabIndex={-1}
              style={FOCUS_ROOM}
            >
              {standsLine(item)}
            </span>
            {item.adds && item.open === undefined && copyChanged(item) && (
              <span data-mine-adds="">{addsWords(item.adds)}</span>
            )}
          </span>
        }
        detail={
          <>
            {said?.failed && <ShareSaid line={said} />}
            {item.copy && item.open === undefined && (
              <CopyStory item={item} copy={item.copy} off={off} kept={() => again(rowId(item))} />
            )}
          </>
        }
        control={
          presses.length > 0 ? (
            <div style={{ display: "flex", alignItems: "center", gap: ROW_GAP }}>
              {presses.map((one) => button(item, one))}
              {item.copy?.chosen && item.listing !== undefined && (
                <Unlink
                  name={item.name}
                  off={off}
                  unlink={() => match(item.listing ?? "", null, rowId(item))}
                />
              )}
            </div>
          ) : null
        }
      />
    );
  };
  const group = (kind: LinkedItem["kind"], name: string, empty: string) => {
    const rows = mine?.filter((one) => one.kind === kind);
    const asking = unmatched.filter((one) => one.kind === kind);
    return (
      <section aria-label={name} data-community-mine={kind}>
        <SectionLabel>{name}</SectionLabel>
        {rows?.length === 0 && asking.length === 0 && <p style={{ ...LINE, margin: 0 }}>{empty}</p>}
        <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
          {rows?.map(row)}
          {asking.map((one) => (
            <UnmatchedRow
              key={one.listing}
              listing={one}
              items={(rows ?? []).filter(({ listing }) => listing === undefined)}
              off={off}
              match={(id) =>
                match(
                  one.listing,
                  id,
                  id === null ? unmatchedRowId(one) : rowId({ kind: one.kind, id }),
                )
              }
            />
          ))}
        </div>
      </section>
    );
  };
  return (
    <div
      ref={(element) => {
        box.current = element;
        return keepFocus(element);
      }}
      tabIndex={-1}
      style={{ outline: "none" }}
    >
      <CommunityNotice community={community} leavesFocusTo={() => box.current} />
      {mineFailed && (
        <div
          role="alert"
          data-community-mine-failed=""
          style={{ ...LINE, margin: `0 0 ${ROW_GAP}`, display: "flex", gap: ROW_GAP }}
        >
          <span style={{ flex: 1 }}>{m.communityMineFailed()}</span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              box.current?.focus();
              void readMine();
            }}
          >
            {m.communityTryAgain()}
          </Button>
        </div>
      )}
      {group("runbook", m.communityRunbooks(), m.communityMineNoRunbooks())}
      <div style={{ marginTop: SECTION_GAP }}>
        {group("panel", m.communityPanels(), m.communityMineNoPanels())}
      </div>
    </div>
  );
}
