import type { AddedItem } from "@shared/addedItems";
import { addedStateLine } from "@shared/addedItemWords";
import { formatList, formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  type ListedAbout,
  type ListedLook,
  type ListedRow,
  listedFilesPage,
} from "@shared/listings";
import { listingReportPage } from "@shared/releaseTracking";
import { runbookName } from "@shared/runbookWords";
import type { LinkedItem, SharedCopy } from "@shared/sharedCopies";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useShellStore } from "../app/store";
import { Button } from "../design/core/Button";
import { focusWithRing } from "../design/focus";
import { changesOff, changesOffWords, isView } from "../devices/viewWords";
import { AddressLink, openPage } from "./AddressLink";
import { Chevron } from "./Chevron";
import { LINE } from "./CommunityLists";
import { CopyStory, copyLine } from "./CopyStory";
import { bringPress, mineStandsLine, refusalWords } from "./communityWords";
import { crewReachWords } from "./crewReachWords";
import {
  MORE_SHOWN,
  otherFilesLine,
  reachFacts,
  runsLine,
  VERSIONS_SHOWN,
  versionLine,
} from "./itemWords";
import { ListedSide, useListedStands } from "./ListedStands";
import { PanelPicture } from "./PanelPicture";
import { FileButtons, useFileReader } from "./RunbookFiles";
import { ShareSaid, useShare } from "./ShareItem";
import { ROW_GAP, SectionLabel } from "./settingRows";
import type { Community } from "./useCommunity";
import "./communityLists.css";

/**
 * A shared item's page in Settings, Community (docs/personal-panels.md, "An
 * item's page"): what it holds, read from its files at the listed commit and
 * drawn as text, then what the list says of it. The page adds nothing itself.
 */

/** What the row that opened the page knew; the rest comes with the look. */
export type OpenedItem = Pick<ListedRow, "id" | "kind" | "name"> & {
  author?: string;
  row?: ListedRow;
  added?: AddedItem;
};

type Runbook = Extract<ListedLook, { state: "runbook" }>;

/** A ghost button under a group: its padding and border hang toward the start, so its words line up with the group. */
const UNDER_GROUP = { marginTop: ROW_GAP, marginInlineStart: -13 };

export function CommunityItem({
  item,
  community,
  backTo,
  onBack,
  onOpen,
}: {
  item: OpenedItem;
  community: Community;
  /** The tab the page was opened from, which Back names. */
  backTo: string;
  onBack: () => void;
  onOpen: (item: ListedRow) => void;
}) {
  const { id, kind } = item;
  const [look, setLook] = useState<ListedLook | null>(null);
  const [tries, setTries] = useState(0);
  const back = useRef<HTMLButtonElement>(null);
  const newest = useRef(0);
  const inFind = community.find.answered?.found.rows.find(
    (row) => row.id === id && row.kind === kind,
  );
  const known = inFind ?? item.row;
  const row = look?.about?.row ?? known;
  const blocked = known?.blocked;

  const ask = async () => {
    const mine = ++newest.current;
    const answer = await window.infinitary.listings
      .look(id)
      .catch((): ListedLook => ({ state: "refused", why: "unfetched" }));
    if (mine === newest.current) setLook(answer);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new commit or policy asks again
  useEffect(() => {
    setLook(null);
    // A place the organization does not allow is never reached, to look or to add.
    if (!blocked) void ask();
    return () => {
      newest.current += 1;
    };
  }, [known?.commit, blocked]);
  useLayoutEffect(() => back.current?.focus({ preventScroll: true }), []);

  // Find's row hears how the item stands before a look answers again.
  const stands = useListedStands(row && { ...row, ...(inFind && standing(inFind)) }, () =>
    Promise.all([community.changed(), ask()]),
  );
  const shown: ListedLook | null = blocked ? { state: "refused", why: "blocked" } : look;
  const about = look?.about;
  const gone = shown?.state === "refused" && ["withdrawn", "unlisted"].includes(shown.why);
  const author = row?.author ?? item.author;
  const own = community.mine?.find((one) => one.kind === kind && one.listing === id);
  const again = () => {
    // Try again goes as it is pressed, so its focus needs another place.
    if (back.current) focusWithRing(back.current);
    setLook(null);
    setTries((count) => count + 1);
    void ask();
  };
  return (
    <section
      ref={stands.box}
      aria-label={row?.name ?? item.name}
      tabIndex={-1}
      className="fm-item"
      data-community-item={id}
      onKeyDown={(event) => {
        // The file reader takes its own Escape first.
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      <button
        ref={back}
        type="button"
        className="fm-item-back"
        data-community-back=""
        aria-label={m.communityBackTo({ tab: backTo })}
        onClick={onBack}
      >
        <Chevron back />
        {backTo}
      </button>
      <header className="fm-item-head">
        <div>
          <h2>
            <bdi>{row?.name ?? item.name}</bdi>
          </h2>
          {author !== undefined && <p>{m.communityByAuthor({ author })}</p>}
        </div>
        <ListedSide adds={row?.adds}>{!gone && stands.control}</ListedSide>
      </header>
      {stands.error}
      {row && (
        <p className="fm-item-line">
          <bdi>{row.description}</bdi>
        </p>
      )}
      {row?.kind === "panel" && !gone && (
        <PanelPicture row={row} reading={community.find.readings + tries} whole />
      )}
      {own?.copy && <OwnCopy item={own} copy={own.copy} community={community} />}
      <div
        className="fm-item-part"
        data-shared-details={shown?.state ?? "reading"}
        aria-busy={shown === null}
      >
        {shown?.state === "runbook" ? (
          <RunbookInside name={row?.name ?? item.name} look={shown} />
        ) : shown?.state === "panel" ? (
          <>
            <SectionLabel>{m.communityInside()}</SectionLabel>
            <dl className="fm-item-facts" data-setting-row="">
              <Reach reach={shown.reach} />
            </dl>
          </>
        ) : shown ? (
          <Refused
            words={
              (gone && item.added?.withdrawn && addedStateLine(item.added)) ||
              refusalWords(shown.why)
            }
            {...(shown.why === "blocked" || gone ? {} : { onRetry: again })}
          />
        ) : (
          <p role="status" style={{ ...LINE, margin: 0 }}>
            {m.communityReadingFiles()}
          </p>
        )}
      </div>
      {row && <About row={row} about={about} />}
      {about && about.more.length > 0 && (
        <More author={row?.author ?? ""} rows={about.more} onOpen={onOpen} />
      )}
    </section>
  );
}

/** How the person's own item stands beside this shared copy of it. */
function OwnCopy({
  item,
  copy,
  community,
}: {
  item: LinkedItem;
  copy: SharedCopy;
  community: Community;
}) {
  const thisMac = useShellStore((s) => s.thisMac);
  const line = useRef<HTMLParagraphElement>(null);
  const sharing = useShare();
  const off = isView(thisMac) && changesOff(thisMac) ? changesOffWords(thisMac) : undefined;
  const bring = !isView(thisMac) || thisMac.bringsShared ? bringPress(item) : undefined;
  const said = sharing.line(item);
  /** A press that took its own button away leaves the focus on the line it changed. */
  const again = async () => {
    await community.readMine();
    requestAnimationFrame(() => {
      if (document.activeElement === document.body && line.current) focusWithRing(line.current);
    });
  };
  return (
    <div className="fm-item-part" data-own-copy="">
      <SectionLabel>{m.communityCopyYoursSide()}</SectionLabel>
      <div className="fm-item-own" data-setting-row="">
        <div className="fm-item-own-line">
          <p ref={line} tabIndex={-1}>
            {item.open === undefined ? copyLine(item) : mineStandsLine(item)}
          </p>
          {bring && (
            <Button
              size="sm"
              variant="secondary"
              aria-label={bring.name}
              pending={sharing.pending(item, "bring")}
              disabled={sharing.busy}
              off={off !== undefined}
              note={off}
              onClick={() => void sharing.share(item, "bring").then(again)}
            >
              {bring.label}
            </Button>
          )}
        </div>
        {said?.failed && <ShareSaid line={said} />}
        <CopyStory item={item} copy={copy} off={off} kept={again} />
      </div>
    </div>
  );
}

const standing = ({ added, blocked, mine, update }: ListedRow) => ({
  added,
  blocked,
  mine,
  update,
});

function Fact({ label, mark, children }: { label: string; mark: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd data-inside={mark}>{children}</dd>
    </>
  );
}

function RunbookInside({ name, look }: { name: string; look: Runbook }) {
  const { files, inside } = look;
  const [all, setAll] = useState(inside === undefined);
  const list = useId();
  const thisMac = useShellStore((s) => s.thisMac);
  const read = async (file: string) => {
    const found = files.find((one) => one.name === file);
    return { text: found?.text ?? "", size: found?.size ?? 0 };
  };
  const reader = useFileReader(name, read);
  const others = otherFilesLine(files);
  const panels = inside?.panels ?? [];
  const here = isView(thisMac) ? thisMac.name : m.placeThisComputer();
  return (
    <>
      <SectionLabel>{m.communityInside()}</SectionLabel>
      <dl className="fm-item-facts" data-setting-row="">
        {inside?.guide !== undefined && (
          <Fact label={m.communityGuideWhen()} mark="guide">
            <bdi>{inside.guide}</bdi>
          </Fact>
        )}
        {inside?.crew && (
          <Fact label={m.communityCrewWho()} mark="crew">
            {crewReachWords(inside.crew, inside.skills.length > 0).map((line) => (
              <p key={String(line)} className="fm-item-conditions">
                {line.map((words) => (
                  <bdi key={words}>{words}</bdi>
                ))}
              </p>
            ))}
          </Fact>
        )}
        {inside && inside.skills.length > 0 && (
          <Fact label={m.communitySkillCount({ count: inside.skills.length })} mark="skills">
            {inside.skills.map((skill) => (
              <button
                key={skill.file}
                type="button"
                className="fm-item-door"
                onClick={(event) => void reader.open(skill.file, event.currentTarget)}
              >
                <bdi className="fm-item-door-name">{skill.name}</bdi>{" "}
                {skill.line !== undefined && <bdi>{skill.line}</bdi>}
              </button>
            ))}
          </Fact>
        )}
        {inside && inside.parts.length > 0 && (
          <Fact label={m.communityPartCount({ count: inside.parts.length })} mark="parts">
            <Edge>
              <FileButtons title={name} names={inside.parts} read={read} />
            </Edge>
          </Fact>
        )}
        {panels.length > 0 && (
          <Fact label={m.communityPanelCount({ count: panels.length })} mark="panels">
            <bdi>{formatList(panels)}</bdi>
          </Fact>
        )}
        {inside?.turnsOff && (
          <Fact label={m.cardConsentTurnsOff()} mark="turns-off">
            <bdi>{runbookName({ ...inside.turnsOff, source: "builtin" })}</bdi>
          </Fact>
        )}
        <Fact label={m.communityAllFiles()} mark="files">
          <button
            type="button"
            className="fm-shared-link"
            aria-expanded={all}
            aria-controls={all ? list : undefined}
            onClick={() => setAll(!all)}
          >
            {m.communityFileCount({ count: files.length })}
          </button>
          {all && (
            <div id={list} style={{ marginTop: "var(--space-2)" }}>
              <Edge>
                <FileButtons
                  title={name}
                  names={files.filter((file) => file.text !== undefined).map((file) => file.name)}
                  read={read}
                />
              </Edge>
              {others && <p style={{ ...LINE, marginTop: "var(--space-2)" }}>{others}</p>}
            </div>
          )}
        </Fact>
      </dl>
      {reader.shown}
      <p data-inside-runs="" style={LINE}>
        {runsLine(panels.length, here)}
      </p>
    </>
  );
}

/** Buttons that keep room for their focus ring, with their edge where the other values start. */
function Edge({ children }: { children: ReactNode }) {
  return <div style={{ margin: "calc(-1 * var(--space-1))" }}>{children}</div>;
}

/** What a panel reaches, in the words its consent card uses. */
function Reach({ reach }: { reach: Extract<ListedLook, { state: "panel" }>["reach"] }) {
  return reachFacts(reach).map(({ id, term, lines }) => (
    <Fact key={id} label={term} mark={id}>
      {lines.map(({ name, text }) =>
        name === undefined ? (
          text
        ) : (
          <p key={name}>
            <bdi>{name}</bdi>: {text}
          </p>
        ),
      )}
    </Fact>
  ));
}

function About({ row, about }: { row: ListedRow; about: ListedAbout | undefined }) {
  const [all, setAll] = useState(false);
  const versions = about?.versions ?? [];
  const last = useRef<HTMLParagraphElement>(null);
  const showAll = () => {
    setAll(true);
    // The button goes as it is pressed.
    requestAnimationFrame(() => last.current && focusWithRing(last.current));
  };
  return (
    <div className="fm-item-part" data-shared-about="">
      <SectionLabel>{m.communityAbout()}</SectionLabel>
      <dl className="fm-item-facts" data-setting-row="">
        {row.adds && row.adds.month > 0 && (
          <Fact label={m.communityAdds()} mark="adds">
            {m.communityAddsMonth({
              total: formatNumber(row.adds.total),
              month: formatNumber(row.adds.month),
            })}
          </Fact>
        )}
        <Fact label={m.communityVersions({ count: versions.length || 1 })} mark="versions">
          {versions.length === 0
            ? row.version
            : versions.slice(0, all ? undefined : VERSIONS_SHOWN).map((one, at) => (
                <p
                  key={one.version}
                  ref={at === VERSIONS_SHOWN ? last : undefined}
                  tabIndex={at === VERSIONS_SHOWN ? -1 : undefined}
                >
                  {versionLine(one)}
                  {one.note ? (
                    <span className="fm-item-version-note" data-shared-version-note="">
                      {one.note}
                    </span>
                  ) : null}
                </p>
              ))}
          {!all && versions.length > VERSIONS_SHOWN && (
            <button type="button" className="fm-shared-link" onClick={showAll}>
              {m.communityShowAllVersions({ count: versions.length })}
            </button>
          )}
        </Fact>
        <Fact label={m.communityLicense()} mark="license">
          {row.license}
        </Fact>
        <Fact label={m.communityRepository()} mark="repository">
          <AddressLink
            address={row.repository}
            url={listedFilesPage(row.repository, row.commit, row.folder)}
          />
        </Fact>
      </dl>
      <Button
        size="sm"
        variant="ghost"
        style={UNDER_GROUP}
        aria-label={m.communityReportNamed({ name: row.name })}
        onClick={() => openPage(listingReportPage(row.id, row.version))}
      >
        {m.communityReport()}
      </Button>
    </div>
  );
}

function More({
  author,
  rows,
  onOpen,
}: {
  author: string;
  rows: readonly ListedRow[];
  onOpen: (item: ListedRow) => void;
}) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const showAll = () => {
    setAll(true);
    // The button goes as it is pressed, so focus goes to the first item it brought.
    requestAnimationFrame(() => {
      const next = list.current?.querySelectorAll("button")[MORE_SHOWN];
      if (next) focusWithRing(next);
    });
  };
  return (
    <div className="fm-item-part" data-shared-more="">
      <SectionLabel>{m.communityMoreBy({ author })}</SectionLabel>
      <ul ref={list} className="fm-item-more">
        {rows.slice(0, all ? undefined : MORE_SHOWN).map((row) => (
          <li key={row.id}>
            <button
              type="button"
              className="fm-item-door"
              data-shared-more-item={row.id}
              onClick={() => onOpen(row)}
            >
              <bdi className="fm-item-door-name">{row.name}</bdi> <bdi>{row.description}</bdi>
            </button>
          </li>
        ))}
      </ul>
      {!all && rows.length > MORE_SHOWN && (
        <Button size="sm" variant="ghost" style={UNDER_GROUP} onClick={showAll}>
          {m.communityShowAllCount({ count: rows.length })}
        </Button>
      )}
    </div>
  );
}

function Refused({ words, onRetry }: { words: string; onRetry?: () => void }) {
  return (
    <span
      role="status"
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: ROW_GAP }}
    >
      {words}
      {onRetry && (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          {m.communityTryAgain()}
        </Button>
      )}
    </span>
  );
}
