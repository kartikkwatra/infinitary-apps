import type { HostChromeFallback, HostEngineRefused, InstalledBrowser } from "@core/host";
import * as m from "@shared/i18n/messages.generated";

/**
 * Why a task browser did not open under the managed key
 * `disableBuiltInBrowserEngine` (docs/task-browser.md, "Installed browser
 * engines"), said as the organization's: to its crewmate in its tool
 * answer, and to the captain in the browser view.
 */

// i18n-exempt: product names, the same in every language
const NAMES: Record<InstalledBrowser, string> = {
  chrome: "Google Chrome",
  edge: "Microsoft Edge",
};

/** The installed browser a refusal names; Chrome when the computer tried none, as it tries Chrome first. */
const nameOf = (refused: HostEngineRefused): string => NAMES[refused.browser ?? "chrome"];

/**
 * What in an organization's own policy for its browsers keeps one from being
 * used, or nothing for a reason that is no policy's. Served only to a model.
 */
export function policyInTheWay(reason: HostChromeFallback, browser: string): string | undefined {
  switch (reason) {
    // i18n-exempt: the crewmate's tool answer, served only to a model
    case "debugging-off":
      return `the organization's own policy for ${browser} turns off the remote debugging this browser is driven through (RemoteDebuggingAllowed)`;
    // i18n-exempt: the crewmate's tool answer, served only to a model
    case "sign-in-off":
      return `the organization's own policy for ${browser} lets it answer no sign-in this browser's connection guard offers (BasicAuthOverHttpEnabled or AuthSchemes; allowing digest in AuthSchemes is enough)`;
    // i18n-exempt: the crewmate's tool answer, served only to a model
    case "guard-bypassed":
      return `${browser} sends its connections around this browser's connection guard, as when the organization's own policy sets its proxy (ProxySettings or ProxyMode)`;
    default:
      return undefined;
  }
}

/** The crewmate's tool answer, served only to a model. */
export function crewmateEngineRefusal(refused: HostEngineRefused): string {
  const browser = nameOf(refused);
  // i18n-exempt: the crewmate's tool answer, served only to a model
  const why =
    policyInTheWay(refused.reason, browser) ??
    {
      "not-installed": "the computer that runs this task has neither installed",
      "too-old": `${browser} on the computer that runs this task is too old to drive`,
      "would-not-start": `${browser} on the computer that runs this task did not start`,
      "extension-missing": `the extension ${refused.extension ?? ""} that the organization's policy installs in ${browser} did not start in time`,
    }[
      refused.reason as Exclude<
        HostChromeFallback,
        "debugging-off" | "sign-in-off" | "guard-bypassed"
      >
    ];
  // i18n-exempt: the crewmate's tool answer, served only to a model
  return `No browser opened: your organization lets this task's browser open only in an installed Chrome or Edge (its managed policy disableBuiltInBrowserEngine), and ${why}. Only the organization's administrator can change this; tell the captain if the task needs a browser.`;
}

/** The captain's words in the browser view. */
export function captainEngineRefusal(refused: HostEngineRefused): string {
  const browser = nameOf(refused);
  switch (refused.reason) {
    case "not-installed":
      return m.cardBrowserEngineNotInstalled();
    case "too-old":
      return m.cardBrowserEngineTooOld({ browser });
    case "would-not-start":
      return m.cardBrowserEngineWouldNotStart({ browser });
    case "debugging-off":
      return m.cardBrowserEngineDebuggingOff({ browser });
    case "sign-in-off":
      return m.cardBrowserEngineSignInOff({ browser });
    case "guard-bypassed":
      return m.cardBrowserEngineGuardBypassed({ browser });
    case "extension-missing":
      return m.cardBrowserEngineExtensionMissing({ browser, extension: refused.extension ?? "" });
  }
}
