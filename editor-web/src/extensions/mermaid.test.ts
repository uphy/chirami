// @vitest-environment jsdom
//
// Mermaid draws without a browser, so these tests look at real diagrams. The
// sizes come from Mermaid's own font table, not from a screen.
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { drawDiagram, renderConfig } from "./mermaidRenderer";

let mermaidExtension: Extension;

const theme = {
  isDark: false,
  bg: "#fff5b8",
  text: "#302c17",
  accent: "#8c5e1a",
  muted: "#73611a",
  surface: "#f1e6b1",
  surfaceStrong: "#e2d7a5",
  fontFamily: "sans-serif",
};

beforeAll(async () => {
  // jsdom has no canvas. Without one, Mermaid measures text by its font table.
  HTMLCanvasElement.prototype.getContext = () => null;
  // It has no media queries either, and the module listens for a change of appearance.
  const { matchMedia } = window;
  window.matchMedia = () => ({ matches: false, addEventListener: () => {} }) as unknown as MediaQueryList;
  ({ mermaidExtension } = await import("./mermaid"));
  window.matchMedia = matchMedia;
});

let count = 0;
const draw = async (code: string, width = 430) => {
  const { svg } = await drawDiagram(`test-${count++}`, code, theme, width);
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const [, , w, h] = root.getAttribute("viewBox")!.split(" ").map(Number);
  return { svg, root, w, h, text: root.textContent ?? "" };
};

describe("size of a diagram", () => {
  it("leaves short nodes narrow", async () => {
    expect((await draw("flowchart LR\n A --> B --> C")).w).toBeLessThan(400);
    expect((await draw("stateDiagram-v2\n direction LR\n a --> b")).w).toBeLessThan(200);
  });

  it("fits a gantt chart to the note", async () => {
    const gantt = "gantt\n dateFormat YYYY-MM-DD\n section S\n Task :a, 2026-01-01, 5d\n Next :b, after a, 5d";
    expect((await draw(gantt, 430)).w).toBeCloseTo(430, -1);
    expect((await draw(gantt, 900)).w).toBeCloseTo(900, -1);
  });

  it("does not fix the width of a gantt chart while the note has none", () => {
    expect(renderConfig(0)).toEqual({});
  });

  it("turns a subgraph that stands alone", async () => {
    const { w, h } = await draw("flowchart TB\n subgraph s\n  A --> B --> C\n end");
    expect(w).toBeGreaterThan(h);
  });

  it.each(["", "---\nconfig:\n  layout: dagre\n---\n", "---\nconfig:\n  layout: elk\n---\n"])(
    "keeps the direction a subgraph names %j",
    async (config) => {
      const { w, h } = await draw(`${config}flowchart TB\n subgraph s\n  direction LR\n  A --> B --> C\n end\n C --> D`);
      expect(w).toBeGreaterThan(h);
    },
  );

  it("lays out a mindmap around its root, not as Mermaid's own tree", async () => {
    const map = "mindmap\n r\n  a\n   b\n  c";
    const lines = async (code: string) =>
      Array.from((await draw(code)).root.querySelectorAll(".mindmap-edges path"), (path) => path.getAttribute("d")!);
    const tree = await lines(`---\nconfig:\n  layout: tree\n---\n${map}`);
    const spread = await lines(map);
    expect(tree).toHaveLength(3);
    expect(tree.every((d) => d.includes("C"))).toBe(true);
    expect(spread).toHaveLength(3);
    expect(spread.some((d) => d.includes("C"))).toBe(false);
  });
});

describe("colors", () => {
  it("are those of the note, written out", async () => {
    const { svg } = await draw("flowchart LR\n A -->|x| B");
    expect(svg).toContain(theme.surface);
    expect(svg).toContain(theme.muted);
    expect(svg).not.toMatch(/var\(|color\(|color-mix\(/);
  });

  it("give way to those in the diagram", async () => {
    const { svg } = await draw("flowchart LR\n A --> B\n style A fill:#123456");
    expect(svg).toContain("#123456");
  });
});

describe("plugins", () => {
  it("draw math", async () => {
    const { text, root } = await draw('flowchart LR\n A["$$x^2$$"] --> B');
    expect(text).not.toContain("$$");
    expect(root.querySelectorAll("path").length).toBeGreaterThan(2);
  });

  it("draw by hand when a diagram asks for it", async () => {
    const flow = "flowchart LR\n A --> B";
    const plain = await draw(flow);
    const sketched = await draw(`---\nconfig:\n  look: handDrawn\n---\n${flow}`);
    expect(sketched.root.querySelectorAll("path").length).toBeGreaterThan(plain.root.querySelectorAll("path").length);
  });
});

describe("icons", () => {
  it.each([
    ["flowchart LR\n A[fa:fa-car Car] --> B", "Car"],
    ["flowchart LR\n A[fa:fa-car] --> B", "B"],
    ["flowchart LR\n A -- fa:fa-ban --> B", "B"],
    ["flowchart LR\n A --> fa:fa-car", "A"],
    ['flowchart LR\n A["`fa:fa-car`"] --> B', "B"],
    ["flowchart LR\n subgraph fa:fa-car\n  A\n end", "A"],
    ["stateDiagram-v2\n s : fab:fa-github Code", "Code"],
    ["mindmap\n r\n  fa:fa-car\n   child", "child"],
    ["mindmap\n r\n  a\n  ::icon(fa fa-book)\n  b", "b"],
  ])("are left out of %j", async (code, rest) => {
    const { root } = await draw(code);
    const texts = Array.from(root.querySelectorAll("text"), (text) => text.textContent ?? "").join("|");
    expect(texts).not.toMatch(/fa-|fa /);
    expect(texts).toContain(rest);
  });
});

describe("what a diagram may contain", () => {
  it.each([
    'flowchart LR\n A --> B\n click A href "javascript:alert(1)"',
    'flowchart LR\n A["<img src=x onerror=alert(1)>"] --> B',
    'flowchart LR\n A["<script>alert(1)</script>"] --> B',
    '%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\n A --> B\n click A href "javascript:alert(1)"',
    "flowchart LR\n A[\"<a href='javascript:alert(1)'>x</a>\"] --> B",
  ])("is no script: %s", async (code) => {
    const { root } = await draw(code);
    expect(root.querySelectorAll("script, foreignObject, img, image")).toHaveLength(0);
    for (const el of Array.from(root.querySelectorAll("*"))) {
      for (const { name, value } of Array.from(el.attributes)) {
        expect(name).not.toMatch(/^on/i);
        if (name.endsWith("href")) expect(value).not.toMatch(/javascript:/i);
      }
    }
  });
});

describe("in a note", () => {
  let view: EditorView | undefined;
  afterEach(() => {
    view?.destroy();
    vi.unstubAllGlobals();
  });

  function open(code: string): HTMLElement {
    const doc = `\n\`\`\`mermaid\n${code}\n\`\`\`\n`;
    const state = EditorState.create({ doc, extensions: [markdown(), mermaidExtension] });
    view = new EditorView({ state, parent: document.body });
    return view.dom;
  }

  it("shows the diagram", async () => {
    const dom = open("flowchart LR\n A --> B");
    await vi.waitFor(() => expect(dom.querySelector(".cm-mermaid-container svg")).not.toBeNull());
  });

  describe("a click on a link", () => {
    /** Clicks all links of a diagram; returns what they open, and how many stay in the editor. */
    async function clickLinks(code: string) {
      const opened: string[] = [];
      window.webkit = {
        messageHandlers: { chirami: { postMessage: (m) => { if (m.type === "openLink") opened.push(m.url); } } },
      };
      const dom = open(code);
      await vi.waitFor(() => expect(dom.querySelector(".cm-mermaid-container svg")).not.toBeNull());
      const links = Array.from(dom.querySelectorAll(".cm-mermaid-container a"));
      const kept = links.filter(
        (link) => !(link.querySelector("text, tspan, rect") ?? link).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })),
      );
      return { opened, links: links.length, kept: kept.length };
    }

    it.each([
      ["a node", 'flowchart LR\n A --> B\n click A "https://example.com/"'],
      ["a node with a target", 'flowchart LR\n A --> B\n click A "https://example.com/" _blank'],
      ["HTML in a label", "flowchart LR\n A[\"<a href='https://example.com/'>x</a>\"] --> B"],
      ["Markdown in a label", 'flowchart LR\n A["`[x](https://example.com/)`"] --> B'],
      ["a class", 'classDiagram\n class A\n click A href "https://example.com/"'],
    ])("opens it once, outside the editor: %s", async (_name, code) => {
      expect(await clickLinks(code)).toEqual({ opened: ["https://example.com/"], links: 1, kept: 1 });
    });

    it.each(["javascript:alert(1)", "file:///etc/hosts", "other.md"])("does not open %s", async (url) => {
      const { opened, links, kept } = await clickLinks(`flowchart LR\n A --> B\n click A "${url}"`);
      expect(opened).toEqual([]);
      expect(kept).toBe(links);
    });
  });

  it("draws the diagram again in the colors of another theme", async () => {
    // jsdom does not work out the value of a custom property.
    const colors: Record<string, string> = {};
    const setTheme = (bg: string, text: string) => Object.assign(colors, { bg, text });
    const { getComputedStyle } = window;
    vi.stubGlobal("getComputedStyle", (el: Element) => {
      const name = /^var\(--chirami-([\w-]+)/.exec((el as HTMLElement).style.color)?.[1];
      const style = getComputedStyle.call(window, el);
      return name ? { color: colors[name] ?? "", fontFamily: style.fontFamily } : style;
    });
    setTheme("rgb(255, 245, 184)", "rgb(1, 2, 3)");
    const dom = open("flowchart LR\n A --> B");
    await vi.waitFor(() => expect(dom.innerHTML).toContain("#010203"));
    setTheme("rgb(20, 20, 20)", "rgb(250, 251, 252)");
    document.documentElement.setAttribute("data-chirami-theme", "dark");
    await vi.waitFor(() => expect(dom.innerHTML).toContain("#fafbfc"));
    expect(dom.innerHTML).not.toContain("#010203");
  });

  it("shows where a mistake is", async () => {
    const dom = open("flowchart LR\n A --> B\n B -->> C ]");
    await vi.waitFor(() => expect(dom.querySelector(".cm-mermaid-error")).not.toBeNull());
    const message = dom.querySelector(".cm-mermaid-error")!.textContent!;
    expect(message).toContain("line 3");
    expect(message).toContain("B -->> C ]");
  });
});
