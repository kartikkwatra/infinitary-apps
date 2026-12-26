/**
 * Checks an outside intake draft against the closed rules in
 * docs/outside-intake.md and scripts/triage-mark.mjs (INF-9438 part 2).
 *
 * docs/outside-intake.md stays the sole home of the crewmate line, the alpha
 * sentence and the thank-you templates; scripts/triage-mark.mjs stays the sole
 * home of the mark grammar and dispositions.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DISPOSITIONS, readMark } from "../triage-mark.mjs";

export const DEFAULT_PAGE_PATH = fileURLToPath(
  new URL("../../docs/outside-intake.md", import.meta.url),
);
export const DEFAULT_REPO = "infinitary-labs/infinitary-apps";
export const DEFAULT_DOCS_ORIGIN = "https://docs.getinfinitary.com";

const MARK_COMMENT_RE = /<!--\s*infinitary-triage\b[^>]*-->/g;
const GIT_DESCRIBE_RE = /-\d+-g[0-9a-f]{7,}$/i;
const RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * Extracts a markdown blockquote starting immediately after `marker` inside
 * `sectionText`, returning its non-empty paragraphs joined by `\n\n`.
 */
function extractBlockquoteAfter(sectionText, marker) {
  const idx = sectionText.indexOf(marker);
  if (idx < 0) throw new Error(`Missing marker in outside-intake.md: ${marker}`);
  const lines = sectionText.slice(idx + marker.length).split(/\r?\n/);
  const quoted = [];
  let started = false;
  for (const line of lines) {
    if (line.startsWith(">")) {
      started = true;
      quoted.push(line.replace(/^>\s?/, ""));
    } else if (started) {
      break;
    }
  }
  if (quoted.length === 0) throw new Error(`Missing blockquote after: ${marker}`);
  return quoted
    .join("\n")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * Reads the crewmate line, alpha sentence and thank-you templates directly from
 * docs/outside-intake.md so the page remains their single home.
 */
export function readMethodTemplates(pagePath = DEFAULT_PAGE_PATH) {
  // The posting job asks once for each item it reads, and the page does not change under a process.
  if (pagePath === DEFAULT_PAGE_PATH) return (defaultTemplates ??= templatesFrom(pagePath));
  return templatesFrom(pagePath);
}

let defaultTemplates;

function templatesFrom(pagePath) {
  const markdown = readFileSync(pagePath, "utf8");
  const sectionIdx = markdown.indexOf("### The thank-you send task");
  if (sectionIdx < 0) throw new Error("docs/outside-intake.md has no '### The thank-you send task' section");
  const section = markdown.slice(sectionIdx);

  const issueBlock = extractBlockquoteAfter(section, "For an issue:");
  const pullBlock = extractBlockquoteAfter(section, "For a merged pull request from outside the maintainers:");
  if (issueBlock.length < 3 || pullBlock.length < 3) {
    throw new Error("Unexpected thank-you template blockquote shape in docs/outside-intake.md");
  }

  const crewmateLine = issueBlock[0];
  const issueTemplate = issueBlock[1];
  const pullTemplate = pullBlock[1];
  const releasedMark = issueBlock[2].replace(/^`|`$/g, "");

  const alphaMatch = issueTemplate.match(/\[\s*(That is an alpha release[^\]]+)\]/);
  if (!alphaMatch) {
    throw new Error("Could not read alpha sentence from issue thank-you template");
  }
  const alphaSentence = alphaMatch[1].trim();

  const reproMatch = issueTemplate.match(/\[(The maintainer's crew reproduced it on version\.)\]/);
  if (!reproMatch) {
    throw new Error("Could not read reproduced sentence from issue thank-you template");
  }

  return {
    crewmateLine,
    alphaSentence,
    issueTemplate,
    pullTemplate,
    releasedMark,
  };
}

/** Renders the expected thank-you body paragraph from the page's template. */
export function renderThankYouBody({
  templates,
  itemKind,
  author,
  release,
  releaseUrl,
  reproducedOn,
  prerelease,
}) {
  const raw = itemKind === "pull" ? templates.pullTemplate : templates.issueTemplate;
  let body = raw
    .replace("@author", `@${author}`)
    .replace("[release](release page)", `[${release}](${releaseUrl})`);

  if (itemKind === "issue") {
    body = body.replace(
      /\[The maintainer's crew reproduced it on version\.\]/,
      reproducedOn ? `The maintainer's crew reproduced it on ${reproducedOn}.` : "",
    );
  }
  body = body.replace(
    /\[\s*That is an alpha release[^\]]+\]/,
    prerelease ? ` ${templates.alphaSentence}` : "",
  );
  return body.replace(/ {2,}/g, " ").trim();
}

/** Strips fenced code blocks and inline code spans so code examples do not trip prose checks. */
function stripCode(text) {
  return text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]+`/g, " ");
}

function readStrategyText({ strategyFile, strategyRef = "main", cwd = process.cwd() }) {
  if (strategyFile) {
    return readFileSync(strategyFile, "utf8").replace(/\r\n/g, "\n");
  }
  try {
    return execFileSync("git", ["show", `${strategyRef}:STRATEGY.md`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).replace(/\r\n/g, "\n");
  } catch (error) {
    throw new Error(
      `Could not read STRATEGY.md from ${strategyRef}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function isAllowedUrl(rawUrl, repo, docsOrigin) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const repoPrefix = `https://github.com/${repo}`;
  const docsBase = docsOrigin.replace(/\/+$/, "");
  const href = parsed.href;
  const matchesPrefix = (prefix) =>
    href === prefix ||
    href.startsWith(`${prefix}/`) ||
    href.startsWith(`${prefix}?`) ||
    href.startsWith(`${prefix}#`);
  return matchesPrefix(repoPrefix) || matchesPrefix(docsBase);
}

/** Extracts URLs from markdown links and bare https?/http links. */
function extractUrls(text) {
  const urls = [];
  // Markdown links [label](url) first, then strip them so bare-URL scan does not double-count.
  const withoutMdLinks = text.replace(/!?\[[^\]]*\]\(([^)\s]+)\)/g, (_, url) => {
    urls.push(url);
    return " ";
  });
  for (const match of withoutMdLinks.matchAll(/https?:\/\/[^\s<>()]+/g)) {
    const cleaned = match[0].replace(/[.,;:!?'"`]+$/, "");
    urls.push(cleaned);
  }
  return urls;
}

/** Extracts @mentions outside code spans and email addresses. */
function extractMentions(text) {
  const cleaned = stripCode(text);
  const mentions = [];
  for (const match of cleaned.matchAll(/(^|[^A-Za-z0-9._+-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\b/g)) {
    mentions.push(match[2]);
  }
  return mentions;
}

/** Collects quotes in paragraphs referencing STRATEGY.md (and any immediately following blockquote). */
function extractStrategyQuotes(draft, explicitQuotes = []) {
  const quotes = [...explicitQuotes];
  const paragraphs = draft.replace(/\r\n/g, "\n").split(/\n{2,}/);
  for (let i = 0; i < paragraphs.length; i++) {
    const para = paragraphs[i];
    if (!/\bSTRATEGY\.md\b/.test(para)) continue;
    for (const m of para.matchAll(/"([^"\n]{8,})"/g)) quotes.push(m[1]);
    for (const m of para.matchAll(/“([^”\n]{8,})”/g)) quotes.push(m[1]);
    // Also check an immediately following markdown blockquote paragraph.
    const next = paragraphs[i + 1];
    if (next && next.split("\n").every((line) => line.trim().startsWith(">"))) {
      for (const line of next.split("\n")) {
        const text = line.replace(/^\s*>\s?/, "").trim();
        if (text.length >= 8) quotes.push(text);
      }
    }
  }
  return quotes;
}

/**
 * Checks a draft against all closed rules. Returns `{ ok, disposition, problems }`.
 */
export function checkDraft({
  draft,
  author,
  itemKind,
  noMark = false,
  prerelease,
  thankYou = false,
  release,
  releaseUrl,
  reproducedOn,
  allowAnswerParagraph = false,
  repo = DEFAULT_REPO,
  docsOrigin = DEFAULT_DOCS_ORIGIN,
  pagePath = DEFAULT_PAGE_PATH,
  strategyRef = "main",
  strategyFile,
  strategyQuotes = [],
  cwd = process.cwd(),
}) {
  const problems = [];
  const templates = readMethodTemplates(pagePath);
  const normalized = String(draft ?? "").replace(/\r\n/g, "\n").trim();

  if (!normalized) {
    return {
      ok: false,
      disposition: null,
      problems: [{ check: "empty", message: "Draft is empty." }],
    };
  }

  // 1. Crewmate line at start
  const firstLine = normalized.split("\n")[0].trim();
  if (firstLine !== templates.crewmateLine) {
    problems.push({
      check: "crewmate-line",
      message: `Draft must open with the crewmate line: ${templates.crewmateLine}`,
    });
  }

  // 2. Triage mark
  const markMatches = [...normalized.matchAll(MARK_COMMENT_RE)];
  const disposition = readMark(normalized);
  if (noMark) {
    if (markMatches.length > 0 || disposition !== null) {
      problems.push({
        check: "triage-mark",
        message: "Unmarked first reply must not carry a triage mark.",
      });
    }
  } else {
    if (!disposition) {
      problems.push({
        check: "triage-mark",
        message: `Draft must end with a valid triage mark (${Object.keys(DISPOSITIONS).join(", ")}).`,
      });
    } else {
      if (markMatches.length > 1) {
        problems.push({
          check: "triage-mark",
          message: "Draft must carry at most one triage mark.",
        });
      }
      const lines = normalized.split("\n");
      const lastNonEmpty = [...lines].reverse().find((l) => l.trim().length > 0)?.trim() ?? "";
      if (readMark(lastNonEmpty) !== disposition || lastNonEmpty.replace(MARK_COMMENT_RE, "").trim() !== "") {
        problems.push({
          check: "triage-mark",
          message: "Triage mark must sit alone on the final non-empty line.",
        });
      }
      const rule = DISPOSITIONS[disposition];
      if (itemKind && rule.only && rule.only !== itemKind) {
        problems.push({
          check: "triage-mark",
          message: `Disposition "${disposition}" applies only to a ${rule.only}, not a ${itemKind}.`,
        });
      }
      if (thankYou && disposition !== "released") {
        problems.push({
          check: "triage-mark",
          message: `Thank-you reply must carry disposition=released, got ${disposition}.`,
        });
      }
    }
  }

  // 3. Alpha sentence
  const effectivePrerelease = prerelease ?? (thankYou ? false : undefined);
  const hasAlphaSentence = normalized.includes(templates.alphaSentence);
  if (effectivePrerelease === true && !hasAlphaSentence) {
    problems.push({
      check: "alpha-sentence",
      message: `Release is a pre-release; draft must include: ${templates.alphaSentence}`,
    });
  } else if (effectivePrerelease === false && hasAlphaSentence) {
    problems.push({
      check: "alpha-sentence",
      message: "Release is not a pre-release; draft must omit the alpha sentence.",
    });
  }

  // 4. Mentions of author only
  const mentions = extractMentions(normalized);
  const expectedAuthor = author ? String(author).replace(/^@/, "").toLowerCase() : null;
  for (const login of mentions) {
    if (!expectedAuthor || login.toLowerCase() !== expectedAuthor) {
      problems.push({
        check: "mentions",
        message: expectedAuthor
          ? `Mention @${login} is not the item author @${expectedAuthor}.`
          : `Unexpected mention @${login} with no item author specified.`,
      });
    }
  }

  // 5. Links to project's own pages only
  for (const url of extractUrls(normalized)) {
    if (!isAllowedUrl(url, repo, docsOrigin)) {
      problems.push({
        check: "links",
        message: `Link is outside this project's GitHub pages and docs site: ${url}`,
      });
    }
  }

  // 6. No image or HTML (other than the single valid triage mark comment)
  const withoutValidMark =
    disposition && markMatches.length === 1
      ? normalized.replace(MARK_COMMENT_RE, "")
      : normalized;
  const proseWithoutCode = stripCode(withoutValidMark);
  if (/!\[[^\]]*\]\([^)]*\)|!\[[^\]]*\]\[[^\]]*\]/.test(proseWithoutCode)) {
    problems.push({
      check: "no-image-or-html",
      message: "Draft must not contain images.",
    });
  }
  if (/<!--/.test(proseWithoutCode)) {
    problems.push({
      check: "no-image-or-html",
      message: "Draft must not contain HTML comments other than the triage mark.",
    });
  }
  if (/<\/?[A-Za-z][^>]*>/.test(proseWithoutCode)) {
    problems.push({
      check: "no-image-or-html",
      message: "Draft must not contain HTML tags.",
    });
  }

  // 7. Thank-you word-for-word template check
  if (thankYou) {
    if (!itemKind || (itemKind !== "issue" && itemKind !== "pull")) {
      problems.push({
        check: "thank-you-template",
        message: "Thank-you check requires --item-kind issue or pull.",
      });
    } else if (!author || !release || !releaseUrl) {
      problems.push({
        check: "thank-you-template",
        message: "Thank-you check requires --author, --release and --release-url.",
      });
    } else {
      if (reproducedOn) {
        if (itemKind !== "issue") {
          problems.push({
            check: "thank-you-template",
            message: "A pull request thank-you must not include the reproduced sentence.",
          });
        } else if (GIT_DESCRIBE_RE.test(reproducedOn) || !RELEASE_TAG_RE.test(reproducedOn)) {
          problems.push({
            check: "thank-you-template",
            message: `Reproduced version "${reproducedOn}" is not a published release tag.`,
          });
        }
      }
      const expectedBody = renderThankYouBody({
        templates,
        itemKind,
        author: String(author).replace(/^@/, ""),
        release,
        releaseUrl,
        reproducedOn,
        prerelease: Boolean(effectivePrerelease),
      });
      const paragraphs = normalized
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);
      const expectedExact = [templates.crewmateLine, expectedBody, templates.releasedMark];
      const matchesExact =
        paragraphs.length === 3 &&
        paragraphs[0] === expectedExact[0] &&
        paragraphs[1] === expectedExact[1] &&
        paragraphs[2] === expectedExact[2];
      const matchesWithOneAnswer =
        allowAnswerParagraph &&
        paragraphs.length === 4 &&
        paragraphs[0] === expectedExact[0] &&
        paragraphs[1] === expectedExact[1] &&
        paragraphs[3] === expectedExact[2];
      if (!matchesExact && !matchesWithOneAnswer) {
        problems.push({
          check: "thank-you-template",
          message: allowAnswerParagraph
            ? `Thank-you draft does not match the template (with at most one answer paragraph). Expected body: ${expectedBody}`
            : `Thank-you draft does not match the template word for word. Expected body: ${expectedBody}`,
        });
      }
    }
  }

  // 8. Quoted STRATEGY.md lines present verbatim on main
  const quotes = extractStrategyQuotes(normalized, strategyQuotes);
  if (quotes.length > 0) {
    let strategyText;
    try {
      strategyText = readStrategyText({ strategyFile, strategyRef, cwd });
    } catch (error) {
      problems.push({
        check: "strategy-quote",
        message: error instanceof Error ? error.message : String(error),
      });
      strategyText = null;
    }
    if (strategyText !== null) {
      for (const quote of quotes) {
        if (!strategyText.includes(quote)) {
          problems.push({
            check: "strategy-quote",
            message: `Quoted STRATEGY.md line is not present verbatim on ${strategyFile ?? strategyRef}: "${quote}"`,
          });
        }
      }
    }
  }

  return {
    ok: problems.length === 0,
    disposition,
    problems,
  };
}

function readStdin() {
  return readFileSync(0, "utf8");
}

function main() {
  const { values } = parseArgs({
    options: {
      file: { type: "string" },
      author: { type: "string" },
      "item-kind": { type: "string" },
      "no-mark": { type: "boolean", default: false },
      prerelease: { type: "string" },
      "thank-you": { type: "boolean", default: false },
      release: { type: "string" },
      "release-url": { type: "string" },
      "reproduced-on": { type: "string" },
      "allow-answer-paragraph": { type: "boolean", default: false },
      repo: { type: "string", default: DEFAULT_REPO },
      "docs-origin": { type: "string", default: DEFAULT_DOCS_ORIGIN },
      page: { type: "string", default: DEFAULT_PAGE_PATH },
      "strategy-ref": { type: "string", default: "main" },
      "strategy-file": { type: "string" },
      "strategy-quote": { type: "string", multiple: true },
      cwd: { type: "string", default: process.cwd() },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(
      [
        "Usage: node scripts/intake/draft-check.mjs [--file PATH] --author LOGIN [--item-kind issue|pull]",
        "       [--no-mark] [--prerelease true|false] [--thank-you --release TAG --release-url URL [--reproduced-on TAG] [--allow-answer-paragraph]]",
        "Reads the draft from --file or stdin and prints JSON { ok, disposition, problems }. Exits 1 when any check fails.",
      ].join("\n"),
    );
    return;
  }

  let prerelease;
  if (values.prerelease === "true") prerelease = true;
  else if (values.prerelease === "false") prerelease = false;
  else if (values.prerelease !== undefined) {
    console.log(JSON.stringify({ ok: false, disposition: null, problems: [{ check: "args", message: "--prerelease must be true or false." }] }, null, 2));
    process.exitCode = 1;
    return;
  }

  const draft = values.file ? readFileSync(values.file, "utf8") : readStdin();
  const result = checkDraft({
    draft,
    author: values.author,
    itemKind: values["item-kind"],
    noMark: values["no-mark"],
    prerelease,
    thankYou: values["thank-you"],
    release: values.release,
    releaseUrl: values["release-url"],
    reproducedOn: values["reproduced-on"],
    allowAnswerParagraph: values["allow-answer-paragraph"],
    repo: values.repo,
    docsOrigin: values["docs-origin"],
    pagePath: values.page,
    strategyRef: values["strategy-ref"],
    strategyFile: values["strategy-file"],
    strategyQuotes: values["strategy-quote"] ?? [],
    cwd: values.cwd,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
