import { syntaxTree } from "@codemirror/language";
import type { EditorState, Line, TransactionSpec } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { columnAfter, contentOffset, listLineAt } from "./listContext";

// Pasted lists are read by indentation, not with the Markdown parser. People
// nest by two spaces under "1." too, and there Markdown sees no nesting.

interface PastedItem {
  parent: PastedItem | null;
  /** The line from the marker on. */
  text: string;
  /** "-", "*", "+", "." or ")": items next to each other form a list when it is the same. */
  kind: string;
  number: number | null;
  /** Columns where the marker and the item's text start in the pasted text. */
  column: number;
  content: number;
}

type PastedLine =
  | { type: "item"; item: PastedItem }
  /** Any other line. `text` is what is left without the indentation of its block. */
  | { type: "text"; owner: PastedItem | null; raw: string; text: string }
  | { type: "blank" };

const ITEM_RE = /^(?:([-*+])|(\d{1,9})([.)]))(?=[ \t]|$)/;
const RULE_RE = /^([-*_])[ \t]*(?:\1[ \t]*){2,}$/;
const FENCE_RE = /^(?:`{3,}(?=[^`]*$)|~{3,})/;
const HEADING_RE = /^#{1,6}(?:[ \t]|$)/;

function indentOf(line: string): string {
  return /^[ \t]*/.exec(line)![0];
}

/** `line` without its first `columns` columns of whitespace. */
function dropColumns(line: string, columns: number): string {
  let i = 0;
  let column = 0;
  while (column < columns && (line[i] === " " || line[i] === "\t")) {
    column = columnAfter(line[i], column);
    i++;
  }
  return " ".repeat(Math.max(0, column - columns)) + line.slice(i);
}

/** Two spaces are enough to nest, also under a wider marker such as "10.". */
function isInside(item: PastedItem, column: number): boolean {
  return column >= Math.min(item.content, item.column + 2);
}

/** Splits a pasted list into lines and the items they belong to; null when it does not start with a list. */
function parsePastedList(text: string): PastedLine[] | null {
  const lines = text.replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, "").split("\n");
  const indents = lines.filter(line => line.trim() !== "").map(line => columnAfter(indentOf(line)));
  // Lines copied from inside a list are all indented.
  const common = Math.min(...indents);

  const out: PastedLine[] = [];
  const stack: PastedItem[] = [];
  const parents = new Set<PastedItem>();
  let fence = null as { marker: string; owner: PastedItem | null; columns: number } | null;
  // Columns to take off the lines of the current paragraph.
  let blockColumns: number | null = null;
  let inParagraph = false;
  let afterBlank = false;

  const fenceOpenedBy = (body: string, owner: PastedItem | null, columns: number) => {
    const marker = FENCE_RE.exec(body)?.[0];
    return marker ? { marker, owner, columns } : null;
  };

  for (const raw of lines) {
    const body = raw.trim();
    if (fence) {
      out.push({ type: "text", owner: fence.owner, raw, text: dropColumns(raw, fence.columns) });
      if (body.startsWith(fence.marker) && /^(`+|~+)$/.test(body)) fence = null;
      continue;
    }
    if (body === "") {
      out.push({ type: "blank" });
      afterBlank = true;
      continue;
    }

    const indent = indentOf(raw);
    const column = columnAfter(indent);
    const last = stack[stack.length - 1];
    const isCode = afterBlank && last !== undefined && column >= last.content + 4;
    const isRule = RULE_RE.test(body);
    const mark = isCode || isRule ? null : ITEM_RE.exec(raw.slice(indent.length));
    if (mark) {
      while (stack.length > 0 && !isInside(stack[stack.length - 1], column)) stack.pop();
      const kind = mark[1] ?? mark[3];
      const number = mark[2] === undefined ? null : parseInt(mark[2], 10);
      const above = stack[stack.length - 1];
      // "1. a" and "  2. b": counting on means the same level.
      if (above && number !== null && above.kind === kind && above.number === number - 1 && column < above.content && !parents.has(above)) {
        stack.pop();
      }
      const parent = stack[stack.length - 1] ?? null;
      const itemText = raw.slice(indent.length);
      const content = column + contentOffset(" ".repeat(column), itemText);
      const item: PastedItem = { parent, text: itemText, kind, number, column, content };
      if (parent) parents.add(parent);
      stack.push(item);
      out.push({ type: "item", item });
      fence = fenceOpenedBy(itemText.slice(mark[0].length).trim(), item, content);
      blockColumns = null;
      inParagraph = true;
    } else {
      if (out.length === 0) return null;
      const startsBlock = isRule || HEADING_RE.test(body) || FENCE_RE.test(body) || body.startsWith(">");
      if (afterBlank || !inParagraph || startsBlock) {
        while (stack.length > 0 && !isInside(stack[stack.length - 1], column)) stack.pop();
        blockColumns = null;
      }
      const owner = stack[stack.length - 1] ?? null;
      const start = owner ? owner.content : common;
      blockColumns ??= column < start + 4 ? column : start;
      out.push({ type: "text", owner, raw, text: dropColumns(raw, blockColumns) });
      fence = fenceOpenedBy(body, owner, blockColumns);
      inParagraph = !fence && !isRule && !HEADING_RE.test(body);
    }
    afterBlank = false;
  }
  return out[0]?.type === "item" ? out : null;
}

/** Writes the pasted list with tabs, its top level indented by `base`. */
function renderPastedList(lines: PastedLine[], base: string, lineBreak: string): string {
  const indents = new Map<PastedItem | null, string>();
  const lastChild = new Map<PastedItem | null, PastedItem>();
  const textColumn = (item: PastedItem) => {
    const indent = indents.get(item)!;
    return columnAfter(indent) + contentOffset(indent, item.text);
  };

  /** Blank lines between items are dropped, unless the next item would then join the text above. */
  const startsOwnList = (item: PastedItem) => {
    const previous = lastChild.get(item.parent);
    return previous ? previous.kind !== item.kind : item.number !== null && item.number !== 1;
  };

  const out: string[] = [];
  let blanks = 0;
  let previous: PastedLine | null = null;
  for (const line of lines) {
    if (line.type === "blank") {
      blanks++;
      continue;
    }
    if (line.type === "item" && previous?.type === "item") {
      blanks = blanks > 0 && startsOwnList(line.item) ? 1 : 0;
    }
    for (; blanks > 0; blanks--) out.push("");
    previous = line;

    if (line.type === "item") {
      const { item } = line;
      let indent = base;
      if (item.parent) {
        indent = indents.get(item.parent) + "\t";
        while (columnAfter(indent) < textColumn(item.parent)) indent += "\t";
      }
      indents.set(item, indent);
      lastChild.set(item.parent, item);
      out.push(indent + item.text);
    } else if (line.raw.trim() === "") {
      out.push("");
    } else if (line.owner && textColumn(line.owner) !== line.owner.content) {
      const indent = indents.get(line.owner)!;
      out.push(indent + " ".repeat(textColumn(line.owner) - columnAfter(indent)) + line.text);
    } else {
      out.push(line.owner ? line.raw : base + line.text);
    }
  }
  return out.join(lineBreak);
}

function enclosingItem(state: EditorState, pos: number): SyntaxNode | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1);
  while (node && node.name !== "ListItem") node = node.parent;
  return node;
}

/** Indentation that keeps a new line in the same list item as the text at `line`, or "". */
function continuationIndent(state: EditorState, line: Line): string {
  const item = listLineAt(state, line);
  if (item) return item.indent + " ".repeat(contentOffset(item.indent, line.text.slice(item.indent.length)));
  const indent = indentOf(line.text);
  let above = line;
  while (above.text.trim() === "" && above.number > 1) above = state.doc.line(above.number - 1);
  return enclosingItem(state, above.from + indentOf(above.text).length) ? indent : "";
}

/** Whether an item written at `indent` right below `line` continues an ordered list like `item`. */
function continuesOrderedList(state: EditorState, line: Line, indent: string, item: PastedItem): boolean {
  let node = enclosingItem(state, line.from + indentOf(line.text).length);
  for (; node; node = node.parent) {
    if (node.name !== "ListItem") continue;
    const above = listLineAt(state, state.doc.lineAt(node.from));
    if (above?.ordered && above.marker.endsWith(item.kind) && columnAfter(above.indent) === columnAfter(indent)) return true;
  }
  return false;
}

/**
 * Markdown reads "3. x" right below text as more text. Returns the line break
 * for an empty line above such a list.
 */
function spaceAbove(state: EditorState, line: Line | null, indent: string, list: PastedLine[]): string {
  const first = list[0].type === "item" ? list[0].item : null;
  if (!first || first.number === null || first.number === 1 || !line || line.text.trim() === "") return "";
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(line.to, -1);
  while (node && node.name !== "Paragraph" && node.name !== "Task") node = node.parent;
  return node && !continuesOrderedList(state, line, indent, first) ? state.lineBreak : "";
}

/**
 * Pastes `pasted` where a plain insertion would break the list around the
 * cursor; null when a plain insertion is fine.
 *
 * A list is rewritten with tabs (Chirami's indent unit) and moved to the level
 * of the item at the cursor:
 * - an empty item (`- ` only) is replaced by the pasted list;
 * - at the end of a non-empty item the list goes on the following lines;
 * - on an empty line the list is inserted at that line's indentation.
 *
 * Other text with several lines stays in the item it is pasted into.
 */
export function listPasteTransaction(state: EditorState, pasted: string): TransactionSpec | null {
  if (state.selection.ranges.length > 1) return null;
  const text = pasted.replace(/\r\n?/g, "\n");
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  const lastLine = state.doc.lineAt(to);
  const item = listLineAt(state, line);
  const before = state.sliceDoc(line.from, from);
  const after = state.sliceDoc(to, lastLine.to);
  const replace = (start: number, end: number, insert: string, suffix = ""): TransactionSpec => ({
    changes: { from: start, to: end, insert: insert + suffix },
    selection: { anchor: start + insert.length },
    scrollIntoView: true,
    userEvent: "input.paste",
  });

  const list = parsePastedList(text);
  if (list) {
    const render = (indent: string) => renderPastedList(list, indent, state.lineBreak);
    const lineAbove = line.number > 1 ? state.doc.line(line.number - 1) : null;
    const renderBelowLineAbove = (indent: string) => spaceAbove(state, lineAbove, indent, list) + render(indent);
    if (item && from >= item.contentStart) {
      const atStart = state.sliceDoc(item.contentStart, from).trim() === "";
      const atEnd = after.trim() === "";
      if (atStart) return replace(line.from, atEnd ? lastLine.to : to, renderBelowLineAbove(item.indent));
      if (atEnd) {
        return replace(from, lastLine.to, state.lineBreak + spaceAbove(state, line, item.indent, list) + render(item.indent));
      }
      return replace(from, to, render(item.indent).slice(item.indent.length));
    }
    if (item && item.contentStart >= line.to && from === to) {
      return replace(line.from, line.to, renderBelowLineAbove(item.indent));
    }
    if (before.trim() !== "") return null;
    // Whole lines: keep the line that follows on a line of its own.
    const wholeLines = from < to && to === lastLine.from;
    if (item && (wholeLines || (from === to && after !== ""))) {
      return replace(line.from, to, renderBelowLineAbove(item.indent), state.lineBreak + (wholeLines ? "" : before));
    }
    const suffix = after.trim() !== "" && text.endsWith("\n") ? state.lineBreak : "";
    return replace(line.from, after.trim() === "" ? lastLine.to : to, renderBelowLineAbove(item ? item.indent : before), suffix);
  }

  if (!text.includes("\n") || (item && from < item.contentStart)) return null;
  const indent = continuationIndent(state, line);
  if (indent === "") return null;
  // In front of a tab the spaces change nothing, so leave them out.
  const tabs = indent.replace(/ +$/, "");
  const beforeTab = columnAfter(tabs + "\t") === columnAfter(indent + "\t") ? tabs : indent;
  const aligned = text.split("\n").map((l, i) => {
    if (i === 0) return l;
    if (l.trim() === "") return "";
    return (l.startsWith("\t") ? beforeTab : indent) + l;
  });
  return replace(from, to, aligned.join(state.lineBreak));
}
