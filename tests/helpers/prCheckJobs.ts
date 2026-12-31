import { REACH_PARTS_AT_ONCE } from "../../scripts/unit-repeats.ts";

/**
 * The branch check's jobs, in ci.yml's order: the three of INF-5577's review
 * and the browser tests beside them (INF-7808's velocity review, the
 * captain's pick "Run every browser test in its own job, beside the branch
 * check's other jobs").
 */
export const BRANCH_CHECK = ["code-checks", "reached-tests", "browser-tests", "build"];

/** Reader parts that do not wait for a count: 2–4 on a branch, 2–8 on a pull request. */
export const PARTS = "reached-tests-parts";
/** The branch check's own checkout of a pushed branch (ci.yml). */
export const BRANCH_CHECKOUT = "Check out the branch with main, the batches and the release tags";

/** The jobs a change starts on its own, in ci.yml's order: the branch check's and the parts that start at once. */
export const STARTED = ["code-checks", "reached-tests", "browser-tests", PARTS, "build"];

/** The reader parts a pull request starts beside part 1. */
export const AT_ONCE = Array.from({ length: REACH_PARTS_AT_ONCE - 1 }, (_, index) => index + 2);

/** Branch reader parts the journeys list selects. */
export const LATER = "reached-tests-later-parts";

/** Overflow reader parts that use the independent code-checks count. */
export const WIDE = "reached-tests-wide-parts";
