// @vitest-environment jsdom
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { isPreformattedHtml, isSingleImageHtml } from "./pasteHtml";
import { isMarkdownText, normalizeListLines } from "./pasteText";
import { clipboardToMarkdown, htmlToMarkdown, smartPaste } from "./smartPaste";
import { parsed } from "./testState";

describe("htmlToMarkdown", () => {
  it("indents nested bullets with tabs and uses '- ' markers", () => {
    const html = "<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>";
    expect(htmlToMarkdown(html)).toBe("- a\n\t- b\n\t\t- c\n- d");
  });

  it("uses 'N. ' markers for ordered lists and honors the start attribute", () => {
    const html = '<ol start="3"><li>three</li><li>four</li></ol>';
    expect(htmlToMarkdown(html)).toBe("3. three\n4. four");
  });

  it("indents a list nested under an ordered item with a tab", () => {
    const html = "<ol><li>one<ul><li>sub</li></ul></li></ol>";
    expect(htmlToMarkdown(html)).toBe("1. one\n\t- sub");
  });

  it("keeps task list checkboxes", () => {
    const html =
      '<ul><li><input type="checkbox" checked>done</li><li><input type="checkbox">todo</li></ul>';
    expect(htmlToMarkdown(html)).toBe("- [x] done\n- [ ] todo");
  });

  it("indents multi-paragraph list item content with tabs", () => {
    const html = "<ul><li><p>first</p><p>second</p></li></ul>";
    expect(htmlToMarkdown(html)).toBe("- first\n\t\n\tsecond");
  });

  it("leaves space indentation inside code blocks untouched", () => {
    const html = "<ul><li>item<pre><code>def f():\n    return 1</code></pre></li></ul>";
    expect(htmlToMarkdown(html)).toBe("- item\n\t\n\t```\n\tdef f():\n\t    return 1\n\t```");
  });

  it("does not indent headings or paragraphs outside lists", () => {
    const html = "<h1>Title</h1><p>body</p>";
    expect(htmlToMarkdown(html)).toBe("# Title\n\nbody");
  });
});

describe("htmlToMarkdown underscore escaping", () => {
  it("leaves intraword underscores unescaped", () => {
    expect(htmlToMarkdown("<p>user_name calls max_count</p>")).toBe("user_name calls max_count");
  });

  it("treats a run of intraword underscores as one delimiter", () => {
    expect(htmlToMarkdown("<p>user__name</p>")).toBe("user__name");
  });

  it("counts non-ASCII letters as word characters", () => {
    expect(htmlToMarkdown("<p>見出し_本文</p>")).toBe("見出し_本文");
  });

  it("keeps the escape where the underscore could open emphasis", () => {
    expect(htmlToMarkdown("<p>_emphasis_ and __strong__</p>")).toBe(
      "\\_emphasis\\_ and \\_\\_strong\\_\\_",
    );
  });

  it("keeps the escape at a text node edge, where the neighbour is unknown", () => {
    // turndown's default emphasis delimiter is "_", hence the run that follows.
    expect(htmlToMarkdown("<p>lead_<em>tail</em></p>")).toBe("lead\\__tail_");
  });

  it("keeps the escape next to punctuation", () => {
    expect(htmlToMarkdown("<p>foo_(bar)</p>")).toBe("foo\\_(bar)");
  });

  it("still escapes a literal backslash that precedes an underscore", () => {
    expect(htmlToMarkdown("<p>a\\_b</p>")).toBe("a\\\\\\_b");
  });

  it("leaves other escapes alone", () => {
    expect(htmlToMarkdown("<p>2 * 3 [x] `code`</p>")).toBe("2 \\* 3 \\[x\\] \\`code\\`");
  });

  it("does not touch underscores inside code", () => {
    expect(htmlToMarkdown("<p><code>__init__</code></p>")).toBe("`__init__`");
  });
});

describe("htmlToMarkdown: pasted sources", () => {
  it("unwraps the Google Docs <b> wrapper and keeps lists tight", () => {
    const html =
      '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-abc"><p dir="ltr"><span style="font-weight:400;">Plain para</span></p>' +
      '<ul><li dir="ltr"><p dir="ltr"><span style="font-weight:400;">item one</span></p></li>' +
      '<li dir="ltr"><p dir="ltr"><span style="font-weight:700;">bold item</span></p></li></ul></b>';
    expect(htmlToMarkdown(html)).toBe("Plain para\n\n- item one\n- **bold item**");
  });

  it("turns Google Docs italic spans into emphasis", () => {
    expect(htmlToMarkdown('<p><span style="font-style: italic;">it</span></p>')).toBe("*it*");
  });

  it("converts <br> to a plain newline, emoji images to shortcodes, and text bullets to list items", () => {
    const html =
      '<span>line one</span><br><span>with <a href="https://x.com/a">link</a> </span>' +
      '<img alt=":tada:" src="https://a.slack-edge.com/tada.png"><br><span>• bullet a</span><br><span>• bullet b</span>';
    expect(htmlToMarkdown(html)).toBe(
      "line one\nwith [link](https://x.com/a) :tada:\n- bullet a\n- bullet b",
    );
  });

  it("keeps <br> inside table cells as a tag", () => {
    const html = "<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>x<br>y</td></tr></tbody></table>";
    expect(htmlToMarkdown(html)).toContain("x<br>y");
  });
});

describe("htmlToMarkdown: nested lists", () => {
  it("nests a list that follows its parent item (Google Docs, RTF)", () => {
    expect(htmlToMarkdown("<ul><li>a</li><ul><li>b</li><ul><li>c</li></ul></ul><li>d</li></ul>")).toBe("- a\n\t- b\n\t\t- c\n- d");
    expect(htmlToMarkdown("<ul><ul><li>a</li></ul><li>b</li></ul>")).toBe("- a\n- b");
  });

  it("writes no empty line between an item's paragraph and its nested list", () => {
    expect(htmlToMarkdown("<ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>")).toBe("- a\n\t- b");
    expect(htmlToMarkdown('<ul><li><p>a</p><ol start="3"><li>b</li></ol></li></ul>')).toBe("- a\n\t\n\t3. b");
  });

  it("nests the separate lists Slack writes for each level", () => {
    const list = (depth: number, text: string, tag = "ul") => `<${tag} data-indent="${depth}"><li>${text}</li></${tag}>`;
    expect(htmlToMarkdown(list(0, "a") + list(1, "b") + list(2, "c") + list(1, "d") + list(0, "e")))
      .toBe("- a\n\t- b\n\t\t- c\n\t- d\n- e");
    expect(htmlToMarkdown(list(0, "a", "ol") + list(1, "b") + list(0, "c", "ol"))).toBe("1. a\n\t- b\n2. c");
    expect(htmlToMarkdown(`${list(0, "a")}<p>text</p>${list(1, "b")}`)).toBe("- a\n\ntext\n\n- b");
  });

  it("turns a Google Docs checklist into task items", () => {
    const item = (checked: boolean, text: string) =>
      `<li role="checkbox" aria-checked="${checked}"><img src="data:image/png;base64,iVBORw0" alt=""><p><span>${text}</span></p></li>`;
    expect(htmlToMarkdown(`<ul>${item(false, "a")}${item(true, "b")}</ul>`)).toBe("- [ ] a\n- [x] b");
  });

  it("keeps checkboxes that arrive as literal text", () => {
    expect(htmlToMarkdown("<ul><li>[ ] a</li><li>[x] b</li></ul>")).toBe("- [ ] a\n- [x] b");
    expect(htmlToMarkdown("<ul><li><p>[\u00a0] <b>a</b></p></li><li>[x](y)</li></ul>")).toBe("- [ ] **a**\n- \\[x\\](y)");
  });
});

describe("clipboardToMarkdown: text that is Markdown already", () => {
  const plain = "## Steps\n- a\n  - b\n- **c**";

  it("takes the plain text when the HTML only has the same lines", () => {
    const html = "<div>## Steps</div><div>- a</div><div>&nbsp; - b</div><div>- **c**</div>";
    expect(clipboardToMarkdown(html, plain)).toBe(plain);
    expect(clipboardToMarkdown(html, plain.replace("  - b", "\u00a0 - b"))).toBe(plain);
    expect(clipboardToMarkdown('- <a href="https://example.com/">example.com</a><br>- b', "- example.com\n- b")).toBe("- example.com\n- b");
  });

  it("keeps links and formatted text of the HTML, without escaping the rest", () => {
    const html = '<div>Hi</div><div><br></div><div>- see <a href="https://example.com/a">doc</a></div><div>&nbsp; - [ ] <b>b</b></div>';
    expect(clipboardToMarkdown(html, "Hi\n\n- see doc\n  - [ ] b")).toBe("Hi\n\n- see [doc](https://example.com/a)\n  - [ ] **b**");
  });

  it("converts and escapes everything else as before", () => {
    expect(clipboardToMarkdown("<h2>t</h2><p>- a</p>", "t\n- a")).toBe("## t\n\n\\- a");
    expect(clipboardToMarkdown("<p>2 * 3 * 4</p>", "2 * 3 * 4")).toBe("2 \\* 3 \\* 4");
    expect(clipboardToMarkdown("", "x")).toBe("x");
  });

  it("tells Markdown from other text", () => {
    for (const text of ["# h", "x\n- a", "1. a", "```\nx\n```", "a **b**", "a `b`"]) expect(isMarkdownText(text)).toBe(true);
    for (const text of ["x", "2 * 3 * 4", "a_b_c", "-5", "#tag", "[1]", "x\n---"]) expect(isMarkdownText(text)).toBe(false);
  });
});

describe("normalizeListLines", () => {
  it("writes ordinary spaces in front of and behind list markers", () => {
    expect(normalizeListLines("- a\n\u00a0\u00a0- b\n \u00a0 \u00a0- c\n-\u00a0d")).toBe("- a\n  - b\n    - c\n- d");
    expect(normalizeListLines("1. a\n\u3000- b\n\u3000\u3000- c")).toBe("1. a\n  - b\n    - c");
    expect(normalizeListLines("-\u00a0[\u00a0]\u00a0a\n- [x]\u00a0b")).toBe("- [ ] a\n- [x] b");
  });

  it("turns text bullets into list items", () => {
    expect(normalizeListLines("• a\n    ◦ b\n\u00a0\u00a0\u00a0\u00a0▪\tc")).toBe("- a\n    - b\n    - c");
  });

  it("does not touch other lines, or code", () => {
    const text = "\u3000段落\n-  a\u00a0b\n•c\n```\n• x\n\u3000- y\n```\n\u3000段落";
    expect(normalizeListLines(text)).toBe(text);
  });
});

describe("the paste event", () => {
  /** Pastes at the "|" in `doc` through the editor's own handlers. */
  function paste(doc: string, plain: string, html = ""): string {
    const anchor = doc.indexOf("|");
    const extensions = [markdown({ base: markdownLanguage }), smartPaste];
    const state = parsed(EditorState.create({ doc: doc.replace("|", ""), selection: { anchor }, extensions }));
    const view = new EditorView({ state, parent: document.body });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    const data = { "text/plain": plain, "text/html": html } as Record<string, string>;
    Object.defineProperty(event, "clipboardData", { value: { getData: (type: string) => data[type] ?? "", items: [] } });
    view.contentDOM.dispatchEvent(event);
    view.destroy();
    return view.state.doc.toString();
  }

  it("converts right behind inline code, but not inside it", () => {
    expect(paste("`code`|", "https://example.com/page")).toBe("`code`[](https://example.com/page)");
    expect(paste("`code`|", "b", "<b>b</b>")).toBe("`code`**b**");
    expect(paste("`co|de`", "https://example.com/page")).toBe("`cohttps://example.com/pagede`");
    expect(paste("```\n`code`|\n```", "b", "<b>b</b>")).toBe("```\n`code`b\n```");
    expect(paste("```markdown\n`code`|\n```", "b", "<b>b</b>")).toBe("```markdown\n`code`b\n```");
  });

  it("reads lists with special spaces and text bullets", () => {
    expect(paste("|", "- a\n\u00a0\u00a0- b\n\u00a0\u00a0\u00a0\u00a0- c")).toBe("- a\n\t- b\n\t\t- c");
    expect(paste("|", "- a\n\u3000- b\n\u3000\u3000- c")).toBe("- a\n\t- b\n\t\t- c");
    expect(paste("- p\n\t- |", "• a\n    ◦ b\n• c")).toBe("- p\n\t- a\n\t\t- b\n\t- c");
    expect(paste("|", "Title\n• a")).toBe("Title\n- a");
    expect(paste("x |", "• a")).toBe("x • a");
  });

  it("stays inside a code block in a list item", () => {
    expect(paste("- p\n\t```sh\n\t|\n\t```\n- r", "if x\nfi", "<pre>if x\nfi</pre>")).toBe("- p\n\t```sh\n\tif x\n\tfi\n\t```\n- r");
  });
});

describe("htmlToMarkdown: non-breaking spaces", () => {
  it("writes ordinary spaces, in code too", () => {
    const sp = '<span class="Apple-converted-space">\u00a0</span>';
    expect(htmlToMarkdown(`<p>Run${sp}<code>npm\u00a0ci</code>${sp}now</p>`)).toBe("Run `npm ci` now");
  });

  it("writes one space after a checkbox", () => {
    expect(htmlToMarkdown('<ul><li><input type="checkbox">\u00a0a</li><li><input type="checkbox" checked> b</li></ul>'))
      .toBe("- [ ] a\n- [x] b");
  });
});

describe("htmlToMarkdown: tables", () => {
  const row = (...cells: string[]) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;

  it("takes the first row as the header when there is none", () => {
    const html = `<table><colgroup><col><col></colgroup><tbody>${row("a", "b")}${row("1", "<p>x</p><p>y | z</p>")}${row("2")}</tbody></table>`;
    expect(htmlToMarkdown(html)).toBe("| a | b |\n| --- | --- |\n| 1 | x<br>y \\| z |\n| 2 |  |");
  });

  it("separates the cells with tabs when some are merged", () => {
    const html = `<table><tbody><tr><td colspan="2">both</td></tr>${row("1", "a_b *c*")}</tbody></table>`;
    expect(htmlToMarkdown(html)).toBe("both\n1\ta_b \\*c\\*");
  });

  it("unwraps a table that only frames the content", () => {
    expect(htmlToMarkdown(`<table>${row("<h2>t</h2><p>x</p>")}</table>`)).toBe("## t\n\nx");
  });
});

describe("htmlToMarkdown: code blocks", () => {
  const code = "def f():\n    return a_b * 2";

  it.each([
    ["nested in a frame with a label and a button", `<pre><div><div>python<button>Copy</button></div><code class="language-python">${code}\n</code></div></pre>`],
    ["with the language on the frame", `<div class="highlight-source-python"><pre>${code}</pre></div>`],
    ["with one element per line", '<pre class="language-python"><div class="line">def f():</div><div class="line">    return a_b * 2</div></pre>'],
    ["next to line numbers", `<table><tr><td><pre>1\n2</pre></td><td><pre class="lang-python">${code}</pre></td></tr></table>`],
  ])("keeps the lines of code %s", (_name, html) => {
    expect(htmlToMarkdown(`<p>x</p>${html}`)).toBe(`x\n\n\`\`\`python\n${code}\n\`\`\``);
  });

  it("fences code without a language", () => {
    expect(htmlToMarkdown(`<p>x</p><pre>${code}</pre>`)).toBe(`x\n\n\`\`\`\n${code}\n\`\`\``);
  });
});

describe("isPreformattedHtml", () => {
  const pre = (content: string) => `<div style="white-space: pre">${content}</div>`;

  it("recognizes code copied from an editor", () => {
    expect(isPreformattedHtml(pre("<div><span>- a</span></div><div>  b</div>"))).toBe(true);
    expect(isPreformattedHtml('<pre><a href="https://example.com">f</a>()</pre>')).toBe(true);
    expect(isPreformattedHtml(pre("<table><tr><td>1</td><td>x = 1</td></tr></table>"))).toBe(true);
  });

  it("is false for documents, whatever their white-space is", () => {
    for (const content of ["<h2>t</h2>", "<ul><li>a</li></ul>", '<a href="https://example.com">a</a>', "<table><tr><td>a</td><td>b</td></tr></table>", '<b id="docs-internal-guid-1">x</b>']) {
      expect(isPreformattedHtml(pre(content))).toBe(false);
    }
  });
});

describe("isSingleImageHtml", () => {
  it("tells a copied image from content with a picture", () => {
    expect(isSingleImageHtml('<meta charset="utf-8"><img src="https://example.com/a.png">')).toBe(true);
    expect(isSingleImageHtml("<table><tr><td>a</td></tr></table>")).toBe(false);
    expect(isSingleImageHtml('<p>x <img src="a.png"></p>')).toBe(false);
  });
});
