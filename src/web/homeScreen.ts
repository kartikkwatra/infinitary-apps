import { tellOpening } from "@shared/browserOpening";
import { BROWSER_LINK_PATH } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import { inOpeningLanguage } from "./openingScreen";

/** Whether the page runs from a Home Screen or as an app of its own, where no link can open it. */
export function onHomeScreen(): boolean {
  return (
    matchMedia("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

/** The one-use code in a link Control from a web browser made, or null for any other words. */
export function codeOfLink(pasted: string): string | null {
  try {
    const link = new URL(pasted.trim());
    const code = link.hash.slice(1);
    return link.pathname === BROWSER_LINK_PATH && /^[A-Za-z0-9_-]{43}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

/**
 * Asks for a link to pair with (docs/browser-door.md, "On an iPhone or
 * iPad"): a page on a Home Screen keeps its own storage, apart from Safari's,
 * so it holds no key until it pairs there. Settles once a link is pasted.
 */
export function askForLink(problem?: () => string): Promise<string> {
  return new Promise((done) => {
    const form = inOpeningLanguage(() => linkForm(done, problem?.()));
    tellOpening({ t: "asks", form });
  });
}

/** The form itself, dressed by the opening screen's own styles (`src/core/connection/openingPage.ts`). */
function linkForm(done: (code: string) => void, problem = ""): HTMLFormElement {
  const form = document.createElement("form");
  const label = document.createElement("label");
  label.append(m.devicesBrowserPageHomeScreen());
  const field = document.createElement("input");
  field.type = "url";
  field.required = true;
  field.autocomplete = "off";
  field.dir = "ltr";
  label.append(field);
  const said = document.createElement("div");
  said.setAttribute("role", "alert");
  const say = (words: string) => {
    said.textContent = words;
    said.hidden = words === "";
  };
  say(problem);
  const unread = m.devicesBrowserPageLinkUnread();
  const pair = document.createElement("button");
  pair.type = "submit";
  pair.textContent = m.devicesBrowserPagePair();
  form.append(label, said, pair);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = codeOfLink(field.value);
    if (code) done(code);
    else say(unread);
  });
  return form;
}
