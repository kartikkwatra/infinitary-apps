/** One `?` per value, for an SQL `IN (…)` list bound with them. */
export function placeholders(values: readonly unknown[]): string {
  return values.map(() => "?").join(", ");
}
