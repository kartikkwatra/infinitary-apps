export declare const SIGNING_JOB: string;
/** The checked zip's artifact name, which holds the attempt that uploaded it. */
export declare const ZIP_ARTIFACT: RegExp;
/** Waits for the signing job's checked zip in run `runId` and answers its artifact id. */
export declare function findSignedZip(options: {
  github: unknown;
  repo: { owner: string; repo: string };
  runId: number;
  pauseMs?: number;
  pause?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}): Promise<number>;
/** The artifact id of the checked zip an attempt before `attempt` kept, or null when none is held. */
export declare function findKeptZip(options: {
  github: unknown;
  repo: { owner: string; repo: string };
  runId: number;
  attempt: number;
  log?: (line: string) => void;
}): Promise<number | null>;
