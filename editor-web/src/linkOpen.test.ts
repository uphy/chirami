// @vitest-environment jsdom
//
// Opening links from the whole editor: what a click and a key send to Swift.
import { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Not needed here, and they do not load without a real browser.
vi.mock("@excalidraw/excalidraw", () => ({}));
vi.mock("./extensions/mermaid", () => ({ mermaidExtension: [] }));

let editor: typeof import("./editor");
let parsed: typeof import("./extensions/testState").parsed;
let view: EditorView | null = null;
let opened: string[] = [];

beforeAll(async () => {
  // CodeMirror picks the Mac keys when it is loaded; CI runs on Linux.
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  // jsdom has no layout, and CodeMirror asks for the size of text.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  editor = await import("./editor");
  ({ parsed } = await import("./extensions/testState"));
});

beforeEach(() => {
  opened = [];
  Object.assign(window, {
    webkit: {
      messageHandlers: {
        chirami: {
          postMessage: (m: { type: string; url?: string; target?: string }) => {
            if (m.type === "openLink") opened.push(m.url!);
            if (m.type === "openWikiLink") opened.push(`wiki:${m.target}`);
          },
        },
      },
    },
  });
});

afterEach(() => {
  view?.destroy();
  view = null;
  Reflect.deleteProperty(window, "webkit");
});

/** Focused editor with the caret at `|`. */
function open(doc: string): EditorView {
  const caret = doc.indexOf("|");
  view = editor.createEditor(document.body, { onContentChanged: () => {}, onCursorChanged: () => {}, onScrollChanged: () => {} });
  view.dispatch({ changes: { from: 0, insert: doc.replace("|", "") } });
  view.setState(parsed(view.state));
  view.focus();
  view.dispatch({ selection: { anchor: caret } });
  return view;
}

/** Presses Enter; true when the editor handled the key and WebKit does nothing. */
function pressEnter(v: EditorView, init: KeyboardEventInit): boolean {
  return !v.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", keyCode: 13, bubbles: true, cancelable: true, ...init,
  }));
}

/** Clicks the rendered link that starts with `text`. */
function click(v: EditorView, text: string): void {
  const link = Array.from(v.contentDOM.querySelectorAll(".cm-clickable-link")).find((el) => el.textContent?.startsWith(text))!;
  // Without layout, CodeMirror cannot tell where the click was.
  vi.spyOn(v, "posAtCoords").mockReturnValue(v.posAtDOM(link.firstChild!, 0) + 1);
  link.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
}

const LINKS: [name: string, markdown: string, url: string][] = [
  ["a plain destination", "[text](https://example.com/a?b=1&c=2#d)", "https://example.com/a?b=1&c=2#d"],
  ["angle brackets", "[text](<https://example.com/>)", "https://example.com/"],
  ["a space", "[text](<https://example.com/a b>)", "https://example.com/a%20b"],
  ["a space next to an escape", "[text](<https://example.com/a%20b c>)", "https://example.com/a%20b%20c"],
  ["Japanese", "[text](<https://example.com/資料 1>)", "https://example.com/%E8%B3%87%E6%96%99%201"],
  ["Japanese without brackets", "[text](https://example.com/資料%201)", "https://example.com/%E8%B3%87%E6%96%99%201"],
  ["a file", "[text](<file:///tmp/a b.txt>)", "file:///tmp/a%20b.txt"],
  ["parentheses", "[text](<https://example.com/a(b>)", "https://example.com/a(b"],
  ["escaped parentheses", "[text](https://example.com/a_\\(b\\))", "https://example.com/a_(b)"],
  ["escaped brackets", "[text](<https://example.com/a\\<b\\>>)", "https://example.com/a%3Cb%3E"],
  ["a character reference", "[text](<https://example.com/?a=1&amp;b=2>)", "https://example.com/?a=1&b=2"],
  ["a title", "[text](<https://example.com/a b> \"title\")", "https://example.com/a%20b"],
  ["no scheme", "[text](<www.example.com/a b>)", "https://www.example.com/a%20b"],
];

describe("a link", () => {
  it.each(LINKS)("with %s opens on a click", (_name, markdown, url) => {
    const v = open(`|first\n\n${markdown}\n`);
    click(v, "text");
    expect(opened).toEqual([url]);
  });

  it.each(LINKS)("with %s opens on Cmd+Enter", (_name, markdown, url) => {
    const v = open(markdown.replace("text", "te|xt"));
    expect(pressEnter(v, { metaKey: true })).toBe(true);
    expect(opened).toEqual([url]);
  });

  it("opens on a click in a read-only note", () => {
    const v = open("|first\n\n[text](<https://example.com/a b>)\n");
    editor.setEditorReadOnly(v, true);
    click(v, "text");
    expect(opened).toEqual(["https://example.com/a%20b"]);
  });

  it("looks the same with and without angle brackets", () => {
    const line = (markdown: string) => {
      const v = open(`|first\n\n${markdown}\n`);
      const html = v.contentDOM.querySelectorAll(".cm-line")[2].innerHTML;
      v.destroy();
      return html;
    };
    expect(line("[text](<https://example.com/>)")).toBe(line("[text](https://example.com/)"));
  });
});

describe("Option+Enter", () => {
  it.each([
    ["a link", "[te|xt](https://example.com/)", "https://example.com/"],
    ["a destination in angle brackets", "[text](<https://exa|mple.com/a b>)", "https://example.com/a%20b"],
    ["a link in a task", "- [ ] see [te|xt](https://example.com/)", "https://example.com/"],
    ["an autolink", "<https://exa|mple.com/>", "https://example.com/"],
    ["a bare URL", "see https://exa|mple.com/", "https://example.com/"],
    ["a link before the caret", "[text](https://example.com/)|", "https://example.com/"],
    ["a bare URL before the caret", "- [ ] https://example.com/|", "https://example.com/"],
    ["a wiki link", "[[Pa|ge#Heading]]", "wiki:Page#Heading"],
    ["a wiki link in a task", "- [x] [[Pa|ge]]", "wiki:Page"],
  ])("opens %s, like Cmd+Enter", (_name, doc, url) => {
    const v = open(doc);
    expect(pressEnter(v, { altKey: true })).toBe(true);
    expect(pressEnter(v, { metaKey: true })).toBe(true);
    expect(opened).toEqual([url, url]);
    expect(v.state.doc.toString()).toBe(doc.replace("|", ""));
  });

  it.each(["pla|in", "- it|em", "- [ ] ta|sk", "|", "```\nco|de\n```"])("is left to WebKit outside a link in %j", (doc) => {
    const v = open(doc);
    expect(pressEnter(v, { altKey: true })).toBe(false);
    expect(opened).toEqual([]);
    expect(v.state.doc.toString()).toBe(doc.replace("|", ""));
  });

  it.each([
    ["with Shift", { shiftKey: true }],
    ["with Cmd", { metaKey: true }],
    ["with Ctrl", { ctrlKey: true }],
  ])("%s does not open a link", (_name, modifier) => {
    pressEnter(open("[te|xt](https://example.com/)"), { altKey: true, ...modifier });
    expect(opened).toEqual([]);
  });

  it.each([
    ["during a composition", { isComposing: true }],
    // WebKit sends the Enter that ends a composition after compositionend.
    ["that ends a composition", { keyCode: 229 }],
  ])("%s does not open a link", (_name, init) => {
    const v = open("[te|xt](https://example.com/)");
    pressEnter(v, { altKey: true, ...init });
    expect(opened).toEqual([]);
    expect(v.state.doc.toString()).toBe("[text](https://example.com/)");
  });
});
