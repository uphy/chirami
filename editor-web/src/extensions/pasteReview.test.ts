// Reproductions from the paste review (2026-12-23). Every case is a known
// defect, written as the wanted behavior and marked `it.fails`: when a defect
// is fixed its case starts to fail, and `.fails` should then be removed.
import { history, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, type Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { externalContentTransaction } from "../externalContent";
import { orderedListRenumber } from "./orderedListRenumber";
import { htmlToMarkdown, listPasteTransaction } from "./smartPaste";

/** Pastes `text` at the "|" in `doc`; null when the list handling declines it. */
function pasteList(doc: string, text: string): string | null {
  const caret = doc.indexOf("|");
  const state = EditorState.create({
    doc: doc.replace("|", ""),
    selection: { anchor: caret },
    extensions: [markdown({ base: markdownLanguage }), orderedListRenumber],
  });
  const spec = listPasteTransaction({ state } as EditorView, text);
  return spec ? state.update(spec).state.doc.toString() : null;
}

describe("paste review: plain text lists", () => {
  it.fails("pastes a CRLF list (RangeError: selection outside of document)", () => {
    expect(pasteList("|", "- a\r\n  - b\r\n- c")).toBe("- a\n\t- b\n- c");
  });

  it.fails("keeps 2-space nesting under ordered items", () => {
    expect(pasteList("|", "1. a\n  1. b\n  2. c\n2. d\n  1. e")).toBe("1. a\n\t1. b\n\t2. c\n2. d\n\t1. e");
  });

  it.fails("accepts a list whose lines are all indented by 4 spaces", () => {
    expect(pasteList("|", "    - a\n        - b\n    - c")).toBe("- a\n\t- b\n- c");
  });

  it.fails("accepts a tab-indented sub-list copied from another place in the note", () => {
    expect(pasteList("- p\n- |", "\t- q\n\t\t- s")).toBe("- p\n- q\n\t- s");
  });

  it.fails("recovers the indentation cut off the first line of a fragment", () => {
    expect(pasteList("|", "- a\n    - b\n  - c")).toBe("- a\n\t- b\n- c");
  });

  it.fails("re-indents a list with continuation lines under a nested item", () => {
    expect(pasteList("- p\n\t- |", "- a\n  more\n  - b")).toBe("- p\n\t- a\n\t  more\n\t\t- b");
  });

  it.fails("keeps the blank line that separates a list starting at 3", () => {
    expect(pasteList("|", "- a\n\n3. x\n4. y")).toBe("- a\n\n3. x\n4. y");
  });
});

describe("paste review: HTML", () => {
  it.fails("nests a <ul> that is a direct child of a <ul> (Google Docs, RTF)", () => {
    expect(htmlToMarkdown("<ul><li>a</li><ul><li>b</li></ul><li>c</li></ul>")).toBe("- a\n\t- b\n- c");
  });

  it.fails("writes no non-breaking spaces around inline elements", () => {
    const sp = '<span class="Apple-converted-space">\u00a0</span>';
    expect(htmlToMarkdown(`<p>Run${sp}<code>npm ci</code>${sp}now</p>`)).toBe("Run `npm ci` now");
  });

  it.fails("converts a table without a header row to a Markdown table", () => {
    const html = "<table><tbody><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></tbody></table>";
    expect(htmlToMarkdown(html)).not.toContain("<table");
  });

  it.fails("keeps line breaks of code nested deeper inside <pre>", () => {
    const html = '<pre><div><code class="language-python">def f():\n    return 1\n</code></div></pre>';
    expect(htmlToMarkdown(html)).toBe("```python\ndef f():\n    return 1\n```");
  });

  it.fails("keeps checkboxes that arrive as literal text", () => {
    expect(htmlToMarkdown("<ul><li>[ ] a</li><li>[x] b</li></ul>")).toBe("- [ ] a\n- [x] b");
  });
});

describe("paste review: undo after an external change", () => {
  it.fails("undoes a paste that replaced a selection without moving the old text", () => {
    let state = EditorState.create({ doc: "head\nold\ntail", selection: { anchor: 5, head: 8 }, extensions: [history()] });
    state = state.update(state.replaceSelection("new"), { userEvent: "input.paste" }).state;
    state = state.update(externalContentTransaction(state, "head\nnew\ntail\nadded")).state;
    undo({ state, dispatch: (tr: Transaction) => { state = tr.state; } });
    expect(state.doc.toString()).toBe("head\nold\ntail\nadded");
  });
});
