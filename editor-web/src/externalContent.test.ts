import { describe, expect, it } from "vitest";
import { history, undo } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { externalContentTransaction } from "./externalContent";

function update(doc: string, text: string, anchor: number, head = anchor) {
  const state = EditorState.create({ doc, selection: { anchor, head } });
  return state.update(externalContentTransaction(state, text));
}

describe("external content selection", () => {
  it("follows unchanged text when lines are inserted above the caret", () => {
    const tr = update("one\ntwo\nthree", "new\none\ntwo\nthree", 6);
    expect(tr.state.selection.main.head).toBe(10);
    expect(tr.state.doc.toString()).toBe("new\none\ntwo\nthree");
    expect(tr.annotation(Transaction.addToHistory)).toBe(false);
    expect(tr.isUserEvent("external")).toBe(true);
  });

  it("follows unchanged text when preceding lines are removed", () => {
    expect(update("one\ntwo\nthree", "two\nthree", 6).state.selection.main.head).toBe(2);
  });

  it("leaves the caret in place for edits after it or identical content", () => {
    expect(update("one\ntwo", "one\nchanged", 2).state.selection.main.head).toBe(2);
    expect(update("one\ntwo", "one\ntwo", 5).state.selection.main.head).toBe(5);
  });

  it("preserves the relative line and column within rewritten text", () => {
    expect(update("aaa\nbbbbb\nccc", "xxx\nyyyyy\nzzz", 7).state.selection.main.head).toBe(7);
    expect(update("aaa\nbbbbb\nccc", "xxx\ny\nzzz", 8).state.selection.main.head).toBe(5);
  });

  it("clamps positions when the current line or whole document disappears", () => {
    expect(update("aaa\nbbbbb\nccc", "x", 8).state.selection.main.head).toBe(1);
    expect(update("aaa\nbbbbb\nccc", "", 8).state.selection.main.head).toBe(0);
  });

  it("preserves selection direction and both endpoints", () => {
    const selection = update("one\ntwo\nthree", "new\none\ntwo\nthree", 7, 4).state.selection.main;
    expect([selection.anchor, selection.head]).toEqual([11, 8]);
  });

  it("uses CodeMirror positions for CRLF and Japanese text", () => {
    const tr = update("あいう\nかきく", "追加\r\nあいう\r\nかきく", 5);
    expect(tr.state.selection.main.head).toBe(8);
    expect(tr.state.doc.toString()).toBe("追加\nあいう\nかきく");
  });
});

describe("undo after an external change", () => {
  // Undo has to keep working on the text the external change did not touch.
  function undoAfterExternal(before: string, edit: { from: number; to: number; insert?: string }): string {
    let state = EditorState.create({ doc: before, extensions: [history()] });
    const dispatch = (tr: Transaction) => { state = tr.state; };
    dispatch(state.update({ changes: edit, userEvent: "input.indent" }));
    dispatch(state.update(externalContentTransaction(state, state.doc.toString() + "- added elsewhere\n")));
    undo({ state, dispatch });
    return state.doc.toString();
  }

  it("restores a removed indentation in place", () => {
    expect(undoAfterExternal("- a\n\t- b\n- c\n", { from: 4, to: 5 })).toBe("- a\n\t- b\n- c\n- added elsewhere\n");
  });

  it("undoes a replaced selection without moving the old text", () => {
    let state = EditorState.create({ doc: "head\nold\ntail", selection: { anchor: 5, head: 8 }, extensions: [history()] });
    const dispatch = (tr: Transaction) => { state = tr.state; };
    dispatch(state.update(state.replaceSelection("new"), { userEvent: "input.paste" }));
    dispatch(state.update(externalContentTransaction(state, "head\nnew\ntail\nadded")));
    undo({ state, dispatch });
    expect(state.doc.toString()).toBe("head\nold\ntail\nadded");
  });

  it("works between two places that changed, and on a single line", () => {
    let state = EditorState.create({ doc: "- a\n- b\n- c", extensions: [history()] });
    const dispatch = (tr: Transaction) => { state = tr.state; };
    dispatch(state.update({ changes: { from: 4, insert: "\t" }, userEvent: "input.indent" }));
    dispatch(state.update(externalContentTransaction(state, "- first\n- a!\n\t- b\n- c\n- last")));
    undo({ state, dispatch });
    expect(state.doc.toString()).toBe("- first\n- a!\n- b\n- c\n- last");

    state = EditorState.create({ doc: "one", extensions: [history()] });
    dispatch(state.update({ changes: { from: 0, insert: "x" }, userEvent: "input.type" }));
    dispatch(state.update(externalContentTransaction(state, "above\nxone\nbelow")));
    undo({ state, dispatch });
    expect(state.doc.toString()).toBe("above\none\nbelow");
  });

  it("changes nothing for the same text, and never cuts an emoji in two", () => {
    const state = EditorState.create({ doc: "a😀b" });
    expect(state.update(externalContentTransaction(state, "a😀b")).docChanged).toBe(false);
    const inserted: string[] = [];
    state.update(externalContentTransaction(state, "a😁b")).changes.iterChanges((_a, _b, _c, _d, text) => inserted.push(text.toString()));
    expect(inserted).toEqual(["😁"]);
  });

  it("removes an added indentation", () => {
    expect(undoAfterExternal("- a\n- b\n- c\n", { from: 4, to: 4, insert: "\t" })).toBe("- a\n- b\n- c\n- added elsewhere\n");
  });
});
