/**
 * Who counts as an outside account: not automation, and without write or admin permission on the
 * project. Intake's list (owed-items.mjs) and the stable release card's contributor row
 * (scripts/release-card.ts) share the bot test and the write permissions; intake's writer test also
 * requires an owner, member, collaborator or contributor association, while the card judges by permission alone.
 */

/** The collaborator permission answers that can write; GitHub's `permission` field folds maintain into write and triage into read. */
export const WRITES = new Set(["admin", "write"]);
const AUTOMATION = new Set(["dependabot", "renovate"]);

/** The login of an item or comment, as GitHub's API or a saved read names it. */
export const loginOf = (thing) => thing.user?.login ?? thing.author ?? "";

/** Whether an item or comment comes from a bot or a dependency updater. */
export const isAutomation = (thing) =>
  thing.user?.type === "Bot" || /\[bot\]$/.test(loginOf(thing)) || AUTOMATION.has(loginOf(thing));

/** Whether an item's author is an outside person, from GitHub's collaborator permission for that login. */
export const isOutside = (thing, permission) => !isAutomation(thing) && !WRITES.has(permission);
