import * as m from "./i18n/messages.generated.ts";
import { type KeyboardCommand, searchWords } from "./keyboardCommandShape.ts";

/** What the window shows and holds back: the project pill, and focus mode beside it. */
export const FOCUS_COMMANDS = {
  // The top bar's project pill (docs/project-focus.md): its row opens with
  // focus on the pills, and focus leaves by name.
  "project-focus.open": {
    get label() {
      return m.commandProjectFocusOpen();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "p", meta: true, shift: true }],
    get searchWords() {
      return searchWords(m.commandProjectFocusOpenWords());
    },
  },
  "project-focus.clear": {
    get label() {
      return m.commandProjectFocusClear();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandProjectFocusClearWords());
    },
  },
  "focus-mode.toggle": {
    get label() {
      return m.commandFocusModeToggle();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "d", meta: true, shift: true }],
    get searchWords() {
      return searchWords(m.commandFocusModeToggleWords());
    },
  },
} as const satisfies Record<string, KeyboardCommand>;
