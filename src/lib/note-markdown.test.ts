import { describe, it, expect } from "vitest";
import { noteToHtml, noteToText, parseInline, parseNote } from "./note-markdown";

const html = (s: string) => noteToHtml(s).replace(/ style="[^"]*"/g, "");

describe("parseInline leaves ordinary writing alone", () => {
  it.each([
    "3 * 4 * 5 = 60", "2*3*4", "snake_case_name", "a lone * star", "5** rating **",
    "10mg.Take with food", "e.g. this", "see notes.txt", "mail me@example.com", "half_ open _half",
  ])("%s", (s) => expect(parseInline(s)).toEqual([{ t: "text", v: s }]));
});

describe("inline formatting", () => {
  it("handles both italic markers, and bold around italic", () => {
    expect(html("_a_ and *b*")).toBe("<p><em>a</em> and <em>b</em></p>");
    expect(html("**a *b* c**")).toBe("<p><strong>a <em>b</em> c</strong></p>");
    expect(html("***both***")).toBe("<p><strong><em>both</em></strong></p>");
  });
  it("links URLs, www hosts and common bare domains", () => {
    expect(html("crystalprism.io.")).toBe('<p><a href="https://crystalprism.io">crystalprism.io</a>.</p>');
    expect(html("www.example.org")).toContain('href="https://www.example.org"');
    expect(html("https://x.com/_a_/b")).toBe('<p><a href="https://x.com/_a_/b">https://x.com/_a_/b</a></p>');
  });
  it("keeps parentheses inside a link address", () => {
    expect(html("[Foo](https://en.wikipedia.org/wiki/Foo_(bar))"))
      .toBe('<p><a href="https://en.wikipedia.org/wiki/Foo_(bar)">Foo</a></p>');
  });
  it("never nests a link in a link", () => {
    expect(html("[https://a.com](https://b.com)")).toBe('<p><a href="https://b.com">https://a.com</a></p>');
  });
});

describe("blocks", () => {
  it("nests lists by indentation", () => {
    expect(html("- a\n  - b\n  - c\n- d"))
      .toBe("<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>");
  });
  it("keeps the first number of a list", () => {
    expect(html("3. c\n4. d")).toBe('<ol start="3"><li>c</li><li>d</li></ol>');
  });
  it("keeps an indented line with its list item", () => {
    expect(html("- a\n  more\n- b")).toBe("<ul><li>a<br>more</li><li>b</li></ul>");
  });
  it("splits a bullet list from a numbered one", () => {
    expect(parseNote("- a\n1. b")).toHaveLength(2);
  });
  it("handles Windows line endings and empty text", () => {
    expect(html("- a\r\n- b")).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(parseNote("  \n ")).toEqual([]);
  });
});

describe("noteToHtml", () => {
  it("escapes HTML and refuses unsafe links", () => {
    expect(html('<img src=x onerror="y">')).toBe("<p>&lt;img src=x onerror=&quot;y&quot;&gt;</p>");
    expect(html("[x](javascript:alert(1))")).toBe("<p>[x](javascript:alert(1))</p>");
    expect(html('[x](https://a.com/"onclick=1)')).toContain('href="https://a.com/&quot;onclick=1"');
  });
});

describe("mentions", () => {
  it("shows the name and never makes a link of the id", () => {
    expect(parseInline("hi @[Sam Lee](u1)")[1]).toEqual({ t: "mention", v: "@[Sam Lee](u1)", name: "Sam Lee", id: "u1" });
    expect(noteToText("hi @[Sam Lee](u1)")).toBe("hi @Sam Lee");
    expect(html("@[<b>](u1)")).toBe("<p>@&lt;b&gt;</p>");
  });
});

describe("noteToText", () => {
  it("drops the marks and keeps the words", () => {
    expect(noteToText("# Plan\n**Bold** [site](https://a.com)\n- one\n  - two"))
      .toBe("Plan\nBold site\n- one\n  - two");
  });
});

// The regexes are quadratic at worst, about 20 ms of CPU here. The input is kept small so a
// loaded machine stays far under the limit, while exponential backtracking would still blow it.
it("stays fast on hostile input", () => {
  const start = performance.now();
  for (const c of ["[", "*", "**a ", "_a ", "(", "`"]) parseNote(c.repeat(1000));
  expect(performance.now() - start).toBeLessThan(2000);
});
