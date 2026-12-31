/** The part of an Octokit client the patience installs on: its request hooks. */
export type HookedClient = {
  hook: {
    wrap(
      name: "request",
      wrapper: (
        request: (options: Record<string, unknown>) => Promise<unknown>,
        options: Record<string, unknown> & { method: string; url: string },
      ) => Promise<unknown>,
    ): void;
  };
};
/** Make `github.paginate` read a run's jobs in shorter pages when GitHub answers a page of them with a server error. */
export declare function readJobsInShorterPages(
  github: HookedClient,
  options?: { log?: (line: string) => void },
): void;
/** Make every read the client sends wait out GitHub not answering; a write is sent once. */
export declare function waitOutGitHub(
  github: HookedClient,
  waiting?: {
    patience?: { pauseMs: number; patienceMs: number };
    pause?: (ms: number) => Promise<void>;
    now?: () => number;
    log?: (line: string) => void;
  },
): void;
/** Main's sort's patience: 30 seconds between tries, for up to 10 minutes a read. */
export declare const SORT_PATIENCE: { pauseMs: number; patienceMs: number };
