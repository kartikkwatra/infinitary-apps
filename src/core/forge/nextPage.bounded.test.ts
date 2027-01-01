import { expect, it } from "vitest";
import { type ApiProject, nextPagePath, parseApiRequest } from "./api";

/**
 * Bounded check of INF-8685's two rules for GitHub's next page
 * (docs/forge.md, "The gateway"):
 *
 * 1. A next page that continues a read of the task's own project's listing
 *    is handed back on the project's own /repos/{owner}/{repo} path, for the
 *    same listing and query GitHub's link named, so an unsafe data reader,
 *    which reads only its own project, can read it.
 * 2. A next page that continues any other read - another repository, the
 *    account, a path by repository id, another listing, or a task with no project -
 *    is handed back as GitHub's link named it, so no page of another
 *    repository is ever spelled as the project's.
 *
 * Every case: each read the answer came from (11, and none), each next link
 * GitHub could give (20), for a task with the project and one without.
 */

const BASE = "https://api.github.com";
const PROJECT: ApiProject = { owner: "Octo", name: "Meter" };
/** The GitHub repository id, as its links name it. */
const NUMBER = 1296269;

/** The listings an outside intake round pages, each with a query GitHub's link keeps. */
const LISTINGS = [
  ["issues", "state=open&sort=created&direction=asc&per_page=100&page=2"],
  ["pulls", "state=open&per_page=100&page=2"],
  ["issues/comments", "sort=created&direction=asc&per_page=100&page=2"],
  ["issues/11/comments", "page=2"],
  ["actions/workflows/check-file-flag.yml/runs", "created=%3E%3D2026-12-01&per_page=100&page=2"],
] as const;

/** Where a read went, and whether it read the project's own listing, written from the path. */
type From = { path: string | undefined; ownListing: string | null };
const FROM: From[] = [
  { path: "/repos/Octo/Meter/issues?state=open&per_page=100", ownListing: "issues" },
  { path: "/repos/octo/meter/issues", ownListing: "issues" },
  { path: "/repos/Octo/Meter/pulls?state=open", ownListing: "pulls" },
  { path: "/repos/Octo/Meter/issues/comments?since=2026-12-01", ownListing: "issues/comments" },
  { path: "/repos/Octo/Meter/issues/11/comments", ownListing: "issues/11/comments" },
  {
    path: "/repos/Octo/Meter/actions/workflows/check-file-flag.yml/runs",
    ownListing: "actions/workflows/check-file-flag.yml/runs",
  },
  { path: "/repos/acme/site/issues", ownListing: null },
  { path: "/repos/Octo/Meter-fork/issues", ownListing: null },
  { path: `/repositories/${NUMBER}/issues?page=2`, ownListing: null },
  { path: "/user/repos", ownListing: null },
  { path: "/search/issues?q=meter", ownListing: null },
  { path: undefined, ownListing: null },
];

/**
 * A next link GitHub could give: where it points, the path the gateway hands
 * back as given (null when it is off the API or not a read), and, for a page
 * by the repository id, the listing and the same page on the
 * project's own path.
 */
type Link = {
  header: string | null;
  given: string | null;
  /** The same page on the project's path, when the project is known. */
  givenWithProject?: string;
  byNumber?: { listing: string; own: string };
};
const next = (target: string) =>
  `<${target}>; rel="next", <${BASE}/repositories/${NUMBER}/issues?page=9>; rel="last"`;
const LINKS: Link[] = [
  ...LISTINGS.map(([listing, query]) => ({
    header: next(`${BASE}/repositories/${NUMBER}/${listing}?${query}`),
    given: `/repositories/${NUMBER}/${listing}?${query}`,
    byNumber: { listing, own: `/repos/Octo/Meter/${listing}?${query}` },
  })),
  ...LISTINGS.map(([listing, query]) => ({
    header: next(`${BASE}/repos/octo/meter/${listing}?${query}`),
    given: `/repos/octo/meter/${listing}?${query}`,
    givenWithProject: `/repos/Octo/Meter/${listing}?${query}`,
  })),
  ...LISTINGS.map(([listing, query]) => ({
    header: next(`${BASE}/repos/acme/site/${listing}?${query}`),
    given: `/repos/acme/site/${listing}?${query}`,
  })),
  { header: next(`${BASE}/repositories/${NUMBER}`), given: `/repositories/${NUMBER}` },
  { header: next(`https://evil.example/repositories/${NUMBER}/issues?page=2`), given: null },
  { header: next(`${BASE}/graphql?page=2`), given: null },
  { header: `<${BASE}/repositories/${NUMBER}/issues?page=9>; rel="last"`, given: null },
  { header: null, given: null },
];

/** The answer the rules give, from where the read went and what the link names. */
function expected(from: From, link: Link, project: ApiProject | null): string | null {
  if (link.given === null) return null;
  if (project !== null && link.byNumber && from.ownListing === link.byNumber.listing)
    return link.byNumber.own;
  if (project !== null && link.givenWithProject) return link.givenWithProject;
  return link.given;
}

it("hands back a next page on the project's own path only when it continues the project's own listing", () => {
  let cases = 0;
  for (const project of [PROJECT, null]) {
    for (const from of FROM) {
      for (const link of LINKS) {
        const got = nextPagePath(link.header, BASE, project, from.path);
        const label = `${project ? "project" : "no project"}, from ${from.path}, link ${link.header}`;
        expect(got, label).toBe(expected(from, link, project));
        // Rule 1's reason: the reader's next read routes the page as its own.
        if (project && from.ownListing !== null && from.ownListing === link.byNumber?.listing)
          expect(parseApiRequest("GET", got ?? "", project).own, label).toBe(true);
        cases++;
      }
    }
  }
  expect(cases).toBe(2 * 12 * 20);
});
