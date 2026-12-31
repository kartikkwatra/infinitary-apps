import type { ShareRequest, ShareStart } from "@shared/listingShare";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { GithubGatewayService } from "../orchestrator/githubGateway";
import type { Ticker } from "../orchestrator/ticker";
import type { PersonalExtensions } from "../personal/personalExtensions";
import type { TaskService } from "../tasks/taskService";
import { NewVersionOffers } from "./newVersionOffers";
import type { ShareHost } from "./shareCommand";
import { SharedCopies, type SharedCopiesParts } from "./sharedCopies";
import { SharedCopyStore } from "./sharedCopyStore";
import { type ShareParts, startShare } from "./shareFromApp";
import { homeShareHost } from "./shareHost";

/** The public list as the plugins hold it: as last read, or asked for again. */
type Listed = Pick<SharedCopiesParts, "held" | "facts"> & {
  view: (fresh: boolean) => Promise<unknown>;
};

const READ_EVERY_MS = 60 * 60 * 1000;

type HostParts = Omit<Parameters<typeof homeShareHost>[0], "isTaskKey" | "now">;

/**
 * What sharing reads of the home, with which listing each of the captain's
 * items is linked to and which copy is ahead (docs/listing-share.md, "Linked
 * copies"), told of each share sent and known to each share drafted. The
 * public list is held by the plugins, which start later, so a read before
 * `start` has none yet.
 */
export function homeSharedCopies({
  db,
  tasks,
  personal,
  ticker,
  crew,
  ...parts
}: HostParts & {
  db: ConstructorParameters<typeof SharedCopyStore>[0];
  githubGateway: Pick<GithubGatewayService, "shareSent" | "bringIn">;
  tasks: SharedCopiesParts["tasks"] &
    ShareParts["tasks"] &
    Pick<TaskService, "byKey" | "onChange" | "eventsOfKinds">;
  personal: Pick<PersonalExtensions, "changeOwn">;
  ticker: Pick<Ticker, "now" | "register">;
  /** Built after this, and asked only once the home runs. */
  crew: () => Pick<CrewSupervisor, "cards" | "intake">;
}): {
  shareHost: ShareHost;
  sharedCopies: SharedCopies;
  newVersions: NewVersionOffers;
  /** The press of Share, from Settings or a card. */
  startShare: (item: ShareRequest) => Promise<ShareStart>;
  start: (listings: Listed) => void;
} {
  const { paths, runbooks, githubGateway } = parts;
  const shareHost = homeShareHost({
    ...parts,
    isTaskKey: (words) => tasks.byKey(words) !== undefined,
    now: ticker.now,
  });
  let listed: Listed = {
    held: async () => null,
    facts: async () => ({ adds: null, of: () => ({}) }),
    view: async () => undefined,
  };
  const sharedCopies = new SharedCopies({
    store: new SharedCopyStore(db, () => void newVersions.refresh()),
    workspaceDir: paths.personalWorkspaceDir,
    scratchDir: paths.personalCacheDir,
    items: shareHost.items,
    login: shareHost.login,
    github: shareHost.github,
    held: () => listed.held(),
    facts: () => listed.facts(),
    tasks,
    changeOwn: ({ kind, id }, write) =>
      personal.changeOwn(kind === "panel" ? id : undefined, write),
    now: ticker.now,
  });
  const newVersions = new NewVersionOffers({
    ahead: () => sharedCopies.ahead(),
    tasks,
    relist: () => listed.view(true),
    redraw: () => crew().cards.scheduleBroadcast(),
  });
  tasks.onChange((change) => newVersions.heard(change));
  githubGateway.shareSent = (share, at) => sharedCopies.sent(share, at);
  githubGateway.bringIn = (bring, published) => sharedCopies.bringIn(bring, published);
  shareHost.copies = sharedCopies;
  shareHost.listed = () => listed.held();
  const read = () =>
    sharedCopies
      .refreshDaily()
      .catch((error: unknown) => console.warn("[infinitary] shared copies were not read:", error))
      .then(() => newVersions.refresh());
  return {
    shareHost,
    sharedCopies,
    newVersions,
    startShare: (item) =>
      startShare(item, {
        items: shareHost.items,
        runbooks,
        tasks,
        intake: crew().intake,
        linkedShare: (own) => sharedCopies.linkedShare(own),
        cardTitle: (id) => crew().cards.get(id)?.title,
      }),
    start: (listings) => {
      listed = listings;
      void sharedCopies
        .fill()
        .catch((error: unknown) =>
          console.warn("[infinitary] shared copies were not linked:", error),
        )
        .then(read);
      // Hourly, so a computer that slept reads within the hour; each shared copy is asked about once a day.
      ticker.register("shared-copies", READ_EVERY_MS, read);
    },
  };
}
