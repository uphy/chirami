// @vitest-environment jsdom
//
// What the editor shows after Tab / Shift+Tab on a nested list. The rest of the
// suite is pure logic; these need a real EditorView, because the bugs are in
// the rendered lines while the document itself is correct.
import { afterEach, describe, expect, it } from "vitest";
import { markdown } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { ensureSyntaxTree, indentUnit } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { dedentListItem, indentListItem } from "./extensions/editingCommands";
import { livePreview } from "./extensions/livePreview";
import { orderedListRenumber } from "./extensions/orderedListRenumber";

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
});

/** Editor with the caret at the end of the line that contains `at`. */
function open(doc: string, at: string): EditorView {
  const index = doc.indexOf(at);
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.indexOf("\n", index) },
    extensions: [
      indentUnit.of("\t"),
      EditorState.tabSize.of(3),
      yamlFrontmatter({ content: markdown({ extensions: [GFM] }) }),
      livePreview,
      orderedListRenumber,
    ],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  view = new EditorView({ state, parent: document.body });
  return view;
}

/** Text of each rendered line, without indentation and list markers. */
function shownLines(v: EditorView): string[] {
  return Array.from(v.contentDOM.querySelectorAll(":scope > .cm-line"), (line) =>
    (line.textContent ?? "").replace(/^[\s•-]+/, ""));
}

describe("rendered lines after Tab / Shift+Tab", () => {
  const doc = "- a\n\t- b1\n\t- b2\n\t\t- c\n\t\t\t- d\n- f\n";
  const all = ["a", "b1", "b2", "c", "d", "f", ""];

  it("keeps every line on screen when an item with children is indented", () => {
    const v = open(doc, "b2");
    indentListItem(v);
    expect(v.state.doc.toString()).toBe("- a\n\t- b1\n\t\t- b2\n\t\t\t- c\n\t\t\t\t- d\n- f\n");
    expect(shownLines(v)).toEqual(all);
  });

  it("shows the original lines again after Tab and Shift+Tab", () => {
    const v = open(doc, "b2");
    indentListItem(v);
    dedentListItem(v);
    expect(v.state.doc.toString()).toBe(doc);
    expect(shownLines(v)).toEqual(all);
  });
});

describe("rendered bullets", () => {
  it("shows bullets for lists nested with four spaces", () => {
    const v = open("- a\n    - b\n        - c\n- f\n", "f");
    expect(v.contentDOM.querySelectorAll(".cm-bullet-widget")).toHaveLength(4);
  });

  it("shows checkboxes and top-level bullets that are indented further than needed", () => {
    const v = open(" - a\n\t- [ ] b\n        - [x] c\n- f\n", "f");
    expect(v.contentDOM.querySelectorAll(".cm-bullet-widget")).toHaveLength(2);
    expect(v.contentDOM.querySelectorAll(".cm-checkbox-gutter input")).toHaveLength(2);
    expect(shownLines(v)).toEqual(["a", "b", "c", "f", ""]);
  });

  it("indents items of the same level equally, however the file indents them", () => {
    const v = open("- a\n  - b\n- c\n    - d\n- e\n\t- f\n- g\n", "g");
    const indents = Array.from(v.contentDOM.querySelectorAll<HTMLElement>(".cm-list-item"), (line) =>
      line.style.getPropertyValue("--list-indent"));
    expect(new Set([0, 2, 4, 6].map((i) => indents[i])).size).toBe(1);
    expect(new Set([1, 3, 5].map((i) => indents[i])).size).toBe(1);
    expect(indents[1]).not.toBe(indents[0]);
  });
});
