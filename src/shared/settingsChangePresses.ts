import type { PressClass } from "./changePresses";
import type { ViewInvokeChannel } from "./ipc";

/** Drawn over the view its section saves, by the one writer of saved views (src/renderer/src/settings/settingSave.ts). */
// i18n-exempt: the name of what a press is drawn over, for the table's check, never shown
const SAVED_VIEW = { shows: "at-press", over: "saved view" } as const;
const working = (why: string) => ({ shows: "working", why }) as const;
const nothing = (why: string) => ({ shows: "nothing", why }) as const;

// i18n-exempt: a reason the table's check and its readers read, never shown
const SIGN_IN = working(
  "The service's own page and the first mate's computer say how a sign-in ends",
);
// i18n-exempt: a reason the table's check and its readers read, never shown
const CHECKED_FIRST = working("The first mate's computer tries what was given before it keeps it");
// i18n-exempt: a reason the table's check and its readers read, never shown
const OTHER_COMPUTER = working("Another computer has to do it, and its row says how that goes");
// i18n-exempt: a reason the table's check and its readers read, never shown
const HOME_MOVES = working("The first mate's computer starts, stops or refuses a move of the home");
// i18n-exempt: a reason the table's check and its readers read, never shown
const HOME_ASKS = working("The first mate's computer reads or runs something to answer");
// i18n-exempt: a reason the table's check and its readers read, never shown
const NEEDS_CONFIRMING = working(
  "The computer the secrets live on may first ask for a confirmation",
);
// i18n-exempt: a reason the table's check and its readers read, never shown
const OLD_NAME = nothing("An older window's own name for a sign-in on a computer, still answered");
// i18n-exempt: a reason the table's check and its readers read, never shown
const APP_ITSELF = nothing("The app sends it by itself, at no press in the window");
// i18n-exempt: a reason the table's check and its readers read, never shown
const PHONE = nothing("Only a phone app sends it");
// i18n-exempt: a reason the table's check and its readers read, never shown
const CREW = nothing("Only the crew sends it, and the window hears the change like any other");
// i18n-exempt: a reason the table's check and its readers read, never shown
const NOTED = nothing("A note that something was seen, which no view shows");

/**
 * How the window shows each Settings change, sign-ins, devices, models,
 * secrets, upkeep, projects and automation included (./changePresses.ts). A
 * request whose press is drawn in one use and only its answer known in
 * another, such as an edited rule and a new one, is classed by the first.
 */
// i18n-exempt: reasons the table's check and its readers read, never shown
export const SETTINGS_CHANGE_PRESSES = {
  // Projects
  "inf:repos:configure": SAVED_VIEW,
  "inf:repos:remove": SAVED_VIEW,
  "inf:devices:runs-on": SAVED_VIEW,
  "inf:projects:rename": SAVED_VIEW,
  "inf:projects:tags": SAVED_VIEW,
  "inf:repos:setup": CHECKED_FIRST,
  "inf:repos:folder:set": CHECKED_FIRST,
  "inf:repos:move": HOME_ASKS,
  "inf:repos:apply-file-settings": HOME_ASKS,
  "inf:repos:batch-answer": HOME_ASKS,
  "inf:projects:suggest-tags": HOME_ASKS,
  "inf:projects:tag-check": HOME_ASKS,
  "inf:repos:batch-control": CREW,

  // Devices, and the home's move and copies
  "inf:devices:rename": SAVED_VIEW,
  "inf:devices:set-ability": SAVED_VIEW,
  "inf:devices:set-scheduler": SAVED_VIEW,
  "inf:devices:set-hours": SAVED_VIEW,
  "inf:devices:remove": SAVED_VIEW,
  "inf:devices:keep": SAVED_VIEW,
  "inf:devices:added-address:remove": HOME_ASKS,
  "inf:standby:name": SAVED_VIEW,
  "inf:devices:invite": HOME_ASKS,
  "inf:devices:stop": HOME_ASKS,
  "inf:devices:tailscale:set": HOME_ASKS,
  "inf:devices:tailscale:logout": HOME_ASKS,
  "inf:devices:add": OTHER_COMPUTER,
  "inf:devices:update": OTHER_COMPUTER,
  "inf:devices:carry-on": OTHER_COMPUTER,
  "inf:devices:update-later": OTHER_COMPUTER,
  "inf:devices:restart": OTHER_COMPUTER,
  "inf:devices:try-again": OTHER_COMPUTER,
  "inf:devices:fix-work": OTHER_COMPUTER,
  "inf:devices:update-app": OTHER_COMPUTER,
  "inf:devices:change-address": OTHER_COMPUTER,
  "inf:devices:address:set": OTHER_COMPUTER,
  "inf:devices:stop-command": OTHER_COMPUTER,
  "inf:home-move:start": HOME_MOVES,
  "inf:home-move:cancel": HOME_MOVES,
  "inf:home-move:start-here": HOME_MOVES,
  "inf:home-move:look-for-space": HOME_MOVES,
  "inf:standby:keep-secrets": NEEDS_CONFIRMING,
  "inf:standby:keep-home": HOME_MOVES,
  "inf:standby:other-home": APP_ITSELF,
  "inf:devices:push": PHONE,
  "inf:devices:fold": APP_ITSELF,
  "inf:devices:work-setup": APP_ITSELF,
  "inf:devices:app-follow": APP_ITSELF,
  "inf:devices:added-address:add": APP_ITSELF,
  "inf:view:answer": APP_ITSELF,
  "inf:browsers:remove": SAVED_VIEW,
  "inf:browsers:invite": HOME_ASKS,
  "inf:browsers:stop": HOME_ASKS,
  "inf:browsers:tailscale-certificate": HOME_ASKS,
  "inf:browsers:any-device": HOME_ASKS,
  "inf:browsers:push": HOME_ASKS,
  "inf:browsers:push-key": HOME_ASKS,
  "inf:browsers:frame-mount": APP_ITSELF,
  "inf:browsers:frame-unmount": APP_ITSELF,

  // Accounts and other sign-ins
  "inf:accounts:remove": SAVED_VIEW,
  "inf:accounts:rename": SAVED_VIEW,
  "inf:accounts:set-enabled": SAVED_VIEW,
  "inf:accounts:keep-going": SAVED_VIEW,
  "inf:accounts:budget": SAVED_VIEW,
  "inf:accounts:use-on": SAVED_VIEW,
  "inf:accounts:use-saved-resets": SAVED_VIEW,
  "inf:accounts:pin": SAVED_VIEW,
  "inf:accounts:try-again": SAVED_VIEW,
  "inf:accounts:allowance-reader": CHECKED_FIRST,
  "inf:accounts:allowance-reader-check": HOME_ASKS,
  "inf:accounts:use-saved-reset": HOME_ASKS,
  "inf:accounts:add": SIGN_IN,
  "inf:accounts:sign-in": SIGN_IN,
  "inf:auth:install-client": HOME_ASKS,
  "inf:auth:prompt-reply": SIGN_IN,
  "inf:auth:cancel": SIGN_IN,
  "inf:accounts:custom:connect": CHECKED_FIRST,
  "inf:accounts:custom:prepare": CHECKED_FIRST,
  "inf:accounts:custom:check": CHECKED_FIRST,
  "inf:accounts:custom:discover": CHECKED_FIRST,
  "inf:accounts:custom:save": CHECKED_FIRST,
  "inf:accounts:custom:recheck": CHECKED_FIRST,
  "inf:accounts:custom:file:set": CHECKED_FIRST,
  "inf:accounts:custom:cancel": nothing("The form it belongs to has already closed in the window"),
  "inf:devices:sign-in": OLD_NAME,
  "inf:devices:sign-in:answer": OLD_NAME,
  "inf:devices:sign-in:cancel": OLD_NAME,
  "inf:devices:sign-out": OLD_NAME,
  "inf:devices:forge-sign-in": OLD_NAME,
  "inf:devices:forge-sign-in-cli": OLD_NAME,
  "inf:devices:forge-sign-in-key": OLD_NAME,
  "inf:devices:forge-sign-in-browser": OLD_NAME,
  "inf:devices:forge-sign-out": OLD_NAME,
  "inf:devices:custom:connect": OLD_NAME,
  "inf:devices:custom:check": OLD_NAME,
  "inf:devices:custom:discover": OLD_NAME,
  "inf:devices:custom:cancel": OLD_NAME,
  "inf:devices:custom:save": OLD_NAME,
  "inf:devices:custom:recheck": OLD_NAME,
  "inf:forges:commit-identity": SAVED_VIEW,
  "inf:forges:sign-in": SIGN_IN,
  "inf:forges:sign-in-browser": SIGN_IN,
  "inf:forges:sign-in-key": SIGN_IN,
  "inf:forges:sign-in-cli": SIGN_IN,
  "inf:forges:cancel": SIGN_IN,
  "inf:forges:sign-out": SIGN_IN,
  "inf:quota:refresh": HOME_ASKS,
  "inf:quota:opened": NOTED,
  "inf:browser:sign-ins:automatic": SAVED_VIEW,
  "inf:browser:sign-ins:remove": SAVED_VIEW,
  "inf:browser:sign-ins:remove-all": working(
    "It signs out of websites the list does not hold too, so only its answer says it is done",
  ),
  "inf:browser:private-sites:add": SAVED_VIEW,
  "inf:browser:private-sites:remove": SAVED_VIEW,

  // Integrations
  "inf:integrations:configure": SAVED_VIEW,
  "inf:integrations:rule": SAVED_VIEW,
  "inf:integrations:group-rule": SAVED_VIEW,
  "inf:integrations:forget-place": SAVED_VIEW,
  "inf:integrations:remove": SAVED_VIEW,
  "inf:integrations:other-account": SAVED_VIEW,
  "inf:integrations:discord": SAVED_VIEW,
  "inf:integrations:cloud": SAVED_VIEW,
  "inf:integrations:check": HOME_ASKS,
  "inf:integrations:secret": CHECKED_FIRST,
  "inf:integrations:client": CHECKED_FIRST,
  "inf:integrations:forget-client": working(
    "Only the first mate's computer can remove the file and its secret, and it refuses while Secrets is locked",
  ),
  "inf:integrations:add": CHECKED_FIRST,
  "inf:integrations:inbox-link": HOME_ASKS,
  "inf:integrations:sign-in": SIGN_IN,
  "inf:integrations:sign-in-again": SIGN_IN,
  "inf:integrations:sign-in-page": SIGN_IN,
  "inf:integrations:sign-in-return": SIGN_IN,
  "inf:integrations:sign-in-cancel": nothing(
    "The window has already closed the wait it ends, and another sign-in can start",
  ),

  // Intelligence: the models, their choices and the services beside them
  "inf:settings:firstmate-account:set": SAVED_VIEW,
  "inf:settings:firstmate-model:set": SAVED_VIEW,
  "inf:settings:routing:set": SAVED_VIEW,
  "inf:settings:local-orchestrator:set": SAVED_VIEW,
  "inf:models:slots:set": SAVED_VIEW,
  "inf:models:speed:set": SAVED_VIEW,
  "inf:models:reasoning:set": SAVED_VIEW,
  "inf:models:reasoning:persistent:set": SAVED_VIEW,
  "inf:models:slots:reset": working(
    "Which models a fresh start lists is the first mate's computer's to say",
  ),
  "inf:models:check": HOME_ASKS,
  "inf:settings:decisions:set": SAVED_VIEW,
  "inf:decisions:key:set": CHECKED_FIRST,
  "inf:decisions:key:remove": SAVED_VIEW,
  "inf:decisions:use:set": SAVED_VIEW,
  "inf:settings:web-search:set": SAVED_VIEW,
  "inf:settings:web-search:remove": SAVED_VIEW,
  "inf:settings:web-search:add": CHECKED_FIRST,
  "inf:settings:image-generation:set": SAVED_VIEW,
  "inf:settings:focus-mode:set": SAVED_VIEW,
  "inf:settings:video-generation:set": SAVED_VIEW,
  "inf:settings:live-voice:set": SAVED_VIEW,
  "inf:settings:live-voice:style": SAVED_VIEW,
  "inf:live-voice:key:remove": SAVED_VIEW,
  "inf:live-voice:key:set": CHECKED_FIRST,
  "inf:live-voice:openai-key:remove": SAVED_VIEW,
  "inf:live-voice:openai-key:set": CHECKED_FIRST,
  "inf:live-voice:sample": HOME_ASKS,
  "inf:settings:cost-limit:set": SAVED_VIEW,
  "inf:settings:personal-resources:set": SAVED_VIEW,
  "inf:settings:summary-point:set": SAVED_VIEW,
  "inf:settings:usage-connection:remove": SAVED_VIEW,
  "inf:settings:usage-connection:save": CHECKED_FIRST,

  // General, and what is kept
  "inf:settings:notifications:set": SAVED_VIEW,
  "inf:settings:sharing:set": SAVED_VIEW,
  "inf:settings:sharing:ask": SAVED_VIEW,
  "inf:settings:sharing:viewed": NOTED,
  "inf:settings:sharing:phone": PHONE,
  "inf:settings:sharing:report": PHONE,
  "inf:home-login:set": SAVED_VIEW,
  "inf:home-update:channel": SAVED_VIEW,
  "inf:home-update:check": HOME_ASKS,
  "inf:home-update:install": HOME_ASKS,
  "inf:home-update:later": HOME_ASKS,
  "inf:retention:kept-files:set": SAVED_VIEW,
  "inf:retention:kept-files:remove": SAVED_VIEW,
  "inf:retention:set-aside:remove": SAVED_VIEW,
  "inf:retention:purge": HOME_ASKS,
  "inf:retention:delete-outside": HOME_ASKS,
  "inf:home-reset:start": nothing(
    "It is asked in the app's own dialog, outside the page, and the app restarts",
  ),
  "inf:settings:own-list:remove": nothing(
    "The look is this window's own copy, which it has already changed (src/renderer/src/app/appearance.ts)",
  ),
  "inf:settings:own-list:join": APP_ITSELF,
  "inf:settings:crew-grouping:set": CREW,
  "inf:admin-step:home": APP_ITSELF,
  "inf:star:opened": NOTED,
  "inf:app:first-run:crew-word": NOTED,

  // Runbooks, panels, hooks and what the crew may do
  "inf:settings:runbooks:set": SAVED_VIEW,
  "inf:settings:runbooks:remove": SAVED_VIEW,
  "inf:settings:runbooks:apply": HOME_ASKS,
  "inf:settings:runbooks:copy": CREW,
  "inf:settings:added:turn-on": SAVED_VIEW,
  "inf:settings:added:update": HOME_ASKS,
  "inf:settings:crew-actions:set": SAVED_VIEW,
  "inf:settings:hooks:change": SAVED_VIEW,
  "inf:settings:share": HOME_ASKS,
  "inf:settings:listings:add": HOME_ASKS,
  "inf:settings:listings:link": working(
    "Keep to myself and a match are answered with which copy is ahead, which takes both copies' files to say",
  ),
  "inf:settings:panels:set": SAVED_VIEW,
  "inf:settings:project-panels:set": SAVED_VIEW,
  "inf:settings:project-panels:apply": HOME_ASKS,
  "inf:settings:added-panels:remove": SAVED_VIEW,
  "inf:knowledge:direction:set": CREW,

  // Secrets
  "inf:secrets:action": NEEDS_CONFIRMING,
  "inf:secrets:entry": NEEDS_CONFIRMING,
  "inf:secrets:keep": NEEDS_CONFIRMING,
  "inf:secrets:bring": NEEDS_CONFIRMING,
  "inf:secrets:enroll": APP_ITSELF,
  "inf:secrets:enroll-confirm": APP_ITSELF,
  "inf:secrets:paired-copy": APP_ITSELF,
  "inf:secrets:decide": nothing("It is answered in the computer's own prompt, outside the page"),

  // Automation
  "inf:automation:save": SAVED_VIEW,
  "inf:automation:state": SAVED_VIEW,
  "inf:automation:pause-all": SAVED_VIEW,
  "inf:automation:delete": SAVED_VIEW,
  "inf:automation:kept-forget": SAVED_VIEW,
  "inf:automation:apply": HOME_ASKS,
  "inf:automation:notes-save": HOME_ASKS,
  "inf:automation:kept-check": HOME_ASKS,
  "inf:automation:kept-remove": HOME_ASKS,
} as const satisfies { [C in ViewInvokeChannel]?: PressClass<C> };
