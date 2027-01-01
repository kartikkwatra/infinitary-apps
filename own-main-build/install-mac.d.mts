export function checksumFor(text: string, name: string): string | null;
export function bundleOf(program: string): string | null;
export function targetsOn(facts: {
  applications: string;
  home: string;
  exists: (path: string) => boolean;
  writable: (path: string) => boolean;
  agentProgram: string | null;
}): { primary: string; fallback: string | null; also: string[] };
