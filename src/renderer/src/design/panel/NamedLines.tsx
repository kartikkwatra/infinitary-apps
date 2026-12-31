import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { type NamedLine, namedLinesText, namesLeftOut } from "@shared/namedList";
import type React from "react";
import { useState } from "react";
import { Fold, type FoldProps } from "./Fold";
import { ShowMore } from "./ShowMore";

type Draw = (text: string) => React.ReactNode;

export type NameRowsProps = {
  names: readonly string[];
  draw?: Draw;
  mono?: boolean;
  scroll?: boolean;
};

export type NamedLinesProps = {
  lines: readonly NamedLine[];
  /** Draws a sentence or a row, such as with its task keys as links. */
  draw?: Draw;
  scroll?: boolean;
  /** After a list's rows are drawn, such as to bring buttons they pushed down back into view. */
  onOpened?: () => void;
};

export type NamesFoldProps = {
  label: string;
  names: readonly string[];
  mono?: boolean;
  button?: FoldProps["button"];
};

const plain: Draw = (text) => text;

/** Every name of a list, one to a row; `scroll` keeps a long one inside a short box, such as a bar. */
export function NameRows({ names, draw = plain, mono = false, scroll = false }: NameRowsProps) {
  return (
    <ul
      data-name-rows=""
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "2px",
        margin: "2px 0 4px",
        padding: 0,
        listStyle: "none",
        overflowWrap: "anywhere",
        ...(mono ? { fontFamily: "var(--font-mono)", fontSize: "var(--text-xs)" } : {}),
        ...(scroll ? { maxBlockSize: 160, overflowY: "auto" } : {}),
      }}
    >
      {names.map((name, index) => (
        // Two files may share a name, and a list is only ever read whole.
        // biome-ignore lint/suspicious/noArrayIndexKey: the name alone need not be unique
        <li key={`${index}:${name}`}>{draw(name)}</li>
      ))}
    </ul>
  );
}

/**
 * Sentences that name a few of a list and count the rest (docs/named-lists.md): while none
 * leaves a name out they read on as one text, and otherwise each stands on its own line, with a
 * button under the ones that do, opening every name as a row.
 */
export function NamedLines({ lines, draw = plain, scroll = false, onOpened }: NamedLinesProps) {
  if (lines.every((line) => !line.rows)) return <>{draw(namedLinesText(lines))}</>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
      {lines.map((line, index) => (
        // The sentences keep their order; one's words change as its list does, its rows staying open.
        // biome-ignore lint/suspicious/noArrayIndexKey: a sentence is known by its place
        <OpenedLine key={index} line={line} draw={draw} scroll={scroll} onOpened={onOpened} />
      ))}
    </div>
  );
}

function OpenedLine({
  line,
  draw,
  scroll,
  onOpened,
}: {
  line: NamedLine;
  draw: Draw;
  scroll: boolean;
  onOpened: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const rows = line.rows;
  if (!rows) return <div>{draw(line.text)}</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", minInlineSize: 0 }}>
      <div>{draw(line.text)}</div>
      <ShowMore
        more={rows.length}
        open={open}
        onToggle={(next) => {
          setOpen(next);
          if (next && onOpened) requestAnimationFrame(onOpened);
        }}
        words={{ more: m.uiNamesShowAll({ count: rows.length }), fewer: m.uiListShowFewer() }}
        button={{ "data-names-more": "" }}
      />
      {open && <NameRows names={rows} draw={draw} scroll={scroll} />}
    </div>
  );
}

/**
 * A list of files or models as one row that says its count and opens to one name a row. A list a
 * sentence would name whole starts open, since folding it would only hide it.
 */
export function NamesFold({ label, names, mono = false, button }: NamesFoldProps) {
  return (
    <Fold
      label={label}
      trailing={formatNumber(names.length)}
      align="end"
      defaultOpen={namesLeftOut(names) === 0}
      button={{ "data-names-fold": "", ...button }}
    >
      <NameRows names={names} mono={mono} />
    </Fold>
  );
}
