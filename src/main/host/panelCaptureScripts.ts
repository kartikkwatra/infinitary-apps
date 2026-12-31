import { COLOR_THEME_ATTRIBUTE, COLOR_THEME_SHEET } from "@shared/colorThemes";
import { BARS_TAKE_ROOM_ATTRIBUTE } from "@shared/scrollBars";

/** What a panel's picture runs in the app's window to read the docked panel (`captureDockedPanel`). */

/** The docked panel's box; `pending` while it draws nothing yet, `renewing` while a newer page is to take its page's place. */
export function panelMeasureScript(panelId: string): string {
  const id = JSON.stringify(panelId);
  return `(() => {
    const el = document.querySelector('[data-side-panel="' + CSS.escape(${id}) + '"]');
    if (!el) return null;
    const box = el.getBoundingClientRect();
    const pending = el.querySelector("[data-frame-mount-pending], iframe[data-frame-mount]:not([data-frame-drawn])") !== null;
    const renewing = el.querySelector("iframe[data-frame-renewing]") !== null;
    return { width: box.width, height: box.height, pending, renewing };
  })()`;
}

/**
 * Collects a document's CSS with its font files inlined, so the hidden capture
 * document needs no fetch. Shared by the window and each panel frame.
 */
export const CSS_COLLECTOR = `
    const inlineFonts = async (css, base) => {
      const urls = new Set();
      for (const match of css.matchAll(/url\\(\\s*(['"]?)([^'")]+)\\1\\s*\\)/g)) {
        const url = match[2];
        if (!url || url.startsWith("data:")) continue;
        if (!/\\.(woff2?|ttf|otf)(\\?|$)/i.test(url)) continue;
        urls.add(url);
      }
      let out = css;
      for (const url of urls) {
        try {
          const absolute = new URL(url, base).href;
          const response = await fetch(absolute);
          if (!response.ok) continue;
          const bytes = new Uint8Array(await response.arrayBuffer());
          let binary = "";
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          }
          const data = "data:font/woff2;base64," + btoa(binary);
          out = out.split('url("' + url + '")').join('url("' + data + '")');
          out = out.split("url('" + url + "')").join('url("' + data + '")');
          out = out.split("url(" + url + ")").join('url("' + data + '")');
        } catch {
          // A font that will not inline falls back. The tokens still paint.
        }
      }
      return out;
    };
    const collectCss = async () => {
      if (window.__fmPanelCaptureCss) return window.__fmPanelCaptureCss;
      const sheets = [...document.styleSheets, ...(document.adoptedStyleSheets || [])];
      const chunks = [];
      for (const sheet of sheets) {
        let text = "";
        try {
          text = [...sheet.cssRules].map((rule) => rule.cssText).join("\\n");
        } catch {
          if (sheet.href) chunks.push('@import url("' + sheet.href + '");');
          continue;
        }
        chunks.push(await inlineFonts(text, sheet.href || document.baseURI));
      }
      window.__fmPanelCaptureCss = chunks.join("\\n");
      return window.__fmPanelCaptureCss;
    };
`;

/**
 * Markup of the docked panel, plus the page CSS with font files inlined so
 * the hidden document does not need to fetch them. Cached on the live page:
 * a capture asks for dark and then light, and the CSS does not change
 * between the two.
 */
export function panelSnapshotScript(panelId: string): string {
  const id = JSON.stringify(panelId);
  return `(() => {
    const panelId = ${id};
    const el = document.querySelector('[data-side-panel="' + CSS.escape(panelId) + '"]');
    if (!el) return null;
    const box = el.getBoundingClientRect();
    const clone = el.cloneNode(true);
    // A page that waits out of sight to take the shown one's place is no part of the picture.
    clone.querySelectorAll("iframe[data-frame-waits]").forEach((node) => node.remove());
    // A framed panel draws in its own process: each of its frames is read
    // separately and set back in place of this marker.
    const frames = [];
    const live = [...el.querySelectorAll("iframe:not([data-frame-waits])")];
    clone.querySelectorAll("iframe").forEach((node, i) => {
      const source = live[i];
      const src = source ? source.src : "";
      const at = src.indexOf("://");
      const end = at < 0 ? -1 : src.indexOf("/", at + 3);
      if (!source || end < 0) {
        node.remove();
        return;
      }
      const rect = source.getBoundingClientRect();
      const marker = document.createElement("div");
      marker.setAttribute("data-capture-frame", String(frames.length));
      frames.push({
        prefix: src.slice(0, end + 1),
        width: rect.width,
        height: rect.height,
        auto: source.style.height !== "100%",
      });
      node.replaceWith(marker);
    });
    clone.querySelectorAll("script, object, embed, link, meta").forEach((node) => node.remove());
    const html = clone.outerHTML;
${CSS_COLLECTOR}
    const colorTheme = document.body.getAttribute(${JSON.stringify(COLOR_THEME_ATTRIBUTE)});
    const sheet = document.getElementById(${JSON.stringify(COLOR_THEME_SHEET.id)});
    const colorSheet = sheet ? { rule: sheet.textContent || "", base: sheet.getAttribute(${JSON.stringify(COLOR_THEME_SHEET.base)}) } : null;
    const root = document.documentElement;
    const place = {
      rail: el.closest("[data-panel-draft]") ? "right" : (el.closest("[data-rail]")?.getAttribute("data-rail") ?? null),
      barsTakeRoom: root.hasAttribute(${JSON.stringify(BARS_TAKE_ROOM_ATTRIBUTE)}),
      dir: root.getAttribute("dir"),
    };
    return collectCss().then((css) => ({ html, css, width: box.width, height: box.height, frames, colorTheme, colorSheet, place }));
  })()`;
}
