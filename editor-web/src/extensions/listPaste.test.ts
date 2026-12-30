import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { describe, expect, it } from "vitest";
import { codePasteTransaction, listPasteTransaction } from "./listPaste";
import { orderedListRenumber } from "./orderedListRenumber";
import { parsed } from "./testState";

/**
 * Pastes `text` at the "|" in `doc`, or over the text between "⟦" and "⟧";
 * null when the list handling leaves it to a plain insertion.
 */
function pasteList(doc: string, text: string): string | null {
  const anchor = doc.search(/[|⟦]/);
  const head = Math.max(anchor, doc.indexOf("⟧") - 1);
  const state = parsed(EditorState.create({
    doc: doc.replace(/[|⟦⟧]/g, ""),
    selection: { anchor, head },
    extensions: [markdown({ base: markdownLanguage }), orderedListRenumber],
  }));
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

  it.each([
    ["2 spaces", "- a\n    - b\n      - c\n    - d\n  - e"],
    ["4 spaces", "- a\n        - b\n            - c\n        - d\n    - e"],
    ["tabs", "- a\n\t\t- b\n\t\t\t- c\n\t\t- d\n\t- e"],
  ])("recovers the indentation cut off the first line of a fragment: %s", (_name, text) => {
    expect(pasteList("|", text)).toBe("- a\n\t- b\n\t\t- c\n\t- d\n- e");
    expect(pasteList("- p\n\t- |\n- r", text)).toBe("- p\n\t- a\n\t\t- b\n\t\t\t- c\n\t\t- d\n\t- e\n- r");
  });

  it("reads a fragment that ends further out than it starts", () => {
    expect(pasteList("|", "- a\n      - b\n    - c\n  - d\n- e")).toBe("- a\n\t- b\n- c\n- d\n- e");
  });

  it("does not guess when nothing tells that indentation is missing", () => {
    expect(pasteList("|", "- a\n    - b\n        - c\n    - d")).toBe("- a\n\t- b\n\t\t- c\n\t- d");
    expect(pasteList("|", "- a\n   - b\n  - c")).toBe("- a\n\t- b\n\t- c");
    expect(pasteList("|", "- a\n    - b\n\n  text")).toBe("- a\n\t- b\n\n  text");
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

  it("leaves the middle of a paragraph alone", () => {
    expect(pasteList("foo|bar", "- a\n- b")).toBeNull();
  });

  // Markdown reads an empty item right below a line of text as part of that text.
  it("replaces an empty item right below a numbered item or text", () => {
    expect(pasteList("1. p\n- |", "- a\n  - b")).toBe("1. p\n- a\n\t- b");
    expect(pasteList("1. p\n- |", "1. a\n2. b")).toBe("1. p\n2. a\n3. b");
    expect(pasteList("1. p\n\t- |\n2. q", "- a\n- b")).toBe("1. p\n\t- a\n\t- b\n2. q");
    expect(pasteList("1. p\n\t- [ ] |", "- a")).toBe("1. p\n\t- a");
    expect(pasteList("- p\n\t1. |", "1. a\n2. b")).toBe("- p\n\t1. a\n\t2. b");
    expect(pasteList("para\n- |", "- a")).toBe("para\n- a");
    expect(pasteList("para\n- |", "3. a")).toBe("para\n\n3. a");
    expect(pasteList("> 1. p\n> - |", "- a\n- b")).toBe("> 1. p\n> - a\n> - b");
    expect(pasteList("> 1. p\n>    - |\n> 2. q", "- a\n- b")).toBe("> 1. p\n>    - a\n>    - b\n> 2. q");
    expect(pasteList("> > para\n> > - |", "- a\n- b")).toBe("> > para\n> > - a\n> > - b");
  });
});

describe("pasting a list: the numbered item below", () => {
  // Right below "- a", Markdown reads "2. q" as more text of that item.
  it("stays an item below bullets, starting over at 1", () => {
    expect(pasteList("1. p|\n2. q\n3. r", "- a\n  - b")).toBe("1. p\n- a\n\t- b\n1. q\n2. r");
    expect(pasteList("1. |\n2. q", "- a")).toBe("- a\n1. q");
    expect(pasteList("- p\n\t1. q\n\t2. |\n\t3. r\n\t\t- s", "- a")).toBe("- p\n\t1. q\n\t- a\n\t1. r\n\t\t- s");
    expect(pasteList("> 1. p|\n> 2. q", "- a")).toBe("> 1. p\n> - a\n> 1. q");
    expect(pasteList("1. p\n|2. q", "- a")).toBe("1. p\n- a\n1. q");
    expect(pasteList("1. p|x\n2. q", "- a\n- b")).toBe("1. p- a\n- bx\n1. q");
    expect(pasteList("1. p\n⟦2. q\n⟧3. r", "- a\n")).toBe("1. p\n- a\n1. r");
  });

  it("goes on counting when the list does", () => {
    expect(pasteList("1. p|\n2. q", "1. a")).toBe("1. p\n2. a\n3. q");
    expect(pasteList("1. p\n\t- |\n2. q", "- a")).toBe("1. p\n\t- a\n2. q");
    expect(pasteList("1. p|\n\n2. q", "- a")).toBe("1. p\n- a\n\n2. q");
    expect(pasteList("- p|\n- q", "- a")).toBe("- p\n- a\n- q");
  });
});

describe("pasting into a quote", () => {
  it("puts the quote marks in front of every line", () => {
    expect(pasteList("> |", "x\ny\n\nz")).toBe("> x\n> y\n>\n> z");
    expect(pasteList("> q|\n> r", "x\ny")).toBe("> qx\n> y\n> r");
    expect(pasteList("> q|r", "x\n")).toBe("> qx\n> r");
    expect(pasteList(">|", "x\ny")).toBe(">x\n> y");
    expect(pasteList("> > |", "x\ny")).toBe("> > x\n> > y");
    expect(pasteList("- p\n  > |", "x\ny")).toBe("- p\n  > x\n  > y");
    expect(pasteList("> ⟦q\n> r⟧\n> s", "x\ny")).toBe("> x\n> y\n> s");
    expect(pasteList("> ⟦q\n⟧> s", "x\ny\n")).toBe("> x\n> y\n> s");
  });

  it("keeps the lines in the list item at the cursor", () => {
    expect(pasteList("> - p|\n> - r", "x\n\ny")).toBe("> - px\n>\n>   y\n> - r");
  });

  it("moves a list to the level of the item at the cursor", () => {
    expect(pasteList("> |", "- a\n  - b\n    more\n- c")).toBe("> - a\n> \t- b\n> \t  more\n> - c");
    expect(pasteList("> - p\n> \t- |\n> - r", "- a\n  - b")).toBe("> - p\n> \t- a\n> \t\t- b\n> - r");
    expect(pasteList("> - p|\n> - r", "1. a\n   - b")).toBe("> - p\n> 1. a\n> \t\t- b\n> - r");
    expect(pasteList("> |- r", "- a\n- b")).toBe("> - a\n> - b\n> - r");
    expect(pasteList("> para\n> |", "3. a")).toBe("> para\n>\n> 3. a");
    expect(pasteList("> q|", "- a\n- b")).toBe("> q- a\n> - b");
  });

  it("does not repeat the quote marks of text copied from a quote", () => {
    expect(pasteList("> |", "x\n> y\n>\n> z")).toBe("> x\n> y\n>\n> z");
    expect(pasteList("> |", "> x\n> y")).toBe("> x\n> y");
    expect(pasteList("> |", "x\n> > y")).toBe("> x\n> y");
    expect(pasteList("> > |", "x\n> y")).toBe("> > x\n> > y");
    expect(pasteList("> |", "> > x\n> > y")).toBe("> > x\n> > y");
    expect(pasteList("> - |", "- a\n> \t- b\n> - c")).toBe("> - a\n> \t- b\n> - c");
  });

  it("leaves a single line, and a cursor in front of the quote marks, to a plain insertion", () => {
    expect(pasteList("> |", "x")).toBeNull();
    expect(pasteList("|> q", "x\ny")).toBeNull();
  });
});

describe("pasting into a code block", () => {
  /** Like `pasteList`, for the innermost code at the cursor. */
  function pasteCode(doc: string, text: string): string | null {
    const anchor = doc.search(/[|⟦]/);
    const head = Math.max(anchor, doc.indexOf("⟧") - 1);
    const state = parsed(EditorState.create({ doc: doc.replace(/[|⟦⟧]/g, ""), selection: { anchor, head }, extensions: [markdown({ base: markdownLanguage })] }));
    let code: SyntaxNode | null = null;
    syntaxTree(state).iterate({
      from: anchor,
      to: anchor,
      enter: (node) => {
        if (/^(FencedCode|CodeBlock|InlineCode)$/.test(node.name)) code = node.node;
      },
    });
    const spec = codePasteTransaction(state, text, code!);
    return spec ? state.update(spec).state.doc.toString() : null;
  }
  const script = "if x; then\n  y\n\nfi";

  it("keeps every line in a block inside a list item", () => {
    expect(pasteCode("- p\n\t```sh\n\t|\n\t```\n\t- s\n- r", script)).toBe("- p\n\t```sh\n\tif x; then\n\t  y\n\n\tfi\n\t```\n\t- s\n- r");
    expect(pasteCode("- p\n  ```sh\n  a|b\n  ```", "x\n\ty\n")).toBe("- p\n  ```sh\n  ax\n  \ty\n  b\n  ```");
    expect(pasteCode("- ```sh\n  a|\n  ```", "x\ny")).toBe("- ```sh\n  ax\n  y\n  ```");
  });

  it("indents the first line too when the line at the cursor is empty", () => {
    expect(pasteCode("- p\n\t```sh\n|\n\t```", "x\ny")).toBe("- p\n\t```sh\n\tx\n\ty\n\t```");
    expect(pasteCode("- p\n\t```sh\n|\ta\n\t```", "x\ny\n")).toBe("- p\n\t```sh\n\tx\n\ty\n\ta\n\t```");
  });

  it("adds only the indentation of the block, not that of the code in it", () => {
    expect(pasteCode("- p\n\t```sh\n\t    a|\n\t```", "x\ny")).toBe("- p\n\t```sh\n\t    ax\n\ty\n\t```");
  });

  it("keeps every line in a block inside a quote", () => {
    expect(pasteCode("> ```sh\n> |\n> ```", script)).toBe("> ```sh\n> if x; then\n>   y\n>\n> fi\n> ```");
    expect(pasteCode("- p\n  > ```\n  > |\n  > ```", "x\ny")).toBe("- p\n  > ```\n  > x\n  > y\n  > ```");
  });

  it("keeps every line in an indented block, and in the paragraph around inline code", () => {
    expect(pasteCode("- p\n\n      a|\n- r", "x\ny")).toBe("- p\n\n      ax\n      y\n- r");
    expect(pasteCode("    a|", "x\ny")).toBe("    ax\n    y");
    expect(pasteCode("> `a|b`", "x\ny")).toBe("> `ax\n> yb`");
  });

  it("does not repeat the indentation of code copied from a block like this", () => {
    const block = "- p\n\t```sh\n\tif x\n\t  y\n\tfi\n";
    expect(pasteCode(`${block}\t|\n\t\`\`\``, "\tif x\n\t  y\n\tfi\n")).toBe(`${block}\tif x\n\t  y\n\tfi\n\t\n\t\`\`\``);
    expect(pasteCode(`${block}\t|\n\t\`\`\``, "if x\n\t  y\n\tfi")).toBe(`${block}\tif x\n\t  y\n\tfi\n\t\`\`\``);
    expect(pasteCode("- p\n  ```yaml\n  |\n  ```", "env:\n  A: 1")).toBe("- p\n  ```yaml\n  env:\n    A: 1\n  ```");
  });

  it("leaves a block outside lists and quotes to a plain insertion", () => {
    expect(pasteCode("```\n|\n```", "x\ny")).toBeNull();
    expect(pasteCode("- p\n\t```\n\t|\n\t```", "x")).toBeNull();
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
