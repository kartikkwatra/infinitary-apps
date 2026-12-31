import * as m from "./i18n/messages.generated.ts";

/** The approval card's words for a run in a task's own environment (docs/secrets.md, "In a task's environment"). */
export const SECRET_INSIDE_WORDS = {
  get label() {
    return m.secretsApprovalInside();
  },
  /** The environment by its app's name, or by its provider, whose computers the secrets then reach. */
  of(
    {
      name,
      guest,
      provider,
    }: { name: string; guest?: true | undefined; provider?: string | undefined },
    /** More than one secret goes in. */
    many: boolean,
  ): string {
    if (provider === undefined)
      return guest
        ? m.secretsApprovalInsideGuest({ name })
        : m.secretsApprovalInsideLocal({ name });
    return many
      ? m.secretsApprovalInsideCloudMany({ provider })
      : m.secretsApprovalInsideCloudOne({ provider });
  },
} as const;
