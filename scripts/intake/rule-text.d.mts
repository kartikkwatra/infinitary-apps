export type IntakeRule = "round" | "thank-yous";
export const PROMPTS: Record<IntakeRule, readonly string[]>;
export const RULES: readonly IntakeRule[];
export function ruleHash(lines: readonly string[]): string;
export function ruleText(rule?: IntakeRule): { text: string; hash: string };
export function pageWithQuotes(page: string): string;
export function pageDirections(page: string): Map<string, number>;
export function directionMismatches(page: string, carried: string): string[];
