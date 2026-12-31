/**
 * What the HOST adds to a read on a plugin's behalf, from the plugin's
 * manifest - never from the subscriber, whose args are strict: the views a
 * plugin may query (`capabilities.sql`, or a personal manifest's `sql`), and
 * `panel`, which every frame but the app's own carries (`FrameSubscriptions`),
 * so its feed and task record name each Claude account without its sign-in
 * email (`panelReadSchema`). A read that takes no grant ignores it.
 */
export type ReadGrant = {
  sql?: readonly string[];
  panel?: true;
};

/**
 * What a frame may subscribe to and the grant the host adds, from the reads
 * and views a panel's manifest or a crewmate's card declared: declaring a
 * view is what lets it name the `sql` read, which runs under those views.
 * One shaping for every frame that declares them.
 */
export function frameReads(
  reads: readonly string[],
  views: readonly string[],
): { reads: string[]; grant: ReadGrant } {
  return { reads: [...reads, ...(views.length ? ["sql"] : [])], grant: { sql: [...views] } };
}
