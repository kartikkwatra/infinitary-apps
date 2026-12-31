/**
 * What git started by the app says, through the shipped helper
 * (`resources/git-credential-infinitary`), when it would ask for a password
 * at a host the app signs in to: no window opens (`hostEnv`), so these words
 * name the way that passes. Printed in crew shells and git's own output, and
 * read back by `forgeAuthRequired`, `plainProblem` and the readers that
 * keep one line of a failed git command (`refusalLine`).
 */

// i18n-exempt: printed by git in a crewmate's shell and in git's own errors, in English
const ADDRESS_REFUSED = "Infinitary does not sign in at this address.";
// i18n-exempt: printed by git in a crewmate's shell and in git's own errors, in English
const SIGNED_OUT = "Infinitary has no sign-in for ";

/** The host is signed in to, and git's address for it is one the route does not take. */
export function addressRefusal(host: string): string {
  // i18n-exempt: printed by git in a crewmate's shell and in git's own errors, in English
  return `${ADDRESS_REFUSED} Use https://${host}/OWNER/REPO, in lower case and with no user name, and remove any insteadOf rule in the git settings that changes it.`;
}

/** The host has no sign-in in the app on this computer. */
export function signedOutRefusal(host: string): string {
  // i18n-exempt: printed by git in a crewmate's shell and in git's own errors, in English
  return `${SIGNED_OUT}${host} on this computer. Sign in to it in Infinitary, under Settings, Integrations.`;
}

/** Whether a failed git command was refused for its address, which no sign-in would mend. */
export function refusedForAddress(words: string): boolean {
  return words.includes(ADDRESS_REFUSED);
}

/** The host whose plain address passes, from the words of `addressRefusal`. */
export function addressRefusalHost(words: string): string | undefined {
  if (!refusedForAddress(words)) return undefined;
  return /\bUse https:\/\/([^\s/]+)\/OWNER\/REPO\b/.exec(words)?.[1];
}

/** Whether a failed git command was refused because the app has no sign-in for its host. */
export function refusedSignedOut(words: string): boolean {
  return words.includes(SIGNED_OUT);
}

/**
 * The refusal among a failed git command's lines. Git's own `fatal:` line
 * follows it and names neither the cause nor the way that passes, so a reader
 * that keeps one line keeps this one.
 */
export function refusalLine(lines: readonly string[]): string | undefined {
  return lines.find((line) => line.startsWith(ADDRESS_REFUSED) || line.startsWith(SIGNED_OUT));
}
