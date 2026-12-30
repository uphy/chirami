// @vitest-environment jsdom
//
// Keys and input methods in the whole editor. What a key does depends on every
// keymap that is loaded, including the ones that come with CodeMirror.
import { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Not needed here, and they do not load without a real browser.
vi.mock("@excalidraw/excalidraw", () => ({}));
vi.mock("./extensions/mermaid", () => ({ mermaidExtension: [] }));

let createEditor: typeof import("./editor").createEditor;
let view: EditorView | null = null;

beforeAll(async () => {
  // CodeMirror picks the Mac keys when it is loaded; CI runs on Linux.
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  // jsdom has no layout, and CodeMirror asks for the size of text.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  ({ createEditor } = await import("./editor"));
});

afterEach(() => {
  view?.destroy();
  view = null;
});

/** Focused editor with the caret at `|`. */
function open(doc: string): EditorView {
  const caret = doc.indexOf("|");
  view = createEditor(document.body, { onContentChanged: () => {}, onCursorChanged: () => {}, onScrollChanged: () => {} });
  view.dispatch({ changes: { from: 0, insert: doc.replace("|", "") } });
  view.focus();
  view.dispatch({ selection: { anchor: caret } });
  return view;
}

describe("Shift-Ctrl-A", () => {
  // What WebKit sends: the key is the upper-case letter.
  const press = (v: EditorView) => v.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {
    key: "A", keyCode: 65, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
  }));
  const selected = (v: EditorView) => v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);

  it.each([
    ["hello world|\n", "hello world"],
    ["hello wor|ld\n", "hello wor"],
    ["- hello|\n", "hello"],
  ])("selects to the start of the text in %j and leaves the note alone", (doc, text) => {
    const v = open(doc);
    press(v);
    expect(v.state.doc.toString()).toBe(doc.replace("|", ""));
    expect(selected(v)).toBe(text);
  });

  it("selects to the start of the line when pressed again", () => {
    const v = open("- hello|\n");
    press(v);
    press(v);
    expect(v.state.doc.toString()).toBe("- hello\n");
    expect(selected(v)).toBe("- hello");
  });
});

describe("composing with an input method", () => {
  // The input method writes into one text node. WebKit starts the composition
  // over when nodes next to it are taken out or put in, so only the text may
  // change once the first letter is there. jsdom has no input method: this
  // writes into the node the way WebKit does.
  it.each([
    ["an empty nested item", "- a\n\t- |\n"],
    ["an empty item", "- a\n- |\n"],
    ["a nested item with text", "- a\n\t- b|\n"],
  ])("only changes the text in %s", async (_name, doc) => {
    const v = open(doc);
    const caret = v.state.selection.main.head;
    v.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    const { node, offset } = v.domAtPos(caret);
    let text: Text;
    let start = 0;
    if (node.nodeType === Node.TEXT_NODE) {
      text = node as Text;
      start = offset;
    } else {
      text = document.createTextNode("");
      node.insertBefore(text, node.childNodes[offset] ?? null);
    }
    const before = text.data.slice(0, start);
    const moved: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const { removedNodes, addedNodes } of records) {
        for (const list of [removedNodes, addedNodes]) list.forEach((n) => moved.push(n.nodeName));
      }
    });
    for (const typed of ["k", "か", "かn", "かん"]) {
      text.data = before + typed;
      document.getSelection()!.collapse(text, text.data.length);
      await vi.waitFor(() => expect(v.state.doc.toString()).toBe(doc.replace("|", typed)));
      expect(v.contentDOM.contains(text)).toBe(true);
      // The first letter may still rearrange the line.
      if (typed === "k") observer.observe(text.parentElement!.closest(".cm-line")!, { childList: true, subtree: true });
    }
    observer.disconnect();
    expect(moved).toEqual([]);
  });
});
