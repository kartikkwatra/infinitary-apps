/*
 * How the Android app draws a card body's tables that do not fit a phone (docs/android.md, "Home"). `CardBody` starts
 * this in every frame as the document starts; only the card's own frame draws. It changes this copy's attributes and
 * styles alone and keeps every table element where it was, since notes and change marks find parts by their place.
 */
(() => {
  if (window === window.top || window.parent !== window.top) return;

  const LINES = 6;
  const WIDE_EM = 8.5;
  const NAME_EM = 5.5;
  const NAME_SHARE = 0.45;
  // Scripts that put spaces between words; Chinese, Japanese and Thai may break between any two letters.
  const WORD = /[\p{sc=Latin}\p{sc=Cyrillic}\p{sc=Greek}\p{sc=Arabic}\p{sc=Hebrew}\p{N}\p{M}]{2,}/gu;
  const AS_A_WHOLE = "img, svg, video, canvas, input, select, textarea, button, table";

  const T = "table[data-inf-phone-table]";
  const of = (mode) => `table[data-inf-phone-table="${mode}"]`;
  const CELL = ":is(th, td)";
  // Card authors style their own tables, often with column widths and breaks inside any word, so these rules must win.
  const STYLE = `
    ${T} :is(col, colgroup) { width: auto !important; }
    ${T} ${CELL} { width: auto !important; min-width: 0 !important; max-width: none !important;
      white-space: normal !important; word-break: normal !important; }
    ${of("least")}, ${of("most")} { display: table !important; table-layout: auto !important; container-type: normal !important; }
    ${of("least")} { width: 1px !important; }
    ${of("most")} { width: max-content !important; max-width: none !important; }
    ${of("least")} ${CELL}, ${of("most")} ${CELL} { overflow-wrap: normal !important; padding: 8px 10px !important; }
    ${of("words")}, ${of("scroll")}, ${of("blocks")} { display: block !important; width: auto !important;
      max-width: 100% !important; overflow-x: auto !important; container-type: normal !important; }
    ${T}::before { display: none !important; }
    ${of("words")} ${CELL}, ${of("scroll")} ${CELL}, ${of("blocks")} ${CELL} { overflow-wrap: break-word !important;
      text-align: start !important; vertical-align: top !important; }

    ${of("scroll")} { border-collapse: separate !important; border-spacing: 0 !important; }
    ${of("scroll")} > :is(thead, tbody, tfoot) { display: block !important; width: var(--inf-width); }
    ${of("scroll")} tr:not([hidden]) { display: grid !important; grid-template-columns: var(--inf-columns); width: var(--inf-width); }
    ${of("scroll")} ${CELL} { display: block !important; box-sizing: border-box; padding: 8px 10px !important;
      border: 0 !important; border-bottom: 1px solid var(--line-1) !important; }
    ${of("scroll")} thead ${CELL} { color: var(--fg-2); font-weight: 500 !important; }
    ${of("scroll")} tbody tr > :first-child, ${of("blocks")} tbody tr > :first-child { color: var(--fg-1); font-weight: 600; }
    ${of("scroll")}[data-inf-phone-pin] tr > :first-child { position: sticky; inset-inline-start: 0; z-index: 1;
      padding-inline-start: 0 !important; box-shadow: inset -1px 0 var(--line-1);
      background: linear-gradient(var(--inf-shade, transparent), var(--inf-shade, transparent)),
        linear-gradient(var(--inf-under, transparent), var(--inf-under, transparent)), var(--bg-2) !important; }
    ${of("scroll")}[data-inf-phone-pin] tr > [data-inf-phone-shade]:first-child { padding-inline-start: 6px !important; }
    /* A column can end exactly at the cut edge, so the edge is tinted as well as faded to say more lies beyond. */
    ${T}[data-inf-phone-more] { --inf-cut: right; --inf-fade: left;
      background-image: linear-gradient(to var(--inf-fade), color-mix(in srgb, var(--fg-1) 14%, transparent), transparent 24px);
      -webkit-mask-image: linear-gradient(to var(--inf-cut), #000 calc(100% - 26px), rgb(0 0 0 / 35%)); }
    ${T}[data-inf-phone-more]:dir(rtl) { --inf-cut: left; --inf-fade: right; }

    ${of("blocks")} > :is(thead, tbody, tfoot), ${of("blocks")} tr:not([hidden], [data-inf-phone-head]),
    ${of("blocks")} ${CELL} { display: block !important; }
    ${of("blocks")} tr[data-inf-phone-head] { display: none !important; }
    ${of("blocks")} tr { border-top: 1px solid var(--line-1); padding: 12px 0 4px; }
    ${of("blocks")} ${CELL} { border: 0 !important; padding: 0 0 8px !important; }
    ${of("blocks")} td[data-inf-phone-column]::before { content: attr(data-inf-phone-column); display: block;
      color: var(--fg-2); font-size: var(--text-sm); font-weight: 500; line-height: 1.4; }
    ${of("blocks")} [data-inf-phone-shade] { border-radius: 8px; padding: 6px 8px !important; margin-bottom: 8px; }
  `;

  /** A script of the body's own outside every figure, or a canvas, makes a playable preview, which draws itself. */
  const playable = () => {
    if (document.body.querySelector("canvas")) return true;
    // The card page ends the body's markup with this stamp; a script after it is the app's.
    const end = document.querySelector("[data-inf-revision-offer]");
    return [...document.body.querySelectorAll("script")].some((script) => !script.closest("figure")
      && (!end || script.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING));
  };

  const contentWidth = (box) => {
    const style = getComputedStyle(box);
    return box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  };

  const filled = (color) => color !== "transparent" && color !== "rgba(0, 0, 0, 0)";

  const brokenWord = (table) => {
    const range = document.createRange();
    const texts = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      for (const word of texts.currentNode.data.matchAll(WORD)) {
        range.setStart(texts.currentNode, word.index);
        range.setEnd(texts.currentNode, word.index + word[0].length);
        const lines = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)));
        if (lines.size > 1) return true;
      }
    }
    return false;
  };

  const linesIn = (cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    const style = getComputedStyle(cell);
    const line = parseFloat(style.lineHeight) || 1.5 * parseFloat(style.fontSize);
    return Math.round(range.getBoundingClientRect().height / line);
  };

  const MARKS = ["data-inf-phone-table", "data-inf-phone-pin", "data-inf-phone-more"];
  const CELL_MARKS = ["data-inf-phone-head", "data-inf-phone-column", "data-inf-phone-shade"];

  // The app's own table style skips any table with a style attribute, so an emptied one must not stay behind.
  const unstyle = (element, names) => {
    for (const name of names) element.style.removeProperty(name);
    if (element.getAttribute("style") === "") element.removeAttribute("style");
  };

  const asWritten = (table) => {
    MARKS.forEach((mark) => table.removeAttribute(mark));
    unstyle(table, ["--inf-columns", "--inf-width", "--inf-under"]);
    for (const row of table.rows) {
      row.removeAttribute("data-inf-phone-head");
      for (const cell of row.cells) {
        CELL_MARKS.forEach((mark) => cell.removeAttribute(mark));
        unstyle(cell, ["--inf-shade"]);
      }
    }
  };

  const fade = (table) => {
    const beyond = table.scrollWidth - table.clientWidth - Math.abs(table.scrollLeft);
    table.toggleAttribute("data-inf-phone-more", beyond > 1);
  };

  const scrolls = new WeakSet();
  const scrollable = (table) => {
    if (!scrolls.has(table)) {
      scrolls.add(table);
      table.addEventListener("scroll", () => fade(table), { passive: true });
    }
    fade(table);
  };

  const columnWidths = (table, row, mode) => {
    table.setAttribute("data-inf-phone-table", mode);
    return [...row.cells].map((cell) => Math.ceil(cell.getBoundingClientRect().width));
  };

  const lay = (table, width) => {
    const rows = [...table.rows];
    const columns = Math.max(...rows.map((row) => row.cells.length));
    const overflows = () => Math.max(table.getBoundingClientRect().width, table.scrollWidth) > width + 1;
    const unfit = brokenWord(table) || overflows();
    const complex = columns < 2 || table.querySelector(AS_A_WHOLE)
      || rows.some((row) => [...row.cells].some((cell) => cell.colSpan > 1 || cell.rowSpan > 1));
    if (complex) {
      if (!unfit) return;
      table.setAttribute("data-inf-phone-table", "words");
      scrollable(table);
      return;
    }

    const full = rows.find((row) => row.cells.length === columns && row.getClientRects().length);
    if (!full) return;
    const em = parseFloat(getComputedStyle(table).fontSize);
    const least = columnWidths(table, full, "least");
    const most = columnWidths(table, full, "most");
    table.removeAttribute("data-inf-phone-table");
    const good = least.map((min, i) => Math.min(width, Math.max(min, Math.min(most[i], WIDE_EM * em))));
    const sum = (list) => list.reduce((total, one) => total + one, 0);
    const fits = sum(good) <= width;
    if (fits && !unfit) return;

    let widths = good;
    if (fits) {
      const spare = width - sum(good);
      const wants = most.map((max, i) => Math.max(0, max - good[i]));
      const wanted = sum(wants);
      widths = good.map((one, i) => one + spare * (wanted ? wants[i] / wanted : 1 / columns));
    } else {
      widths = [Math.max(least[0], Math.min(most[0], NAME_EM * em)), ...good.slice(1)];
    }

    const head = table.tHead?.rows[0] ?? ([...rows[0].cells].every((cell) => cell.tagName === "TH") ? rows[0] : null);
    const body = rows.filter((row) => row !== head && row.parentElement !== table.tHead);
    for (const cell of rows.flatMap((row) => [...row.cells])) {
      const color = getComputedStyle(cell).backgroundColor;
      if (!filled(color) || cell.parentElement === head) continue;
      cell.setAttribute("data-inf-phone-shade", "");
      cell.style.setProperty("--inf-shade", color);
    }

    // The first column stays put only while enough room is left beside it to read the others.
    if (fits || widths[0] <= NAME_SHARE * width) {
      for (let box = table.parentElement; box && box !== document.body; box = box.parentElement) {
        const color = getComputedStyle(box).backgroundColor;
        if (!filled(color)) continue;
        table.style.setProperty("--inf-under", color);
        break;
      }
      table.style.setProperty("--inf-columns", widths.map((one) => `${one}px`).join(" "));
      table.style.setProperty("--inf-width", `${sum(widths)}px`);
      table.setAttribute("data-inf-phone-table", "scroll");
      table.toggleAttribute("data-inf-phone-pin", !fits);
      if (body.every((row) => [...row.cells].every((cell) => linesIn(cell) <= LINES))) {
        scrollable(table);
        return;
      }
    }

    table.setAttribute("data-inf-phone-table", "blocks");
    table.removeAttribute("data-inf-phone-pin");
    head?.setAttribute("data-inf-phone-head", "");
    const names = [...(head?.cells ?? [])].map((cell) => cell.textContent.trim());
    for (const row of body) {
      [...row.cells].forEach((cell, i) => {
        if (i && names[i]) cell.setAttribute("data-inf-phone-column", names[i]);
      });
    }
  };

  // What each table was last drawn from, so a change elsewhere on the card neither redraws it nor loses its scroll.
  let drawn = new WeakMap();
  const draw = () => {
    if (!document.body || playable()) return;
    for (const table of document.body.querySelectorAll("table")) {
      // The app draws a marked tradeoff table as a chart of its own.
      if (table.matches("[data-inf-tradeoff]") || table.closest("[data-inf-tradeoff-chart]") || table.parentElement.closest("table")) continue;
      const width = contentWidth(table.parentElement);
      // A table in a closed section has no box yet; opening it draws again.
      if (!table.rows.length || !table.getClientRects().length || width <= 0) continue;
      const from = [width, getComputedStyle(table).fontSize, table.textContent].join("\n");
      if (drawn.get(table) === from) continue;
      drawn.set(table, from);
      const scrolled = table.scrollLeft;
      asWritten(table);
      lay(table, width);
      table.scrollLeft = scrolled;
    }
  };

  let queued = false;
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; draw(); });
  };

  const start = () => {
    const style = document.createElement("style");
    style.textContent = STYLE;
    document.head.append(style);
    draw();
    // Height changes with a new text size, and width with a turn or a fold.
    new ResizeObserver(queue).observe(document.documentElement);
    new MutationObserver(queue).observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden", "open"],
    });
    addEventListener("load", queue);
    // Words measured in the stand-in font are measured again once the card's own font arrives.
    const again = () => { drawn = new WeakMap(); queue(); };
    document.fonts.addEventListener("loadingdone", again);
    document.fonts.ready.then(again);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
