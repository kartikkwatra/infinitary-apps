/**
 * Whether GitHub's side of intake posts, and the clock that keeps it and the local rounds apart
 * (docs/outside-intake.md, "On GitHub"). Both sides read this one file, so they always agree on who
 * owes an issue its first reply: GitHub until `POST_MARGIN` before the issue is `LOCAL_AFTER` old,
 * the local rounds from then on, and an issue with a hand-off label the local rounds at once.
 */

const MINUTE = 60_000;

/** Off, GitHub's side stores what it would post and writes nothing, and the local rounds list every owed item. */
export const GITHUB_SENDS = false;

/** How long GitHub alone has an issue that carries no hand-off label. */
export const LOCAL_AFTER = 6 * 60 * MINUTE;

/** GitHub stops this long before the local rounds start, longer than one post can take to land. */
export const POST_MARGIN = 15 * MINUTE;

/** When a local round may list an unlabeled issue owed an answer since `iso`, in milliseconds. */
export const localFrom = (iso) => Date.parse(iso) + LOCAL_AFTER;

/** The moment from which GitHub posts no first reply on an issue filed at `iso`, in milliseconds. */
export const postsUntil = (iso) => localFrom(iso) - POST_MARGIN;

/**
 * The start of either side's window, from when its previous one started. While GitHub's side posts,
 * an issue may stay unanswered for `LOCAL_AFTER` before the local rounds take it, so both look that
 * much further back: else an older issue's new comment would read as owed a later reply.
 */
export const windowOf = (since, sends = GITHUB_SENDS) => (since === null || !sends ? since : new Date(Date.parse(since) - LOCAL_AFTER).toISOString());
