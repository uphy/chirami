// @vitest-environment jsdom
//
// What the note looks like after text went in through an input method. main.ts
// tells the live preview when a composition is over, so this runs all of it.
import { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Not needed here, and they do not load without a real browser.
vi.mock("@excalidraw/excalidraw", () => ({}));
vi.mock("./extensions/mermaid", () => ({ mermaidExtension: [] }));

let view: EditorView;
const reported: boolean[] = [];

beforeAll(async () => {
  // jsdom has no layout, and CodeMirror asks for the size of text.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.body.innerHTML = '<div id="editor"></div>';
  window.webkit = {
    messageHandlers: { chirami: { postMessage: (m) => { if (m.type === "imeComposing") reported.push(m.composing); } } },
  };
  await import("./main");
  view = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
  window.chirami.setWindowActive(true);
});

beforeEach(() => {
  reported.length = 0;
});

afterEach(async () => {
  view.contentDOM.blur();
  await settle();
});

/** Time for the timers that run after a composition. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

/** Shows `doc` with the caret at `|`, as after a click. */
function open(doc: string): void {
  window.chirami.setContent("");
  window.chirami.setContent(doc.replace("|", ""));
  window.chirami.focus();
  view.dispatch({ selection: { anchor: doc.indexOf("|") }, userEvent: "select.pointer" });
}

/** Writes into the page the way WebKit does; returns the function that ends the composition. */
async function compose(...steps: string[]): Promise<() => void> {
  const fire = (type: string) => view.contentDOM.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
  const caret = view.state.selection.main.head;
  const doc = view.state.doc.toString();
  fire("compositionstart");
  const { node, offset } = view.domAtPos(caret);
  let text: Text;
  let start = 0;
  if (node.nodeType === Node.TEXT_NODE) {
    text = node as Text;
    start = offset;
  } else {
    text = document.createTextNode("");
    node.insertBefore(text, node.childNodes[offset] ?? null);
  }
  const [before, after] = [text.data.slice(0, start), text.data.slice(start)];
  for (const typed of steps) {
    text.data = before + typed + after;
    document.getSelection()!.collapse(text, start + typed.length);
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe(doc.slice(0, caret) + typed + doc.slice(caret)));
  }
  return () => fire("compositionend");
}

const lineClasses = () => Array.from(view.contentDOM.querySelectorAll(".cm-line"), (line) => line.className);

describe("after a composition", () => {
  it("draws the line that became part of the quote", async () => {
    open("> |\nnext\n");
    const end = await compose("k", "か");
    end();
    await settle();
    expect(lineClasses()[1]).toContain("cm-quote");
  });

  it("draws the item that became a child", async () => {
    open("- a\n- |\n\n\t- b\n");
    expect(lineClasses()[3]).not.toContain("cm-list-item");
    const end = await compose("k", "か");
    end();
    await settle();
    expect(lineClasses()[3]).toContain("cm-list-item");
  });

  it.each([
    ["quote", "> |\nnext\n"],
    ["empty item", "- a\n- |\n\n\t- b\n"],
    ["heading", "# |\nnext\n"],
    ["bold", "**ab**|\n"],
    ["link", "[ab](https://example.com)|\n"],
    ["inline code", "`ab`|\n"],
    ["text above a table", "|\n\n| a | b |\n|---|---|\n| x | y |\n"],
  ])("looks the same as after typing: %s", async (_name, doc) => {
    open(doc);
    const end = await compose("k", "か");
    end();
    await settle();
    const composed = view.contentDOM.innerHTML;
    open(doc);
    view.dispatch(view.state.replaceSelection("か"), { userEvent: "input.type" });
    await settle();
    expect(composed).toBe(view.contentDOM.innerHTML);
  });
});

describe("during a composition", () => {
  it("leaves the other lines alone until it is over", async () => {
    open("> |\nnext\n");
    const end = await compose("k", "か", "かn");
    await settle();
    expect(lineClasses()[1]).not.toContain("cm-quote");
    end();
  });

  it("does not redraw when the next composition starts right away", async () => {
    open("> |\nnext\n");
    (await compose("か"))();
    const end = await compose("き");
    await settle();
    expect(lineClasses()[1]).not.toContain("cm-quote");
    end();
    await settle();
    expect(lineClasses()[1]).toContain("cm-quote");
  });

  it("does not redraw on a key that arrives before the first text", async () => {
    open("> |\nnext\n");
    (await compose("か"))();
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "k", keyCode: 229, bubbles: true }));
    expect(lineClasses()[1]).not.toContain("cm-quote");
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await settle();
    expect(lineClasses()[1]).toContain("cm-quote");
  });

  it("recovers on the next key when the end was never reported", () => {
    open("ab|\n");
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view.dom.classList.contains("chirami-ime-composing")).toBe(true);
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", keyCode: 16, bubbles: true }));
    expect(view.dom.classList.contains("chirami-ime-composing")).toBe(false);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });

  it("tells the app when Escape belongs to the input method", async () => {
    open("|\n");
    const end = await compose("か");
    expect(reported).toEqual([true]);
    end();
    await settle();
    expect(reported).toEqual([true, false]);
  });
});
