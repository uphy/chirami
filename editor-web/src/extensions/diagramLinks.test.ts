// @vitest-environment jsdom
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { diagramLinkUrl } from "./diagramLinks";

// Mermaid needs a real layout engine; this is the markup it produces.
const rendered = vi.hoisted(() => ({ svg: "" }));
vi.mock("mermaid", () => ({
  default: { initialize: () => {}, render: async () => ({ svg: rendered.svg }) },
}));

describe("diagramLinkUrl", () => {
  it.each([
    ["https://example.com/", "https://example.com/"],
    ["http://example.com/a?b=c#d", "http://example.com/a?b=c#d"],
    ["HTTPS://example.com/", "https://example.com/"],
    ["www.example.com", "https://www.example.com/"],
    ["mailto:a@example.com", "mailto:a@example.com"],
  ])("opens %s", (href, url) => expect(diagramLinkUrl(href)).toBe(url));

  it.each([
    null,
    "",
    "javascript:alert(1)",
    " java\nscript:alert(1)",
    "file:///etc/hosts",
    "data:text/html,hi",
    "blob:https://example.com/1",
    "obsidian://open",
    "about:blank",
    "other.md",
    "//example.com/",
    "#heading",
  ])("does not open %j", (href) => expect(diagramLinkUrl(href)).toBeNull());
});

describe("a click in a rendered diagram", () => {
  let view: EditorView;
  let opened: string[];
  let mermaidExtension: typeof import("./mermaid").mermaidExtension;

  beforeAll(async () => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    window.matchMedia = () => ({ addEventListener: () => {}, addListener: () => {}, removeListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
    window.webkit = {
      messageHandlers: { chirami: { postMessage: (m) => { if (m.type === "openLink") opened.push(m.url); } } },
    };
    ({ mermaidExtension } = await import("./mermaid"));
  });

  beforeEach(() => {
    opened = [];
  });

  afterEach(() => view.destroy());

  /** Clicks `selector` in a diagram; returns whether the browser would still act on the click. */
  async function click(svg: string, selector: string): Promise<boolean> {
    rendered.svg = svg;
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: "top\n\n```mermaid\nflowchart LR\n```\n",
        extensions: [markdown(), mermaidExtension],
      }),
    });
    const target = await vi.waitFor(() => {
      const element = view.dom.querySelector(`.cm-mermaid-container ${selector}`);
      if (!element) throw new Error("not rendered yet");
      return element;
    });
    return target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }

  it("opens a node link outside the editor", async () => {
    const svg = '<svg><a xlink:href="https://example.com/"><g><rect class="hit"></rect></g></a></svg>';
    expect(await click(svg, ".hit")).toBe(false);
    expect(opened).toEqual(["https://example.com/"]);
  });

  it("opens a link inside a label outside the editor", async () => {
    const svg = '<svg><foreignObject><div><a href="https://example.com/"><b class="hit">x</b></a></div></foreignObject></svg>';
    expect(await click(svg, ".hit")).toBe(false);
    expect(opened).toEqual(["https://example.com/"]);
  });

  it("neither opens nor follows a link that must not be opened", async () => {
    const svg = '<svg><a xlink:href="file:///etc/hosts"><rect class="hit"></rect></a></svg>';
    expect(await click(svg, ".hit")).toBe(false);
    expect(opened).toEqual([]);
  });

  it("leaves a click outside a link alone", async () => {
    const svg = '<svg><a xlink:href="https://example.com/"></a><rect class="hit"></rect></svg>';
    expect(await click(svg, ".hit")).toBe(true);
    expect(opened).toEqual([]);
  });
});
