/**
 * Whether an address can belong to someone who could be credited: not the
 * app's own (`infinitary@localhost`), with a dot after the `@`, not under a
 * name reserved for examples, tests or a local network (RFC 2606, RFC 6761,
 * RFC 6762), such as the stand-in names a test or an unset git writes, and
 * not a known AI model's or bot's (`MODEL_ADDRESSES`), since the captain
 * chose that a batch's commit credits people, never a model.
 */
export function creditable(email: string): boolean {
  const address = email.toLowerCase();
  const at = address.lastIndexOf("@");
  const domain = address.slice(at + 1);
  if (at < 1 || !domain.includes(".")) return false;
  if (RESERVED_DOMAINS.includes(domain)) return false;
  if (MODEL_ADDRESSES.includes(address)) return false;
  // GitHub's address for an app's bot account, such as `github-actions[bot]`, and for Copilot.
  const local = address.slice(0, at);
  if (
    domain === "users.noreply.github.com" &&
    (local.endsWith("[bot]") || /^(\d+\+)?copilot$/.test(local))
  )
    return false;
  return !RESERVED_ENDINGS.some((ending) => domain.endsWith(ending));
}

/** The addresses AI coding tools write in a commit's `Co-authored-by` line or as its author. */
const MODEL_ADDRESSES: readonly string[] = ["noreply@anthropic.com", "cursoragent@cursor.com"];

const RESERVED_DOMAINS: readonly string[] = ["example.com", "example.net", "example.org"];
const RESERVED_ENDINGS: readonly string[] = [
  ".example",
  ".invalid",
  ".local",
  ".localhost",
  ".test",
];
