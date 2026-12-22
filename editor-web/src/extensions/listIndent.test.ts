import { describe, expect, it } from "vitest";
import { indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { ensureSyntaxTree, indentUnit, syntaxTree } from "@codemirror/language";
import { EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { chiramiKeymap } from "./keymap";
import { listIndentSteps } from "./listIndent";
import { orderedListRenumber } from "./orderedListRenumber";

// Runs the same Tab / Shift-Tab bindings as the editor, without a DOM: the
// commands only read `state` and call `dispatch`.
class Harness {
  state: EditorState;

  constructor(doc: string, from: string, to?: string) {
    const start = doc.indexOf(from);
    const head = doc.indexOf("\n", doc.indexOf(to ?? from));
    this.state = EditorState.create({
      doc,
      selection: { anchor: to === undefined ? head : doc.lastIndexOf("\n", start) + 1, head },
      extensions: [
        indentUnit.of("\t"),
        EditorState.tabSize.of(3),
        yamlFrontmatter({ content: markdown({ extensions: [GFM] }) }),
        orderedListRenumber,
        listIndentSteps,
      ],
    });
    this.parse();
  }

  dispatch = (spec: TransactionSpec): void => {
    this.state = this.state.update(spec).state;
    this.parse();
  };

  press(shift = false): this {
    for (const binding of [...chiramiKeymap, indentWithTab]) {
      if (binding.key !== "Tab") continue;
      const command = shift ? binding.shift : binding.run;
      if (command?.(this as unknown as EditorView)) break;
    }
    return this;
  }

  /** Moves the caret away and back, so that the next key is a command of its own. */
  revisit(): this {
    const selection = this.state.selection;
    this.dispatch({ selection: { anchor: 0 } });
    this.dispatch({ selection });
    return this;
  }

  get doc(): string {
    return this.state.doc.toString();
  }

  /** "name:depth" for every list item, or "name:text" for a line that is not one. */
  outline(): string[] {
    const out: string[] = [];
    for (let n = 1; n <= this.state.doc.lines; n++) {
      const line = this.state.doc.line(n);
      if (line.text.trim() === "") continue;
      const name = /\S+$/.exec(line.text)?.[0];
      const first = line.from + line.text.length - line.text.trimStart().length;
      let depth = 0;
      let isItem = false;
      for (let node = syntaxTree(this.state).resolveInner(first, 1); ; ) {
        if (node.name === "ListItem") {
          if (depth === 0) isItem = node.getChild("ListMark")?.from === first;
          depth++;
        }
        if (!node.parent) break;
        node = node.parent;
      }
      out.push(`${name}:${isItem ? depth - 1 : "text"}`);
    }
    return out;
  }

  private parse(): void {
    ensureSyntaxTree(this.state, this.state.doc.length, 5000);
  }
}

describe("Tab on an item without a previous sibling", () => {
  // There is no item to nest it under. Indenting it anyway makes Markdown read
  // the line, and everything below it, as plain text.
  it("leaves the first child where it is", () => {
    const doc = "- a\n\t- b\n\t\t- c\n- d\n";
    expect(new Harness(doc, "b").press().outline()).toEqual(["a:0", "b:1", "c:2", "d:0"]);
  });

  it("leaves the first item of the list where it is", () => {
    const doc = "- a\n\t- b\n- c\n";
    expect(new Harness(doc, "a").press().outline()).toEqual(["a:0", "b:1", "c:0"]);
  });

  it("does not strand the children when Shift-Tab follows", () => {
    const doc = "- a\n\t- b\n\t\t- c\n\t\t\t- d\n- e\n";
    const h = new Harness(doc, "b").press();
    if (h.doc !== doc) h.press(true);
    expect(h.doc).toBe(doc);
  });

  it("does not nest a list under the list above a paragraph", () => {
    const doc = "- a\n\npara\n\n- b\n";
    expect(new Harness(doc, "b").press().doc).toBe(doc);
  });

  it("nests under the item above even when that is a list of another kind", () => {
    expect(new Harness("- a\n1. b\n", "b").press().doc).toBe("- a\n\t1. b\n");
  });
});

describe("Tab in a space-indented list", () => {
  it("indents a top-level item by one level, like the children already there", () => {
    const h = new Harness("- a\n  - b\n- c\n", "c").press();
    expect(h.outline()).toEqual(["a:0", "b:1", "c:1"]);
    expect(h.doc).toBe("- a\n  - b\n  - c\n");
  });

  it("uses the indentation of the list for the first child of an item", () => {
    expect(new Harness("- a\n    - b\n- c\n- d\n", "d").press().doc).toBe("- a\n    - b\n- c\n    - d\n");
    expect(new Harness("1. a\n   - b\n2. c\n3. d\n", "d").press().doc).toBe("1. a\n   - b\n2. c\n   1. d\n");
  });

  it("uses a tab when nothing in the list is nested yet", () => {
    expect(new Harness("- a\n- b\n", "b").press().doc).toBe("- a\n\t- b\n");
    expect(new Harness("100. a\n101. b\n", "b").press().doc).toBe("100. a\n\t\t1. b\n");
  });
});

describe("Shift-Tab when parent and children are indented differently", () => {
  it("moves space-indented children of a tab-indented parent", () => {
    const h = new Harness("- a\n\t- b\n      - c\n- d\n", "b");
    expect(h.outline()).toEqual(["a:0", "b:1", "c:2", "d:0"]);
    expect(h.press(true).outline()).toEqual(["a:0", "b:0", "c:1", "d:0"]);
  });

  it("does not take along the next item when only its whitespace differs", () => {
    const h = new Harness("- a\n- b\n\t- c\n    - d\n- e\n", "c").press(true);
    expect(h.doc).toBe("- a\n- b\n- c\n    - d\n- e\n");
  });

  it("keeps the items below on their level when the moved item has a wider marker", () => {
    const h = new Harness("- a\n  1. b\n  2. c\n  3. d\n", "b").press(true);
    expect(h.outline()).toEqual(["a:0", "b:0", "c:1", "d:1"]);
  });

  it("keeps lines without indentation that continue the moved item", () => {
    const h = new Harness("- a\n- b\nmore\n\t- c\n", "b").press();
    expect(h.outline()).toEqual(["a:0", "b:1", "more:text", "c:2"]);
  });
});

describe("Shift-Tab on a bullet inside a numbered list", () => {
  // "2." cannot start a list right after a line of text, so the next number
  // becomes a continuation of the moved item.
  it("keeps the following number a list item", () => {
    const h = new Harness("1. a\n\t- b\n2. c\n", "b").press(true);
    expect(h.outline()).toEqual(["a:0", "b:0", "c:0"]);
  });

  it("restarts the numbers below it, and counts on again when it moves back in", () => {
    const h = new Harness("1. a\n\t- b\n2. c\n3. d\n", "b").press(true);
    expect(h.doc).toBe("1. a\n- b\n1. c\n2. d\n");
    expect(h.revisit().press().doc).toBe("1. a\n\t- b\n2. c\n3. d\n");
  });

  it("leaves the numbers alone when a blank line keeps them a list", () => {
    const h = new Harness("1. a\n\t- b\n\n2. c\n", "b").press(true);
    expect(h.doc).toBe("1. a\n- b\n\n2. c\n");
  });
});

describe("the opposite key right after Tab / Shift-Tab", () => {
  const doc = "- a\n\t- b\n\t- c\n\t\t- d\n- e\n";

  it("moves only the lines back that were moved", () => {
    const h = new Harness(doc, "b").press(true);
    expect(h.outline()).toEqual(["a:0", "b:0", "c:1", "d:2", "e:0"]);
    expect(h.press().doc).toBe(doc);
  });

  it("goes back step by step", () => {
    const deep = "- a\n\t- b\n\t\t- c\n\t\t- d\n";
    const h = new Harness(deep, "c").press(true).press(true);
    expect(h.outline()).toEqual(["a:0", "b:1", "c:0", "d:1"]);
    expect(h.press().press().doc).toBe(deep);
  });

  it("restores the numbers and the caret as they were", () => {
    const numbered = "1. a\n\t1. b\n\t1. c\n5. d\n";
    const h = new Harness(numbered, "b");
    const head = h.state.selection.main.head;
    expect(h.press(true).press().doc).toBe(numbered);
    expect(h.state.selection.main.head).toBe(head);
  });

  it("takes the nested items along when something else happened in between", () => {
    const h = new Harness(doc, "b").press(true).revisit().press();
    expect(h.outline()).toEqual(["a:0", "b:1", "c:2", "d:3", "e:0"]);
  });
});

describe("Tab with several items selected", () => {
  it("keeps the nesting inside the selection when markers differ in width", () => {
    const h = new Harness("- a\n- b\n  1. c\n     - d\n- e\n", "b", "d");
    expect(h.outline()).toEqual(["a:0", "b:0", "c:1", "d:2", "e:0"]);
    expect(h.press().outline()).toEqual(["a:0", "b:1", "c:2", "d:3", "e:0"]);
  });

  it("moves only the selected lines", () => {
    expect(new Harness("- a\n- b\n- c\n\t- d\n", "b", "c").press().doc).toBe("- a\n\t- b\n\t- c\n\t- d\n");
  });

  it("stays when there is no item above the selection to nest it under", () => {
    const list = "- a\n\t- b\n- c\n";
    expect(new Harness(list, "a", "c").press().doc).toBe(list);
  });

  it("numbers the moved items in order", () => {
    expect(new Harness("1. a\n2. b\n3. c\n4. d\n", "b", "c").press().doc).toBe("1. a\n\t1. b\n\t2. c\n2. d\n");
  });

  it("moves nested items out when a top-level item is selected with them", () => {
    expect(new Harness("- a\n\t- b\n\t\t- c\n", "a", "c").press(true).doc).toBe("- a\n- b\n\t- c\n");
  });
});

describe("Tab on a list inside a blockquote", () => {
  // Known gap: the whole line moves, quote mark included.
  it.fails("nests the item inside the quote instead of indenting the quote mark", () => {
    const h = new Harness("> - a\n> - b\n", "b").press();
    expect(h.doc.split("\n")[1].startsWith(">")).toBe(true);
    expect(h.outline().length).toBe(2);
  });
});

describe("random nested lists", () => {
  // Deterministic generator, so a failure always shows the same list.
  function randomLists(count: number): string[] {
    let seed = 20261223;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % n;
    };
    return Array.from({ length: count }, () => {
      const unit = ["\t", "  "][next(2)];
      const lines: string[] = [];
      let depth = 0;
      for (let i = 0, n = 3 + next(7); i < n; i++) {
        depth = i === 0 ? 0 : next(Math.min(depth + 1, 4) + 1);
        lines.push(`${unit.repeat(depth)}- ${["", "[ ] "][next(2)]}i${i}`);
      }
      return lines.join("\n") + "\n";
    });
  }

  it("restores the document with Shift-Tab after Tab, and never turns an item into text", () => {
    const failures: string[] = [];
    let checked = 0;
    for (const doc of randomLists(300)) {
      for (const line of doc.trimEnd().split("\n")) {
        const name = line.slice(line.lastIndexOf(" ") + 1);
        const h = new Harness(doc, name).press();
        checked++;
        const lost = h.outline().filter((entry) => entry.endsWith(":text"));
        if (lost.length > 0) failures.push(`${name} loses ${lost.join(" ")} in ${JSON.stringify(doc)}`);
        else if (h.doc !== doc && h.revisit().press(true).doc !== doc) failures.push(`${name} not restored in ${JSON.stringify(doc)}`);
      }
    }
    expect(checked).toBeGreaterThan(1000);
    expect({ count: failures.length, first: failures.slice(0, 3) }).toEqual({ count: 0, first: [] });
  });
});
