import * as m from "@shared/i18n/messages.generated";
import type { ListedRow } from "@shared/listings";
import { useEffect, useRef, useState } from "react";
import { useShellStore } from "../app/store";

/**
 * A shared panel's picture in Community (docs/personal-panels.md, "A panel's picture"): the one for this
 * window's theme, asked for as it comes near view and drawn once the first mate's computer found its
 * bytes to be the ones listed. Until then, and for good when they never are, a plain tile with the name.
 */

/** Asked for this far before it is scrolled to, so it is usually drawn by then. */
const NEAR = "240px";

/** The pictures this window drew last, by fingerprint, so a page opened from a tile has its picture at once. */
const drawn = new Map<string, string>();
const DRAWN_MAX = 60;

function keepDrawn(sha256: string, src: string): void {
  drawn.delete(sha256);
  drawn.set(sha256, src);
  const oldest = drawn.keys().next().value;
  if (drawn.size > DRAWN_MAX && oldest !== undefined) drawn.delete(oldest);
}

export function PanelPicture({
  row,
  reading,
  whole = false,
}: {
  row: ListedRow;
  /** Changes when a picture that could not be drawn is worth asking for again. */
  reading: number;
  whole?: boolean;
}) {
  const theme = useShellStore((s) => s.theme);
  const listed = row.pictures?.find((picture) => picture.theme === theme);
  const sha256 = listed?.sha256;
  const box = useRef<HTMLSpanElement>(null);
  const [found, setFound] = useState<{ sha256: string; src: string } | null>(null);
  const src = sha256 && (found?.sha256 === sha256 ? found.src : drawn.get(sha256));

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new reading asks again
  useEffect(() => {
    if (!sha256 || src || !box.current) return;
    let live = true;
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        watch.disconnect();
        window.infinitary.listings
          .picture({ id: row.id, sha256 })
          .then(({ png }) => {
            if (png === null) return;
            const read = `data:image/png;base64,${png}`;
            keepDrawn(sha256, read);
            if (live) setFound({ sha256, src: read });
          })
          // Out of reach: the plain tile stays.
          .catch(() => {});
      },
      { rootMargin: NEAR },
    );
    watch.observe(box.current);
    return () => {
      live = false;
      watch.disconnect();
    };
  }, [row.id, sha256, src, reading]);

  const picture = (
    <span ref={box} className="fm-panel-picture" data-panel-picture={src ? "drawn" : "plain"}>
      {src && listed ? (
        <img
          src={src}
          alt={m.communityPictureOf({ name: row.name })}
          width={listed.width}
          height={listed.height}
          draggable={false}
        />
      ) : (
        <bdi aria-hidden="true">{row.name}</bdi>
      )}
    </span>
  );
  if (!whole) return picture;
  return (
    <figure className="fm-item-picture">
      {picture}
      {src && <figcaption>{m.communityPictureMadeUp()}</figcaption>}
    </figure>
  );
}
