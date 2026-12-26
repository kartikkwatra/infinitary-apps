/**
 * GitHub's API as the registry's scripts use it (docs/public-ci.md, "The registry"): the intake
 * shadow's reader, with its retries (../intake/shadow/github.mjs), and the writes. A 404 is an
 * answer the scripts act on.
 */

import { apiHeaders, apiUrl, gitHubReader } from "../intake/shadow/github.mjs";

export class GitHubError extends Error {
  constructor(method, path, status) {
    super(`GitHub answered ${status} to ${method} ${path.split("?")[0]}`);
    this.status = status;
  }
}

/** A client bound to one repository and token. `fetchImpl` stands in for `fetch` in tests. */
export function gitHub({ repository, token, fetchImpl = fetch }) {
  const reader = gitHubReader({ repository, token, fetchImpl });
  return {
    repository,
    get: (path) => reader.read(path),
    /** Null where GitHub has nothing at `path`. */
    async find(path) {
      try {
        return await reader.read(path);
      } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
    },
    /** Every page of a list. */
    all: (path) => reader.readAll(path, { maxPages: 100 }),
    /** A write, sent once: sending it again is not known to be safe. */
    async send(method, path, body) {
      const url = apiUrl(repository, path);
      const response = await fetchImpl(url, { method, headers: apiHeaders(token), body: JSON.stringify(body) });
      if (!response.ok) throw new GitHubError(method, new URL(url).pathname, response.status);
      const text = await response.text();
      return text ? JSON.parse(text) : null;
    },
  };
}

/** The text of one file at `ref`, with its blob's id, or null where the version holds no such file. */
export async function fileAt(gh, path, ref) {
  const file = await gh.find(`/{repo}/contents/${path}?ref=${encodeURIComponent(ref)}`);
  return file && { sha: file.sha, text: Buffer.from(file.content, "base64").toString("utf8") };
}
