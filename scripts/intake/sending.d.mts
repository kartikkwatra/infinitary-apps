export const GITHUB_SENDS: boolean;
export const LOCAL_AFTER: number;
export const POST_MARGIN: number;
export function localFrom(iso: string): number;
export function postsUntil(iso: string): number;
export function windowOf(since: string | null, sends?: boolean): string | null;
