import type { LiveValidation, ValidationReview } from "@shared/liveValidation";
import type { ReviewFinding } from "@shared/rigor";

/**
 * The once name of the fix handoff one findings verdict sent its builder,
 * named by when that verdict was recorded so each verdict's handoff is told
 * apart at one version (`repeatedFixes`).
 */
export function fixOnce(reviewId: string, head: string, revision: number, at: number): string {
  return `review-fix:${reviewId}:${head}:${revision}:${at}`;
}

/** The findings a review hands the builder as fixes: auto-fix, above info. */
export function fixFindings(findings: readonly ReviewFinding[] | undefined): ReviewFinding[] {
  return (findings ?? []).filter(
    (finding) => finding.action === "auto-fix" && finding.severity !== "info",
  );
}

const fixIds = (review: Pick<ValidationReview, "findings">) =>
  fixFindings(review.findings).map((finding) => finding.id);

/**
 * The auto-fix finding ids of a reviewer's new typed review that already
 * went to the builder as fixes at the version this review reads (#2120):
 * the same commit, evidence revision and validation state, since the
 * captain's last answer or reply under the reviewer's own card, except one
 * about a permission the reviewer asked for itself. A sent fix counts only
 * when its verdict's fix handoff was queued (`sent`), so a verdict whose
 * fixes never left, such as one the reviewer handed the first mate, keeps
 * its ids free (docs/delivery-rigor.md, "The review", step 5).
 */
export function repeatedFixes(input: {
  validation: LiveValidation | undefined;
  reviewer: string;
  head: string;
  revision: number;
  stateRevision: number;
  review: Pick<ValidationReview, "findings">;
  /** When the captain last answered or replied under the reviewer's own card, its own permissions aside, if ever. */
  answeredAt: number | undefined;
  sent(once: string): boolean;
}): string[] {
  const asked = fixIds(input.review);
  if (!asked.length || !input.validation) return [];
  const sent = new Set(
    input.validation.reviews
      .filter(
        (entry) =>
          entry.reviewer === input.reviewer &&
          entry.head === input.head &&
          entry.revision === input.revision &&
          (entry.stateRevision ?? 0) === input.stateRevision &&
          entry.at > (input.answeredAt ?? Number.NEGATIVE_INFINITY) &&
          input.sent(fixOnce(input.reviewer, entry.head, entry.revision, entry.at)),
      )
      .flatMap(fixIds),
  );
  return [...new Set(asked.filter((id) => sent.has(id)))];
}
