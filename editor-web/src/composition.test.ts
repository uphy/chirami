// @vitest-environment jsdom
//
// What the note looks like after text went in through an input method. main.ts
// tells the live preview when a composition is over, so this runs all of it.
import { redo, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Not needed here, and they do not load without a real browser.
vi.mock("@excalidraw/excalidraw", () => ({}));
vi.mock("./extensions/mermaid", () => ({ mermaidExtension: [] }));

let view: EditorView;
const reported: boolean[] = [];
const saved: string[] = [];

beforeAll(async () => {
  // jsdom has no layout, and CodeMirror asks for the size of text.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.body.innerHTML = '<div id="editor"></div>';
  window.webkit = {
    messageHandlers: {
      chirami: {
        postMessage: (m) => {
          if (m.type === "imeComposing") reported.push(m.composing);
          if (m.type === "contentChanged") saved.push(m.text);
        },
      },
    },
  };
  await import("./main");
  view = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
  window.chirami.setWindowActive(true);
});

beforeEach(() => {
  reported.length = 0;
  saved.length = 0;
});

afterEach(async () => {
  view.contentDOM.blur();
  await settle();
});

/** Time for the timers that run after a composition. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

/** Shows `doc` with the caret at `|`, or what is between « and » selected, as after a click. */
function open(doc: string): void {
  window.chirami.setContent("");
  window.chirami.setContent(doc.replace(/[|«»]/g, ""));
  window.chirami.focus();
  const anchor = doc.search(/[|«]/);
  const head = doc.includes("«") ? doc.indexOf("»") - 1 : anchor;
  view.dispatch({ selection: { anchor, head }, userEvent: "select.pointer" });
}

/** The document with the caret as "|", or the selection between « and ». */
function shown(): string {
  const doc = view.state.doc.toString();
  const { from, to, empty } = view.state.selection.main;
  if (empty) return doc.slice(0, from) + "|" + doc.slice(from);
  return doc.slice(0, from) + "«" + doc.slice(from, to) + "»" + doc.slice(to);
}

/** Types one character the way the page gets it when no input method is involved. */
function typeKey(text: string): void {
  view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: text, bubbles: true }));
  const { from, to } = view.state.selection.main;
  const insert = () => view.state.update(view.state.replaceSelection(text), { userEvent: "input.type" });
  if (!view.state.facet(EditorView.inputHandler).some((h) => h(view, from, to, text, insert))) view.dispatch(insert());
}

/** Writes into the page the way WebKit does; returns the function that ends the composition. */
async function compose(...steps: string[]): Promise<() => void> {
  const fire = (type: string) => view.contentDOM.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
  const { from: caret } = view.state.selection.main;
  fire("compositionstart");
  // CodeMirror has deleted a selection that spans lines by now.
  const selected = view.state.selection.main.to - caret;
  const doc = view.state.doc.toString();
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
  const [before, after] = [text.data.slice(0, start), text.data.slice(start + selected)];
  for (const typed of steps) {
    text.data = before + typed + after;
    document.getSelection()!.collapse(text, start + typed.length);
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe(doc.slice(0, caret) + typed + doc.slice(caret + selected)));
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

  it("notices an end that was only reported as typed text", async () => {
    open("a «word» b\n");
    await compose("*");
    view.contentDOM.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "*", bubbles: true }));
    await settle();
    expect(reported).toEqual([true, false]);
    expect(shown()).toBe("a *«word»* b\n");
  });

  it("notices a missed end after a blur too", async () => {
    open("|\n");
    await compose("か");
    view.contentDOM.blur();
    await new Promise((resolve) => setTimeout(resolve, 200));
    window.chirami.focus();
    view.contentDOM.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "x", bubbles: true }));
    await settle();
    expect(reported).toEqual([true, false]);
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

describe("list numbers and compositions", () => {
  const doc = () => view.state.doc.toString();
  const type = (text: string) => view.dispatch(view.state.replaceSelection(text), { userEvent: "input.type" });
  const JOINED = "1. a\n2. b\n|\n5. c\n6. d\n";

  it.each([
    ["text that joins two lists", JOINED, "か", "1. a\n2. b\nか|\n3. c\n4. d\n"],
    ["nested", "1. a\n\t1. x\n\t|\n\t4. y\n2. b\n", "か", "1. a\n\t1. x\n\tか|\n\t2. y\n2. b\n"],
    ["quoted", "> 1. a\n> |\n> 4. b\n", "か", "> 1. a\n> か|\n> 2. b\n"],
    ["a number before the caret", "9. a\n11. |\n", "か", "9. a\n10. か|\n"],
    ["a new first number", "|. a\n2. b\n", "3", "3|. a\n4. b\n"],
    ["one repeated number", "1. a\n1. |\n1. c\n", "か", "1. a\n1. か|\n1. c\n"],
    ["a list further away", "|\n\npara\n\n1. a\n3. b\n", "か", "か|\n\npara\n\n1. a\n3. b\n"],
    ["bullets", "- a\n|\n- b\n", "か", "- a\nか|\n- b\n"],
  ])("numbers them as typing does: %s", async (_name, before, text, after) => {
    open(before);
    type(text);
    expect(shown()).toBe(after);
    open(before);
    const end = await compose("k", text);
    end();
    await settle();
    expect(shown()).toBe(after);
  });

  it("leaves the numbers alone until the composition is over", async () => {
    open(JOINED);
    const end = await compose("k", "か", "かn");
    await settle();
    expect(doc()).toBe("1. a\n2. b\nかn\n5. c\n6. d\n");
    end();
  });

  it("waits for a composition that starts right after another", async () => {
    open(JOINED);
    (await compose("か"))();
    const end = await compose("き");
    await settle();
    expect(shown()).toBe("1. a\n2. b\nかき|\n5. c\n6. d\n");
    end();
    await settle();
    expect(shown()).toBe("1. a\n2. b\nかき|\n3. c\n4. d\n");
  });

  it("changes nothing when the composition is cancelled", async () => {
    const before = "1. a|\n3. b\n";
    open(before);
    const end = await compose("k", "か", "");
    end();
    await settle();
    expect(shown()).toBe(before);
  });

  it("undoes the text and the numbers in one step, however long the composition took", async () => {
    open(JOINED);
    const end = await compose("k", "か");
    await new Promise((resolve) => setTimeout(resolve, 600));
    end();
    await settle();
    const after = shown();
    undo(view);
    expect(shown()).toBe(JOINED);
    redo(view);
    expect(doc()).toBe(after.replace("|", ""));
  });

  it("does not bring numbers back after an undo that came first", async () => {
    open("1. a\n2. b\n\n5. c\n|\n9. d\n");
    const end = await compose("か");
    end();
    undo(view);
    await settle();
    expect(shown()).toBe("1. a\n2. b\n\n5. c\n|\n9. d\n");
    redo(view);
    expect(doc()).toContain("か");
  });

  it("leaves a note alone that became read-only in the meantime", async () => {
    open(JOINED);
    const end = await compose("か");
    end();
    window.chirami.setReadOnly(true);
    await settle();
    window.chirami.setReadOnly(false);
    expect(doc()).toBe("1. a\n2. b\nか\n5. c\n6. d\n");
  });

  it("saves the new numbers", async () => {
    open(JOINED);
    const end = await compose("k", "か");
    end();
    await vi.waitFor(() => expect(saved.at(-1)).toBe("1. a\n2. b\nか\n3. c\n4. d\n"));
  });
});

describe("a marker over a selection", () => {
  it.each(["*", "`", "_", "~", "="])("surrounds as typing does: %s", async (marker) => {
    open("a «word» b\n");
    typeKey(marker);
    const typed = shown();
    expect(typed).toBe(`a ${marker}«word»${marker} b\n`);
    open("a «word» b\n");
    (await compose("あ", marker))();
    await settle();
    expect(shown()).toBe(typed);
  });

  it.each([
    ["first text is the marker", "a «word» b\n", ["*"]],
    ["edge spaces", "a« word »b\n", ["あ", "*"]],
    ["several lines", "a «one\ntwo» b\n", ["あ", "*"]],
    ["several items", "1. a\n2. «b\n3. c»\n7. d\n", ["あ", "*"]],
    ["numbers to fix", "1. a\n3. «word»\n4. d\n", ["あ", "*"]],
    ["several lines between markers", "a *«one\ntwo»* b\n", ["*"]],
    ["next to the same marker", "*«word»*\n", ["あ", "*"]],
  ])("ends like typing: %s", async (_name, doc, steps) => {
    open(doc);
    typeKey("*");
    await settle();
    const typed = [shown(), view.contentDOM.innerHTML];
    open(doc);
    (await compose(...steps))();
    await settle();
    expect([shown(), view.contentDOM.innerHTML]).toEqual(typed);
  });

  it("does not touch the document before the composition is over", async () => {
    open("a «word» b\n");
    const end = await compose("＊", "*");
    await settle();
    expect(shown()).toBe("a *| b\n");
    expect(reported).toEqual([true]);
    end();
    await settle();
    expect(shown()).toBe("a *«word»* b\n");
    expect(reported).toEqual([true, false]);
  });

  it.each([
    ["other text", ["k", "か"], "a か| b\n"],
    ["a full-width marker", ["＊"], "a ＊| b\n"],
    ["a marker with more text", ["*", "*か"], "a *か| b\n"],
    ["a cancelled marker", ["*", ""], "a | b\n"],
  ])("replaces the selection: %s", async (_name, steps, after) => {
    open("a «word» b\n");
    (await compose(...steps))();
    await settle();
    expect(shown()).toBe(after);
  });

  it("does not surround when the next composition starts right away", async () => {
    open("a «word» b\n");
    (await compose("*"))();
    const end = await compose("か");
    end();
    await settle();
    expect(shown()).toBe("a *か| b\n");
  });

  it("does not go back to a marker in another place", async () => {
    open("a «word» b\n\nc\n");
    const end = await compose("*");
    view.dispatch({ selection: { anchor: 6 }, userEvent: "select.pointer" });
    await compose("か");
    end();
    await settle();
    expect(shown()).toBe("a * b\nか|\nc\n");
  });

  it("inserts a marker without a selection", async () => {
    open("a |b\n");
    (await compose("＊", "*"))();
    await settle();
    expect(shown()).toBe("a *|b\n");
  });

  it("undoes in one step, however long the composition took", async () => {
    open("a «word» b\n");
    const end = await compose("＊", "*");
    await new Promise((resolve) => setTimeout(resolve, 600));
    end();
    await settle();
    undo(view);
    expect(shown()).toBe("a «word» b\n");
    redo(view);
    expect(view.state.doc.toString()).toBe("a *word* b\n");
  });

  it("leaves the caret where a click put it", async () => {
    open("a «word» b\n");
    (await compose("*"))();
    await Promise.resolve();
    view.dispatch({ selection: { anchor: 0 }, userEvent: "select.pointer" });
    await settle();
    expect(shown()).toBe("|a *word* b\n");
  });

  it("leaves a note alone that became read-only in the meantime", async () => {
    open("a «word» b\n");
    (await compose("*"))();
    window.chirami.setReadOnly(true);
    await settle();
    window.chirami.setReadOnly(false);
    expect(view.state.doc.toString()).toBe("a * b\n");
  });

  it("keeps an edit from elsewhere that came first", async () => {
    open("a «word» b\n");
    (await compose("*"))();
    await Promise.resolve();
    view.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.paste" });
    await settle();
    expect(view.state.doc.toString()).toBe("xa * b\n");
  });

  it("does not surround after an undo that came first", async () => {
    open("a «word» b\n");
    (await compose("*"))();
    undo(view);
    await settle();
    expect(shown()).toBe("a «word» b\n");
  });

  it.each([
    ["at once", false],
    ["after a blur", true],
  ])("surrounds when typing although the end was never reported: %s", async (_name, blur) => {
    open("|\n");
    await compose("か");
    if (blur) {
      view.contentDOM.blur();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    open("a «word» b\n");
    typeKey("*");
    expect(shown()).toBe("a *«word»* b\n");
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await settle();
    expect(shown()).toBe("a *«word»* b\n");
  });

  it("still surrounds when typing after a composition", async () => {
    open("|\n");
    (await compose("か"))();
    await settle();
    open("a «word» b\n");
    typeKey("*");
    expect(shown()).toBe("a *«word»* b\n");
  });
});
