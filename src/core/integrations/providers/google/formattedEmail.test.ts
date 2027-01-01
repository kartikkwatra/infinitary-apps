import { describe, expect, it } from "vitest";
import { formattedEmail } from "./formattedEmail";

/**
 * Issue #3301, the captain's choice on links: an email holding a website's
 * name goes out with the name as a hyperlink, its visible words exactly as
 * approved. That the HTML shows the approved words for any email is
 * draftCheck.test.ts's.
 */
describe("the HTML of an email that names a website", () => {
  const LINKS = [
    {
      name: "links a bare name and an address, without their sentence's marks",
      body: "It is on ada-park.com, or (https://en.wikipedia.org/wiki/Mail_(armour)).",
      html: 'It is on <a href="http://ada-park.com">ada-park.com</a>, or (<a href="https://en.wikipedia.org/wiki/Mail_(armour)">https://en.wikipedia.org/wiki/Mail_(armour)</a>).',
    },
    {
      name: "links a name with Chinese words right around it",
      body: "请看ada-park.com。照片在https://ada-park.com/oct，好吗",
      html: '请看<a href="http://ada-park.com">ada-park.com</a>。照片在<a href="https://ada-park.com/oct">https://ada-park.com/oct</a>，好吗',
    },
    {
      name: "links a name a Chinese word with a number follows at once",
      body: "ada-park.com的3张照片",
      html: '<a href="http://ada-park.com">ada-park.com</a>的3张照片',
    },
    {
      name: "keeps an underscore or an apostrophe of an address's own, and leaves out the marks written around one",
      body: "Join at https://meet.example.com/i/kq3_, see `https://ada-park.com/a`, _https://ada-park.com/b_ or https://en.wikipedia.org/wiki/Rubik's_Cube.",
      html: 'Join at <a href="https://meet.example.com/i/kq3_">https://meet.example.com/i/kq3_</a>, see `<a href="https://ada-park.com/a">https://ada-park.com/a</a>`, _<a href="https://ada-park.com/b">https://ada-park.com/b</a>_ or <a href="https://en.wikipedia.org/wiki/Rubik\'s_Cube">https://en.wikipedia.org/wiki/Rubik\'s_Cube</a>.',
    },
    {
      name: "leaves out the marks Arabic, Russian and German write right after an address",
      body: "الصور على https://ada-park.com/oct، وهل وصلت إلى https://ada-park.com/nov؟\n«Смотри https://ada-park.com/oct».\n„Siehe https://ada-park.com/oct“",
      html: 'الصور على <a href="https://ada-park.com/oct">https://ada-park.com/oct</a>، وهل وصلت إلى <a href="https://ada-park.com/nov">https://ada-park.com/nov</a>؟<br>«Смотри <a href="https://ada-park.com/oct">https://ada-park.com/oct</a>».<br>„Siehe <a href="https://ada-park.com/oct">https://ada-park.com/oct</a>“',
    },
    {
      name: "links no file's name, mailbox or sentence that follows a full stop at once",
      body: "README.md and build.sh are done.It took a day. Ask ada.park@example.com, not www.ada-park.com.",
      html: 'README.md and build.sh are done.It took a day. Ask ada.park@example.com, not <a href="http://www.ada-park.com">www.ada-park.com</a>.',
    },
    {
      name: "keeps lines, spaces and signs as they were written",
      body: '5 < 6 & "7"\r\n\n  ada-park.com/a?b=1&c=2',
      html: '5 &lt; 6 &amp; &quot;7&quot;<br><br>&nbsp; <a href="http://ada-park.com/a?b=1&amp;c=2">ada-park.com/a?b=1&amp;c=2</a>',
    },
  ];
  it.each(LINKS)("$name", ({ body, html }) => {
    expect(formattedEmail(body)).toBe(`<div dir="auto">${html}</div>`);
  });

  it("is not written for an email that names none", () => {
    expect(formattedEmail("Paid today.\n\nWrite to ada.park@example.com.")).toBeUndefined();
  });
});
