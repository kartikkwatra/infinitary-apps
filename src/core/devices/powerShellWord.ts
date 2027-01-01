/**
 * A PowerShell word: single quotes, each quote inside doubled. PowerShell
 * also reads the typographic single quotes as quotes, so those are doubled
 * too, and nothing inside is expanded.
 */
export function powerShellWord(text: string): string {
  return `'${text.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&")}'`;
}
