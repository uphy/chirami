// @vitest-environment jsdom
//
// How blocks look depends on the lines and classes that Live Preview renders.
import { afterEach, describe, expect, it } from "vitest";
import { markdown } from "@codemirror/lang-markdown";
import { forceParsing } from "@codemirror/language";
import { getSearchQuery, openSearchPanel, search, searchKeymap, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorState, Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { livePreview } from "./extensions/livePreview";
import { createSearchPanel, searchPanelKeymap } from "./extensions/searchPanel";

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
});

/** Focused editor with the caret right before `at`. */
function open(doc: string, at: string, extensions: Extension = []): EditorView {
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.indexOf(at) },
    extensions: [markdown({ extensions: [GFM] }), livePreview, extensions],
  });
  view = new EditorView({ state, parent: document.body });
  view.focus();
  redraw(view);
  return view;
}

/** Draws the lines again once the note is parsed, which may take longer on a busy machine. */
function redraw(v: EditorView): void {
  forceParsing(v, v.state.doc.length, 5000);
  const { anchor } = v.state.selection.main;
  v.dispatch({ selection: { anchor: v.state.doc.length } });
  v.dispatch({ selection: { anchor } });
}

const lines = (v: EditorView) => Array.from(v.contentDOM.querySelectorAll<HTMLElement>(":scope > .cm-line"));

describe("fences of a code block", () => {
  const doc = "above\n\n```js\nconst a = 1;\n```\n\nbelow\n";
  const shown = (v: EditorView) => lines(v).slice(2, 5).map((line) =>
    line.classList.contains("cm-code-fence-hidden") ? "(padding)" : line.textContent);

  it("are padding while the caret is outside the block", () => {
    expect(shown(open(doc, "below"))).toEqual(["(padding)", "const a = 1;", "(padding)"]);
  });

  it("stay padding while the caret is in the code, so that the code does not move", () => {
    expect(shown(open(doc, "a = 1"))).toEqual(["(padding)", "const a = 1;", "(padding)"]);
  });

  it("show the one the caret is on", () => {
    expect(shown(open(doc, "js"))).toEqual(["```js", "const a = 1;", "(padding)"]);
    view?.destroy();
    expect(shown(open(doc, "```\n\nbelow"))).toEqual(["(padding)", "const a = 1;", "```"]);
  });

  it("keep the height of a line that also shows a list marker", () => {
    const line = lines(open("- ```\n  code\n  ```\n\nbelow\n", "below"))[0];
    expect(line.classList.contains("cm-code-block-first")).toBe(true);
    expect(line.classList.contains("cm-code-fence-hidden")).toBe(false);
  });
});

describe("list markers", () => {
  it("take the same room for bullets, checkboxes and short numbers", () => {
    const v = open("- a\n- [ ] b\n\n1. c\n9. d\n\nbelow\n", "below");
    const gutters = lines(v).map((line) => line.style.getPropertyValue("--list-gutter")).filter(Boolean);
    expect(gutters).toHaveLength(4);
    // The room for "1." is at least that of the other markers.
    expect(gutters[1]).toBe(gutters[0]);
    expect(gutters[2]).toBe(`max(${gutters[0]}, 2ch + 0.25em)`);
    expect(gutters[3]).toBe(gutters[2]);
  });
});

describe("checkbox of a task", () => {
  const press = (input: HTMLInputElement) => {
    input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    input.click();
    if (view) redraw(view);
  };

  it("follows the note when clicked, in the same element so that the change can be animated", () => {
    const v = open("- [ ] a\n- [x] b\n\nbelow\n", "below");
    const boxes = Array.from(v.contentDOM.querySelectorAll<HTMLInputElement>("input[type=checkbox]"));
    expect(boxes.map((box) => box.checked)).toEqual([false, true]);

    press(boxes[0]);
    expect(v.state.doc.line(1).text).toBe("- [x] a");
    expect(boxes[0].isConnected).toBe(true);
    expect(boxes[0].checked).toBe(true);

    press(boxes[0]);
    expect(v.state.doc.line(1).text).toBe("- [ ] a");
    expect(boxes[0].checked).toBe(false);
  });

  it("changes its own line after lines were added above", () => {
    const v = open("- [ ] a\n- [ ] b\n\nbelow\n", "below");
    v.dispatch({ changes: { from: 0, insert: "- [x] new\n" } });
    redraw(v);
    press(v.contentDOM.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[2]);
    expect(v.state.doc.toString()).toContain("- [x] new\n- [ ] a\n- [x] b\n");
  });
});

describe("find bar", () => {
  const extensions = [search({ createPanel: createSearchPanel }), searchPanelKeymap, keymap.of(searchKeymap)];
  const doc = "one two one\n";
  const field = (v: EditorView, name: string) => v.dom.querySelector<HTMLInputElement>(`.cm-search [name="${name}"]`);
  const details = (v: EditorView) => v.dom.querySelector<HTMLElement>(".cm-search-details");
  const press = (target: HTMLElement, init: KeyboardEventInit) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));

  it("opens with the search field alone; the button shows the rest", () => {
    const v = open(doc, "two", extensions);
    openSearchPanel(v);
    expect(field(v, "search")).not.toBeNull();
    expect(details(v)?.hidden).toBe(true);

    field(v, "details")?.click();
    expect(details(v)?.hidden).toBe(false);
    expect(field(v, "replace")).not.toBeNull();
  });

  it("shows an option that is still on from the last search", () => {
    const v = open(doc, "two", extensions);
    v.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "one", caseSensitive: true })) });
    openSearchPanel(v);
    expect(details(v)?.hidden).toBe(false);
    expect(field(v, "case")?.checked).toBe(true);
  });

  it("searches on Enter and backwards on Shift+Enter", () => {
    const v = open(doc, "two", extensions);
    openSearchPanel(v);
    const input = field(v, "search") as HTMLInputElement;
    input.value = "one";
    input.dispatchEvent(new Event("change"));
    expect(getSearchQuery(v.state).search).toBe("one");
    press(input, { key: "Enter", keyCode: 13 });
    expect(v.state.selection.main.from).toBe(8);
    press(input, { key: "Enter", keyCode: 13, shiftKey: true });
    expect(v.state.selection.main.from).toBe(0);
  });

  it("has nothing to replace with in a read-only note", () => {
    const v = open(doc, "two", [extensions, EditorState.readOnly.of(true)]);
    openSearchPanel(v);
    expect(field(v, "replace")).toBeNull();
    expect(field(v, "case")).not.toBeNull();
  });
});
