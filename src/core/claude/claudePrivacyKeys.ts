/**
 * The environment switches with which a person turns off what Claude Code
 * sends home (docs/claude-client.md, "What a person turned off"): every
 * opt-out its data usage page names, with the older names it still reads.
 * The one it names that is a settings key alone, `skipWebFetchPreflight`,
 * goes with the client's flag settings (`claudeAccess.ts`).
 * Claude Code takes most of them as set whatever they say, "0" included, so
 * a value is carried as written and never read here.
 */
export const CLAUDE_PRIVACY_KEYS = [
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
  "DISABLE_TELEMETRY",
  "DO_NOT_TRACK",
  "DISABLE_ERROR_REPORTING",
  "CLAUDE_CODE_DISABLE_FEATURE_FLAGS",
  "DISABLE_GROWTHBOOK",
  "DISABLE_FEEDBACK_COMMAND",
  "DISABLE_BUG_COMMAND",
  "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY",
  "CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL",
] as const;
