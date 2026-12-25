export const READINGS: string[];
export function checkDigest(
  answer: unknown,
  batch: number[],
  // biome-ignore lint/suspicious/noExplicitAny: a digest item is the schema's own JSON.
): { items: any[]; unread: { number: number | null; reason: string }[] };
