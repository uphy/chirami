// @vitest-environment jsdom
import { GFM, parser } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { renderInlineMarkdown } from "./inlineMarkdown";
import { urlOfNode } from "./linkDestination";

const markdown = parser.configure(GFM);

/** What the first URL in `source` stands for. */
function url(source: string): string | null {
  let found: string | null = null;
  markdown.parse(source).iterate({
    enter: (node) => {
      if (node.name === "URL") found ??= urlOfNode(node.node, source.slice(node.from, node.to));
    },
  });
  return found;
}

describe("urlOfNode", () => {
  it.each([
    // Escapes and character references, as in CommonMark.
    ["[x](/a\\*b)", "/a*b"],
    ["[x](/a\\b)", "/a%5Cb"],
    ["[x](/a\\&amp;b)", "/a&amp;b"],
    ["[x](/&auml;&#228;&#xE4;)", "/%C3%A4%C3%A4%C3%A4"],
    ["[x](/&#0;)", "/%EF%BF%BD"],
    ["[x](/&#x110000;)", "/%EF%BF%BD"],
    ["[x](/?a=1&copy=2)", "/?a=1&copy=2"],
    ["[x](/?a&notit;b)", "/?a&notit;b"],
    ["[x](/?a&nosuch;b)", "/?a&nosuch;b"],
    ["[x](/a&semi;b)", "/a;b"],
    ["[x](<>)", ""],
    // The other places that hold a destination.
    ["![x](<a b.png>)", "a%20b.png"],
    ["[x]: <https://example.com/a b> 'title'", "https://example.com/a%20b"],
    // Autolinks have no escapes, bare URLs no references either.
    ["<https://example.com/a\\*b&amp;c>", "https://example.com/a%5C*b&c"],
    ["https://example.com/?a=1&amp;b=2", "https://example.com/?a=1&amp;b=2"],
    ["<me@example.com>", "me@example.com"],
    // Encoding.
    ["[x](<https://example.com/100% %zz %41>)", "https://example.com/100%25%20%25zz%20%41"],
    ["[x](https://example.com/?a[]=1|2)", "https://example.com/?a%5B%5D=1%7C2"],
    ["[x](https://example.com/a#b#c%20d)", "https://example.com/a#b%23c%20d"],
    ["[x](https://日本.example/資料)", "https://日本.example/%E8%B3%87%E6%96%99"],
    ["[x](http://[::1]:80/a)", "http://[::1]:80/a"],
    ["[x](/😀\ud83d)", "/%F0%9F%98%80%EF%BF%BD"],
  ])("reads %j", (source, expected) => {
    expect(url(source)).toBe(expected);
  });
});

describe("a link in a table cell", () => {
  const link = (cell: string) => (renderInlineMarkdown(cell).querySelector("a"));

  it("has the URL without the angle brackets", () => {
    expect(link("[x](<https://example.com/a b>)")?.getAttribute("href")).toBe("https://example.com/a%20b");
  });

  it("shows a bare URL as it is written", () => {
    expect(link("https://example.com/資料")?.textContent).toBe("https://example.com/資料");
  });
});
