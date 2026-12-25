/**
 * GitHub's REST API for the intake shadow's steps with no model (docs/outside-intake.md, "On
 * GitHub, in shadow"). Every call is a read: the workflow's tokens hold no write, and this module
 * sends only GET.
 */

const API = "https://api.github.com";
/** Milliseconds before each retry of a read; their count is how many retries a read gets. */
const RETRY_PAUSES_MS = [1_000, 3_000];

/**
 * What a failed read's error may say of the network error behind it. Never its message: Node's error
 * for a header it refuses quotes the header, and the header holds the token.
 */
const networkCode = (error) => error?.cause?.code ?? error?.code ?? error?.name ?? "unknown";

/** A reader bound to one repository and token. `fetchImpl` stands in for `fetch` in tests. */
export function gitHubReader({ repository, token, fetchImpl = fetch }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "")) throw new Error(`Not a repository: ${repository}`);
  let calls = 0;
  const get = async (path) => {
    const url = path.startsWith("https://") ? path : `${API}${path.replace("{repo}", `repos/${repository}`)}`;
    if (!url.startsWith(`${API}/`)) throw new Error(`Refusing a read outside GitHub's API: ${url}`);
    const request = `GET ${new URL(url).pathname}`;
    // Sending again is safe only because every request here is a GET.
    for (let attempt = 0; ; attempt++) {
      let failure;
      calls++;
      try {
        const response = await fetchImpl(url, {
          method: "GET",
          headers: {
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
        });
        // The connection can also drop while the body arrives, so the body is read inside the try.
        if (response.ok) return { body: await response.json(), link: response.headers.get("link") ?? "" };
        failure = { retry: response.status >= 500, message: `GitHub answered ${response.status} to ${request}` };
      } catch (error) {
        failure = { retry: true, message: `The network failed ${request}: ${networkCode(error)}` };
      }
      if (!failure.retry || attempt >= RETRY_PAUSES_MS.length) throw new Error(failure.message);
      await new Promise((resolve) => setTimeout(resolve, RETRY_PAUSES_MS[attempt]));
    }
  };
  return {
    get calls() {
      return calls;
    },
    /** One answer's body. */
    async read(path) {
      return (await get(path)).body;
    },
    /**
     * Every page of a list, following GitHub's `next` links up to `maxPages`; a list answer wrapped
     * in an object, such as workflow runs, is unwrapped by `key`.
     */
    async readAll(path, { key, maxPages = 30 } = {}) {
      const rows = [];
      let next = path;
      for (let page = 0; next && page < maxPages; page++) {
        const { body, link } = await get(next);
        rows.push(...(key ? (body[key] ?? []) : body));
        next = link.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
      }
      return rows;
    },
  };
}
