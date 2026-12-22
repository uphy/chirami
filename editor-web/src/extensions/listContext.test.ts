import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { contentOffset, listLineAt, parsePastedList } from "./listContext";

function state(doc: string): EditorState {
  const s = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), EditorState.tabSize.of(3)] });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
}

describe("parsePastedList", () => {
  it("returns depths for a pure list, normalizing space indentation", () => {
    expect(parsePastedList("- x\n- y\n  - z\n    - w\n")).toEqual([
      { depth: 0, text: "- x" },
      { depth: 0, text: "- y" },
      { depth: 1, text: "- z" },
      { depth: 2, text: "- w" },
    ]);
  });

  it("returns null when any line is not a list item", () => {
    expect(parsePastedList("- x\nplain")).toBeNull();
    expect(parsePastedList("just text")).toBeNull();
  });
});

describe("listLineAt", () => {
  it("finds marker, indent and content start (after a task box)", () => {
    const s = state("- a\n\t- [ ] task\n");
    const item = listLineAt(s, s.doc.line(2));
    expect(item?.indent).toBe("\t");
    expect(item?.marker).toBe("-");
    expect(s.sliceDoc(item!.contentStart, s.doc.line(2).to)).toBe("task");
  });

  it("returns null for non-list lines", () => {
    const s = state("para\n");
    expect(listLineAt(s, s.doc.line(1))).toBeNull();
  });
});

describe("contentOffset", () => {
  it("measures where the text of an item starts, with four-column tab stops", () => {
    expect(contentOffset("", "- a")).toBe(2);
    expect(contentOffset("\t", "10. a")).toBe(4);
    expect(contentOffset("  ", "-   a")).toBe(4);
    expect(contentOffset("", "-\ta")).toBe(4);
  });

  it("counts one space after the marker of an empty item or indented code", () => {
    expect(contentOffset("", "- ")).toBe(2);
    expect(contentOffset("", "-")).toBe(2);
    expect(contentOffset("", "-       code")).toBe(2);
  });
});
