import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { listPasteTransaction } from "./listPaste";
import { orderedListRenumber } from "./orderedListRenumber";

/**
 * Pastes `text` at the "|" in `doc`, or over the text between "⟦" and "⟧";
 * null when the list handling leaves it to a plain insertion.
 */
function pasteList(doc: string, text: string): string | null {
  const anchor = doc.search(/[|⟦]/);
  const head = Math.max(anchor, doc.indexOf("⟧") - 1);
  const state = EditorState.create({
    doc: doc.replace(/[|⟦⟧]/g, ""),
    selection: { anchor, head },
    extensions: [markdown({ base: markdownLanguage }), orderedListRenumber],
  });
  const spec = listPasteTransaction(state, text);
  return spec ? state.update(spec).state.doc.toString() : null;
}

describe("pasting a list: nesting", () => {
  it.each([
    ["2 spaces", "- a\n  - b\n    - c\n- d\n"],
    ["4 spaces", "- a\n    - b\n        - c\n- d"],
    ["CRLF line breaks", "- a\r\n  - b\r\n    - c\r\n- d\r\n"],
    ["indented as a whole", "    - a\n        - b\n            - c\n    - d"],
    ["blank lines between the items", "- a\n\n  - b\n\n    - c\n\n- d"],
  ])("rewrites %s with tabs", (_name, text) => {
    expect(pasteList("|", text)).toBe("- a\n\t- b\n\t\t- c\n- d");
  });

  it("keeps 2-space nesting under ordered items", () => {
    expect(pasteList("|", "1. a\n  1. b\n  2. c\n2. d\n  1. e")).toBe("1. a\n\t1. b\n\t2. c\n2. d\n\t1. e");
  });

  it("nests under wide numbers", () => {
    expect(pasteList("|", "9. a\n   - b\n10. c\n   - d")).toBe("9. a\n\t- b\n10. c\n\t- d");
    expect(pasteList("|", "100. a\n     - b")).toBe("100. a\n\t\t- b");
  });

  it("reads numbers that count on as the same level", () => {
    expect(pasteList("|", "1. a\n  2. b\n  3. c")).toBe("1. a\n2. b\n3. c");
  });

  it("accepts a sub-list copied from another place in the note", () => {
    expect(pasteList("- p\n- |", "\t- q\n\t\t- s")).toBe("- p\n- q\n\t- s");
  });

  // Known gap: nothing tells how far the first line was indented.
  it.fails("recovers the indentation cut off the first line of a fragment", () => {
    expect(pasteList("|", "- a\n    - b\n  - c")).toBe("- a\n\t- b\n- c");
  });

  it("keeps a blank line only between different lists", () => {
    expect(pasteList("|", "- a\n\n3. x\n\n4. y")).toBe("- a\n\n3. x\n4. y");
    expect(pasteList("|", "- a\n\n* b")).toBe("- a\n\n* b");
  });
});

describe("pasting a list: other lines in it", () => {
  const nested = (text: string) => pasteList("- p\n\t- |\n- r", text);

  it("moves continuation lines with their item", () => {
    expect(nested("- a\n  more\n  - b")).toBe("- p\n\t- a\n\t  more\n\t\t- b\n- r");
    expect(nested("- a\nlazy\n- b")).toBe("- p\n\t- a\n\t  lazy\n\t- b\n- r");
  });

  it("moves paragraphs, quotes and code with their item", () => {
    expect(nested("- a\n\n  para\n\n  > quote\n- b")).toBe("- p\n\t- a\n\n\t  para\n\n\t  > quote\n\t- b\n- r");
    expect(nested("- a\n  ```js\n  if (x) {\n    - y\n\n  }\n  ```\n  - b"))
      .toBe("- p\n\t- a\n\t  ```js\n\t  if (x) {\n\t    - y\n\n\t  }\n\t  ```\n\t\t- b\n- r");
    expect(nested("- a\n\n      code")).toBe("- p\n\t- a\n\n\t      code\n- r");
  });

  it("keeps text after the list on the level of the list", () => {
    expect(nested("- a\n\npara\n\n- b")).toBe("- p\n\t- a\n\n\tpara\n\n\t- b\n- r");
  });

  it("does not touch lines that already fit", () => {
    const text = "- a: 1\n    b: 2\n\n\tpara\n- c\nlazy";
    expect(pasteList("|", text)).toBe(text);
  });

  it("does not take a rule or indented code for an item", () => {
    expect(pasteList("|", "- a\n\n- - -\n\ntext")).toBe("- a\n\n- - -\n\ntext");
    expect(pasteList("|", "* * *\ntext")).toBeNull();
  });
});

describe("pasting a list: where it goes", () => {
  it("goes below the item when the caret is at its end", () => {
    expect(pasteList("- p\n\t- q|\n- r", "- a\n  - b")).toBe("- p\n\t- q\n\t- a\n\t\t- b\n- r");
  });

  it("stays on the level of the item in the middle of its text", () => {
    expect(pasteList("- p\n\t- q|s", "- a\n- b")).toBe("- p\n\t- q- a\n\t- bs");
  });

  it("goes above the item when the caret is in front of its marker", () => {
    expect(pasteList("- p\n|\t- q", "- a\n- b\n")).toBe("- p\n\t- a\n\t- b\n\t- q");
    expect(pasteList("- p\n\t|- q", "- a")).toBe("- p\n\t- a\n\t- q");
  });

  it("puts an empty line between text and a list that does not start at 1", () => {
    expect(pasteList("- p\n\t- |\n- r", "9. a\n10. b")).toBe("- p\n\n\t9. a\n\t10. b\n- r");
    expect(pasteList("- p|", "3. a")).toBe("- p\n\n3. a");
    expect(pasteList("para\n|", "3. a")).toBe("para\n\n3. a");
    expect(pasteList("# h\n|", "3. a")).toBe("# h\n3. a");
    expect(pasteList("1. p\n\t- q\n2. |", "3. a\n4. b")).toBe("1. p\n\t- q\n2. a\n3. b");
  });

  it("replaces selected text or whole items", () => {
    expect(pasteList("- p\n\t- ⟦q⟧\n- r", "- a\n- b")).toBe("- p\n\t- a\n\t- b\n- r");
    expect(pasteList("- p\n⟦\t- q\n\t- s\n⟧- r", "- a\n- b")).toBe("- p\n\t- a\n\t- b\n- r");
    expect(pasteList("- p\n⟦\t- q\n\t- s⟧\n- r", "- a\n- b")).toBe("- p\n\t- a\n\t- b\n- r");
  });

  it("leaves the middle of a paragraph and quotes alone", () => {
    expect(pasteList("foo|bar", "- a\n- b")).toBeNull();
    expect(pasteList("> |", "- a\n- b")).toBeNull();
  });
});

describe("pasting other text into a list item", () => {
  it("keeps every line in the item", () => {
    expect(pasteList("- p\n\t- q|\n\t- s", "x\ny\n\nz")).toBe("- p\n\t- qx\n\t  y\n\n\t  z\n\t- s");
    expect(pasteList("- p\n\t- |\n\t- s", "Steps\n\n```sh\nnpm ci\n```")).toBe("- p\n\t- Steps\n\n\t  ```sh\n\t  npm ci\n\t  ```\n\t- s");
    expect(pasteList("- p\n  q|\n- r", "x\ny")).toBe("- p\n  qx\n  y\n- r");
  });

  it("writes no spaces in front of tabs", () => {
    expect(pasteList("- p\n- |", "q\n\t- s\nmore")).toBe("- p\n- q\n\t- s\n  more");
  });

  it("leaves a single line, and text outside lists, to a plain insertion", () => {
    expect(pasteList("- p|", "x")).toBeNull();
    expect(pasteList("para|", "x\ny")).toBeNull();
    expect(pasteList("- p\n\npara|", "x\ny")).toBeNull();
  });
});
