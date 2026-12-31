import * as m from "@shared/i18n/messages.generated";
import { LISTED_WORDS_MAX, type ListedOrder, type ListedRow } from "@shared/listings";
import type React from "react";
import { Fragment, useEffect, useRef } from "react";
import { Button } from "../design/core/Button";
import { GroupedPills } from "../design/core/GroupedPills";
import { Input } from "../design/core/Input";
import { focusWithRing } from "../design/focus";
import { Chevron } from "./Chevron";
import {
  foundHeading,
  moreWords,
  noSharedItems,
  nothingFound,
  offeredOrders,
  offersKinds,
  type Question,
  type SharedKind,
  sharedKindName,
  staleListWords,
} from "./communityWords";
import { heldWords, orderWords } from "./itemWords";
import { ListedSide, useListedStands } from "./ListedStands";
import { PanelPicture } from "./PanelPicture";
import { ROW_GAP, SECTION_GAP, SETTINGS_QUIET_TEXT, SectionLabel } from "./settingRows";
import type { Community } from "./useCommunity";
import "./communityLists.css";

/**
 * Settings, Community's Find (docs/personal-panels.md, "In Community"): the
 * public list as the first mate's computer keeps and searches it, a page at a
 * time, each row with its Add and opening the item's page (CommunityItem.tsx).
 */

export function CommunityLists({
  community,
  onOpen,
}: {
  community: Community;
  /** Opens an item's page. */
  onOpen: (item: ListedRow) => void;
}) {
  const { find, listsOlder } = community;
  const { question, answered, asking } = find;
  const field = useRef<HTMLInputElement>(null);
  const pills = useRef<HTMLDivElement>(null);
  const found = answered?.found;
  // The rows drawn answer this one, which trails a key just typed by one answer.
  const words = answered?.question.words.trim() ?? "";
  const { kind, order } = answered?.question ?? {};
  const orders = offeredOrders(found);
  const choose = (next: SharedKind) => {
    find.ask({ ...question, kind: next });
    field.current?.scrollIntoView({ block: "nearest" });
    const pill = pills.current?.querySelector<HTMLElement>(`input[value="${next}"]`);
    if (pill) focusWithRing(pill);
  };
  const nothing = words !== "" && found && found.found.runbook + found.found.panel === 0;
  const kinds: SharedKind[] = kind ? [kind] : ["runbook", "panel"];
  const listOf = (one: SharedKind) => (
    <SharedList
      kind={one}
      rows={found?.rows.filter((row) => row.kind === one) ?? []}
      total={found?.found[one] ?? 0}
      alone={kind !== undefined}
      searched={words !== ""}
      order={order}
      reading={find.readings}
      onOpen={onOpen}
      onChanged={community.changed}
      onAll={() => choose(one)}
      onMore={() => void find.more()}
      empty={noSharedItems(one, !found || found.readAt === null, asking)}
    />
  );
  return (
    <div data-community-lists="" aria-busy={asking}>
      <Input
        ref={field}
        type="search"
        aria-label={m.communityFind()}
        placeholder={m.communityFind()}
        autoComplete="off"
        spellCheck={false}
        maxLength={LISTED_WORDS_MAX}
        data-community-find=""
        value={question.words}
        onChange={(event) => {
          find.ask({ ...question, words: event.currentTarget.value });
          // Typing after scrolling away brings back only the letters, which cuts the field in half.
          event.currentTarget.scrollIntoView({ block: "nearest" });
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || question.words === "" || event.nativeEvent.isComposing)
            return;
          event.preventDefault();
          event.stopPropagation();
          find.ask({ ...question, words: "" });
        }}
      />
      {listsOlder === null ? (
        <CommunityNotice community={community} leavesFocusTo={() => field.current} />
      ) : (
        <p role="status" data-community-notice="older" style={LINE}>
          {m.communityUpdateThere({ computer: listsOlder })}
        </p>
      )}
      {listsOlder === null && (offersKinds(found, question) || orders.length > 0) && (
        <div ref={pills} className="fm-shared-asks">
          {offersKinds(found, question) && (
            <GroupedPills
              name={m.communityWhichKind()}
              htmlName="community-kind"
              value={question.kind ?? "all"}
              options={[
                { value: "all", label: m.communityAllKinds() },
                { value: "runbook", label: m.communityRunbooks() },
                { value: "panel", label: m.communityPanels() },
              ]}
              onChange={(next) => {
                const { kind: _kind, ...rest } = question;
                find.ask({ ...rest, ...(next === "all" ? {} : { kind: next }) });
              }}
            />
          )}
          {orders.length > 0 && (
            <label className="fm-shared-order">
              {m.communityOrder()}
              <select
                data-community-order=""
                value={question.order ?? "newest"}
                onChange={(event) => {
                  const next = event.target.value as ListedOrder;
                  const { order: _order, ...rest } = question;
                  find.ask({ ...rest, ...(next === "newest" ? {} : { order: next }) });
                }}
              >
                {orders.map((one) => (
                  <option key={one} value={one}>
                    {orderWords(one, question.words.trim() !== "")}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {listsOlder !== null ? null : nothing ? (
        <p role="status" data-community-none="" style={LINE}>
          {nothingFound({ words, ...(kind ? { kind } : {}) })}
        </p>
      ) : (
        kinds.map((one) => {
          if (words !== "" && found?.found[one] === 0) return null;
          const box = { className: "fm-shared-list", style: { marginTop: SECTION_GAP } };
          return one === "runbook" ? (
            <div key={one} data-setting="community-runbooks" {...box}>
              {listOf(one)}
            </div>
          ) : (
            <div key={one} data-setting="community-panels" {...box}>
              {listOf(one)}
            </div>
          );
        })
      )}
    </div>
  );
}

export const LINE: React.CSSProperties = {
  margin: `${ROW_GAP} 0 0`,
  color: SETTINGS_QUIET_TEXT,
  fontSize: "var(--text-sm)",
};

/** Why the list may not be the newest, with the way to ask again; nothing while it is. */
export function CommunityNotice({
  community,
  leavesFocusTo,
}: {
  community: Community;
  /** Where focus goes from Try again: the notice, and the button in it, go once the list is read. */
  leavesFocusTo: () => HTMLElement | null | undefined;
}) {
  const { find, listsOlder, read } = community;
  if (listsOlder !== null) return null;
  const { answered, failed, asking } = find;
  const state = failed ? "out-of-reach" : answered?.found.state;
  const words = staleListWords(state, answered?.found.readAt ?? null, Date.now());
  if (words === null) return null;
  return (
    <div
      role="status"
      data-community-notice={state}
      style={{ ...LINE, display: "flex", flexWrap: "wrap", alignItems: "center", gap: ROW_GAP }}
    >
      <span style={{ flex: "1 1 240px" }}>{words}</span>
      <Button
        size="sm"
        variant="secondary"
        pending={asking}
        disabled={asking}
        onClick={() => {
          const to = leavesFocusTo();
          if (to) focusWithRing(to);
          void read();
        }}
      >
        {m.communityTryAgain()}
      </Button>
    </div>
  );
}

function SharedList({
  kind,
  rows,
  total,
  alone,
  searched,
  order,
  reading,
  onOpen,
  onChanged,
  onAll,
  onMore,
  empty,
}: {
  kind: SharedKind;
  rows: ListedRow[];
  /** How many of this kind are found, drawn or not. */
  total: number;
  /** The one kind the person chose, read a page at a time. */
  alone: boolean;
  searched: boolean;
  order: Question["order"];
  reading: number;
  onOpen: (item: ListedRow) => void;
  onChanged: () => Promise<unknown>;
  onAll: () => void;
  onMore: () => void;
  /** What stands in for the rows when there are none. */
  empty: string;
}) {
  const box = useRef<HTMLElement>(null);
  const drawnBefore = useRef<number | null>(null);
  useEffect(() => {
    if (drawnBefore.current === null || rows.length <= drawnBefore.current) return;
    const door = box.current?.querySelectorAll<HTMLElement>(".fm-shared-open")[drawnBefore.current];
    drawnBefore.current = null;
    if (door) focusWithRing(door);
  });
  const name = sharedKindName(kind);
  const left = total - rows.length;
  return (
    <section ref={box} aria-label={name}>
      <SectionLabel>{foundHeading(kind, total, { alone, searched, order }) ?? name}</SectionLabel>
      {rows.length === 0 ? (
        <p style={{ ...LINE, margin: 0 }}>{empty}</p>
      ) : (
        <ul className={kind === "panel" ? "fm-shared-tiles" : "fm-shared-rows"}>
          {rows.map((row) => {
            const Item = kind === "panel" ? SharedTile : SharedRow;
            return (
              <Item
                key={row.id}
                listing={row}
                reading={reading}
                onOpen={() => onOpen(row)}
                onChanged={onChanged}
              />
            );
          })}
        </ul>
      )}
      {left > 0 && (
        <Button
          size="sm"
          variant="ghost"
          style={{ marginTop: ROW_GAP }}
          onClick={() => {
            if (!alone) return onAll();
            drawnBefore.current = rows.length;
            onMore();
          }}
        >
          {moreWords(kind, total, rows.length, alone)}
        </Button>
      )}
    </section>
  );
}

function SharedRow({
  listing,
  onOpen,
  onChanged,
}: {
  listing: ListedRow;
  onOpen: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const { control, error, box } = useListedStands(listing, onChanged);
  const facts = heldWords(listing);
  return (
    <li ref={box} data-setting-row="" data-shared-item={listing.id} className="fm-shared-row">
      <button type="button" className="fm-shared-open" data-shared-open="" onClick={onOpen}>
        <Chevron />
        <span className="fm-shared-who">
          <bdi className="fm-shared-name">{listing.name}</bdi>{" "}
          <span className="fm-shared-by">
            {m.communityBy({ author: listing.author, version: listing.version })}
          </span>
        </span>{" "}
        <span className="fm-shared-line">
          <bdi>{listing.description}</bdi>
          {facts.length > 0 && (
            <>
              {" "}
              <span className="fm-shared-facts" data-shared-facts="">
                {facts.map((fact) => (
                  <Fragment key={fact}>
                    <span>{fact}</span>{" "}
                  </Fragment>
                ))}
              </span>
            </>
          )}
        </span>
      </button>
      <ListedSide adds={listing.adds}>{control}</ListedSide>
      {error && (
        <div style={{ flex: "0 0 100%", paddingInlineStart: 18, paddingBlockEnd: 14 }}>{error}</div>
      )}
    </li>
  );
}

/** A panel as its picture, with who made it, its line, its adds and Add under it. */
function SharedTile({
  listing,
  reading,
  onOpen,
  onChanged,
}: {
  listing: ListedRow;
  reading: number;
  onOpen: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const { control, error, box } = useListedStands(listing, onChanged);
  return (
    <li ref={box} data-setting-row="" data-shared-item={listing.id} className="fm-shared-tile">
      <button type="button" className="fm-shared-open" data-shared-open="" onClick={onOpen}>
        <PanelPicture row={listing} reading={reading} />
        <span className="fm-shared-who">
          <bdi className="fm-shared-name">{listing.name}</bdi>{" "}
          <span className="fm-shared-by">
            {m.communityBy({ author: listing.author, version: listing.version })}
          </span>
        </span>{" "}
        <bdi className="fm-shared-line">{listing.description}</bdi>
      </button>
      <div className="fm-shared-tile-foot">
        <ListedSide adds={listing.adds}>{control}</ListedSide>
        {error}
      </div>
    </li>
  );
}
