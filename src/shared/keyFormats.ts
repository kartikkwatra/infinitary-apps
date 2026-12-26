/**
 * Key formats a service issues, each recognizable by its own prefix or
 * frame: the one owner the diagnostics redaction (`observe/redact.ts`), a
 * signed-in task browser (docs/task-browser.md, "A signed-in page"), a
 * shared card's private details (docs/card-links.md, "The Share panel") and
 * the details hidden on screen (docs/private-details.md) read. An explicit list, never
 * a completeness claim: a key in a format not here is not found, and adding
 * a format is a decision of its own each time (docs/secrets.md).
 *
 * Each pattern is global, for `String.replace`; never call `test` on one,
 * which keeps its place between calls.
 */
export const KEY_FORMATS = {
  anthropic: /\bsk-ant-[A-Za-z0-9_-]+/g,
  openai: /\bsk-[A-Za-z0-9_-]{10,}/g,
  xai: /\bxai-[A-Za-z0-9_-]+/g,
  // GitHub's sign-in shapes: the app's own OAuth sign-in (gho_), a user's
  // app sign-in (ghu_), a server's (ghs_), a refresh (ghr_), a personal one.
  github: /\bgh[opusr]_[A-Za-z0-9]+/g,
  githubPat: /\bgithub_pat_[A-Za-z0-9_]+/g,
  gitlab: /\bglpat-[A-Za-z0-9_-]+/g,
  // An Atlassian API token, Bitbucket's sign-in.
  atlassian: /\bATATT[A-Za-z0-9_=-]+/g,
  // The type is optional: PKCS #8, which cloud consoles and openssl genpkey write, names none.
  privateKey: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  awsKeyId: /\bAKIA[0-9A-Z]{16}\b/g,
  slack: /\bxox[abprs]-[A-Za-z0-9-]+/g,
  // Google's OAuth client secret, which a person may bring to the Google
  // integration (docs/secrets.md).
  googleClientSecret: /\bGOCSPX-[A-Za-z0-9_-]+/g,
  // A Google API key is always AIza and 35 more characters; the exact length
  // keeps a word that only starts with AIza readable.
  googleApiKey: /\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
} as const;
