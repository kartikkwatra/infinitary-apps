// The task browser's address field (docs/task-browser.md, "Typing an
// address"), from the captain's approved address bar: the host in mono with
// the rest quieter, what the crewmate did after it, read-only with its reason
// while the crewmate drives, and open to typing while the captain holds the page.

import { notSecureAddress, onTypedHttps } from "@shared/taskBrowser";
import { ElementType, parseDocument } from "htmlparser2";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { addressRest, TaskBrowserAddress } from "./TaskBrowserAddress";

type Node = {
  type: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: Node[];
};

function all(html: string, match: (node: Node) => boolean): Node[] {
  const found: Node[] = [];
  const walk = (node: Node) => {
    if (node.type === ElementType.Tag && match(node)) found.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(parseDocument(html) as unknown as Node);
  return found;
}
function textOf(node: Node | undefined): string {
  if (!node) return "";
  if (node.type === ElementType.Text) return node.data ?? "";
  return (node.children ?? []).map(textOf).join("");
}

const URL_SHOWN = "https://mail.example.com/inbox/42?view=all";

function field(props: {
  typable: boolean;
  readOnlyWhy?: string;
  did?: string;
  notSecure?: boolean;
}) {
  const html = renderToStaticMarkup(
    <TaskBrowserAddress
      taskId="t1"
      url={URL_SHOWN}
      site="mail.example.com"
      page={() => null}
      onRefusal={() => {}}
      {...props}
    />,
  );
  const wrapper = all(html, (node) => node.attribs?.["data-browser-address"] !== undefined)[0];
  const input = all(html, (node) => node.name === "input")[0];
  const site = all(html, (node) => node.attribs?.["data-browser-site"] !== undefined)[0];
  const did = all(html, (node) => node.attribs?.["data-browser-did"] !== undefined)[0];
  return { html, wrapper, input, site, did };
}

describe("the task browser's address field", () => {
  it("draws the host alone, then the rest of the address, then what the crewmate did", () => {
    const { site, did, wrapper } = field({ typable: false, did: "clicked Sign in" });
    expect(textOf(site)).toBe("mail.example.com");
    expect(textOf(wrapper)).toBe("mail.example.com/inbox/42?view=all\u2003clicked Sign in");
    expect(textOf(did)).toBe("\u2003clicked Sign in");
  });

  it("is read-only with its reason while the crewmate drives", () => {
    const { input, wrapper } = field({ typable: false, readOnlyWhy: "the crewmate is driving" });
    expect(wrapper?.attribs?.["data-browser-address-state"]).toBe("read-only");
    expect(input?.attribs).toHaveProperty("readonly");
    expect(input?.attribs?.["aria-label"]).toBe("Address");
    expect(input?.attribs?.["aria-description"]).toBe("the crewmate is driving");
    expect(input?.attribs?.value).toBe(URL_SHOWN);
  });

  // Review: what the crewmate did sits in a drawing screen readers skip, so the field says it too.
  it("tells a screen reader what the crewmate did, then why the field is read-only", () => {
    const { input } = field({
      typable: false,
      did: "clicked Sign in",
      readOnlyWhy: "the crewmate is driving",
    });
    expect(input?.attribs?.["aria-description"]).toBe("clicked Sign in. the crewmate is driving");
    expect(field({ typable: true })?.input?.attribs).not.toHaveProperty("aria-description");
  });

  it("takes typing while the captain holds the page", () => {
    const { input, wrapper } = field({ typable: true });
    expect(wrapper?.attribs?.["data-browser-address-state"]).toBe("yours");
    expect(input?.attribs).not.toHaveProperty("readonly");
    expect(input?.attribs?.value).toBe(URL_SHOWN);
  });

  it("draws nothing after the host for a site's root or an address that is not the web's", () => {
    expect(addressRest("https://example.com/")).toBe("");
    expect(addressRest("https://example.com/a/b?c=d#e")).toBe("/a/b?c=d#e");
    expect(addressRest("about:blank")).toBe("");
    expect(addressRest("not an address")).toBe("");
  });

  // The captain's approved Open over http (INF-8676, part 2): the field shows Not secure on such a site.
  it("says Not secure before the host on a website over plain http, and tells a screen reader", () => {
    const { wrapper, input } = field({ typable: true, notSecure: true });
    expect(textOf(wrapper)).toBe("Not securemail.example.com/inbox/42?view=all");
    expect(input?.attribs?.["aria-description"]).toBe("Not secure");
    expect(textOf(field({ typable: true }).wrapper)).not.toContain("Not secure");
  });

  it("calls plain http off the page's own computer not secure, and nothing else", () => {
    for (const url of [
      "http://neverssl.com/",
      "http://93.184.215.14/",
      "http://wiki.corp.example/",
    ])
      expect(notSecureAddress(url), url).toBe(true);
    for (const url of [
      "https://example.com/",
      "http://localhost:5173/",
      "http://app.localhost/",
      "http://127.0.0.1:8080/",
      "http://[::1]:3000/",
      "about:blank",
      "not an address",
    ])
      expect(notSecureAddress(url), url).toBe(false);
  });

  // Live proof of Open over http: a typed address's failed https load moved the page to that
  // site after the answer offering http, and the offer must stay for the page it was about.
  it("keeps a typed address's http offer while the page is on that site's https form, and no further", () => {
    for (const [typed, url] of [
      ["httpforever.com/?code=1", "https://httpforever.com/?code=1"],
      ["http://httpforever.com/", "https://httpforever.com/"],
      ["plain.example:54632/again", "https://plain.example:54632/again"],
    ] as [string, string][])
      expect(onTypedHttps(typed, url), `${typed} ${url}`).toBe(true);
    for (const [typed, url] of [
      ["httpforever.com", "http://127.0.0.1:5173/"],
      ["httpforever.com", "https://www.httpforever.com/"],
      ["not an address with spaces", "https://example.com/"],
      // Once Open over http loads the site, the offer has done its work.
      ["httpforever.com/?code=1", "http://httpforever.com/?code=1"],
    ] as [string, string][])
      expect(onTypedHttps(typed, url), `${typed} ${url}`).toBe(false);
  });
});
