import { syntaxTree } from "@codemirror/language";
import type { EditorState, Line, TransactionSpec } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import {
  columnAfter,
  contentOffset,
  documentTree,
  ListLine,
  listLineAt,
  openPrefix,
  quoteDepth,
  quotedListLineAt,
  quotePrefix,
} from "./listContext";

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

/** The fence that a trimmed line opens a code block with, or null. */
export function openingFence(body: string): string | null {
  return FENCE_RE.exec(body)?.[0] ?? null;
}

export function closesFence(body: string, fence: string): boolean {
  return body.startsWith(fence) && /^(`+|~+)$/.test(body);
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
  const list = parseListLines(lines);
  const column = list && cutOffColumn(list);
  return column ? parseListLines([" ".repeat(column) + lines[0], ...lines.slice(1)]) : list;
}

/**
 * Copying from the first marker on leaves the indentation in front of it
 * behind: "- a", "    - b", "  - c". Returns the column the first item had, or
 * null when nothing is missing or nothing tells. The first item that comes back
 * out from the level of the second one was on the level of the first.
 */
function cutOffColumn(list: PastedLine[]): number | null {
  const [first, second, ...others] = list.flatMap(line => line.type === "item" ? [line.item] : []);
  if (second?.parent !== first) return null;
  const back = others.find(item => item.column < second.column);
  return back?.parent === first && isInside(back, second.column) ? back.column : null;
}

function parseListLines(lines: string[]): PastedLine[] | null {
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
    const marker = openingFence(body);
    return marker ? { marker, owner, columns } : null;
  };

  for (const raw of lines) {
    const body = raw.trim();
    if (fence) {
      out.push({ type: "text", owner: fence.owner, raw, text: dropColumns(raw, fence.columns) });
      if (closesFence(body, fence.marker)) fence = null;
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
      const startsBlock = isRule || HEADING_RE.test(body) || openingFence(body) !== null || body.startsWith(">");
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

/** Writes the pasted list with tabs behind `prefix`, its top level indented by `indent`. */
function renderPastedList(lines: PastedLine[], prefix: string, topIndent: string, lineBreak: string): string {
  const base = prefix + topIndent;
  const blankLine = prefix.trimEnd();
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
    for (; blanks > 0; blanks--) out.push(blankLine);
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
      out.push(blankLine);
    } else if (line.owner && (prefix !== "" || textColumn(line.owner) !== line.owner.content)) {
      const indent = indents.get(line.owner)!;
      out.push(indent + " ".repeat(textColumn(line.owner) - columnAfter(indent)) + line.text);
    } else {
      out.push(line.owner ? line.raw : base + line.text);
    }
  }
  return out.join(lineBreak);
}

/** Where the text of a line starts, behind its quote marks and indentation. */
function textStart(state: EditorState, line: Line): number {
  const { length } = quotePrefix(state, line);
  return line.from + length + indentOf(line.text.slice(length)).length;
}

function enclosingItem(state: EditorState, pos: number): SyntaxNode | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1);
  while (node && node.name !== "ListItem") node = node.parent;
  return node;
}

type ItemStart = Pick<ListLine, "indent" | "contentStart">;

/**
 * The list item that starts on `line`, behind `prefix`. Markdown takes an empty
 * item right below a line of text for more text ("1. a" and then "- "). To the
 * reader it is an item, so it counts as one here.
 */
function itemStartingAt(state: EditorState, line: Line, prefix: string): ItemStart | null {
  const item = listLineAt(state, line, undefined, prefix);
  if (item) return item;
  const text = line.text.slice(prefix.length);
  const indent = indentOf(text);
  const marker = ITEM_RE.exec(text.slice(indent.length))?.[0];
  const isEmpty = marker && /^[ \t]*(?:\[[ xX]\][ \t]*)?$/.test(text.slice(indent.length + marker.length));
  return isEmpty ? { indent, contentStart: line.to } : null;
}

/** Indentation behind `prefix` that keeps a new line in the same list item as the text at `line`, or "". */
function continuationIndent(state: EditorState, line: Line, prefix: string, item: ItemStart | null): string {
  const text = line.text.slice(prefix.length);
  if (item) return item.indent + " ".repeat(contentOffset(prefix + item.indent, text.slice(item.indent.length)));
  let above = line;
  while (above.number > 1 && above.text.slice(quotePrefix(state, above).length).trim() === "") above = state.doc.line(above.number - 1);
  return enclosingItem(state, textStart(state, above)) ? indentOf(text) : "";
}

/** Whether an item written at `indent` right below `line` continues an ordered list like `item`. */
function continuesOrderedList(state: EditorState, line: Line, indent: string, item: PastedItem): boolean {
  let node = enclosingItem(state, textStart(state, line));
  for (; node; node = node.parent) {
    if (node.name !== "ListItem") continue;
    const above = quotedListLineAt(state, state.doc.lineAt(node.from));
    if (above?.ordered && above.marker.endsWith(item.kind) && columnAfter(above.prefix + above.indent) === columnAfter(indent)) return true;
  }
  return false;
}

/**
 * Markdown reads "3. x" right below text as more text. Whether such a list
 * needs an empty line between it and `line`, written behind `prefix` at `indent`.
 */
function needsSpaceAbove(state: EditorState, line: Line | null, prefix: string, indent: string, list: PastedLine[]): boolean {
  const first = list[0].type === "item" ? list[0].item : null;
  if (!first || first.number === null || first.number === 1 || !line) return false;
  const linePrefix = quotePrefix(state, line);
  if (quoteDepth(linePrefix) < quoteDepth(prefix) || line.text.slice(linePrefix.length).trim() === "") return false;
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(line.to, -1);
  // An empty "- " below text reads as the underline of a heading until the list replaces it.
  const isText = ({ name, to }: SyntaxNode) => name === "Paragraph" || name === "Task" || (name === "SetextHeading2" && to > line.to);
  while (node && !isText(node)) node = node.parent;
  return node !== null && !continuesOrderedList(state, line, prefix + indent, first);
}

const QUOTE_MARK_RE = /^[ \t]*>[ \t]?/;

function withoutQuoteMarks(line: string, depth: number): string {
  let text = line;
  for (let n = 0; n < depth; n++) text = text.replace(QUOTE_MARK_RE, "");
  return text;
}

/**
 * Text copied from a quote carries the quote marks of its lines, except for the
 * first one when it was copied from the middle of that line. Pasted into a
 * quote it gets the marks of its new place, so take off its own.
 */
function withoutOwnQuote(text: string, depth: number): string {
  const [first, ...rest] = text.split("\n");
  const depthOf = (line: string) => {
    let marks = 0;
    for (let left = line; QUOTE_MARK_RE.test(left); left = left.replace(QUOTE_MARK_RE, "")) marks++;
    return marks;
  };
  const common = Math.min(...rest.filter(line => line.trim() !== "").map(depthOf));
  if (!Number.isFinite(common) || common === 0) return text;
  const own = depthOf(first) === 0 ? common : Math.min(common, depth);
  return [withoutQuoteMarks(first, own), ...rest.map(line => withoutQuoteMarks(line, own))].join("\n");
}

function pasteOver(from: number, to: number, insert: string, suffix = ""): TransactionSpec {
  return {
    changes: { from, to, insert: insert + suffix },
    selection: { anchor: from + insert.length },
    scrollIntoView: true,
    userEvent: "input.paste",
  };
}

/**
 * `pasteOver` for a list. Right below "- a", Markdown reads "2. x" as more text
 * of that item; only "1." starts a list there. An item below the paste that
 * would get lost starts over at 1, as after Shift-Tab.
 */
function pasteListOver(state: EditorState, from: number, to: number, list: string, suffix = ""): TransactionSpec {
  const paste = pasteOver(from, to, list, suffix);
  // With a suffix, what is left of the last selected line becomes the line below.
  const lastLine = state.doc.lineAt(to).number;
  const below = suffix ? lastLine : lastLine + 1;
  const item = below <= state.doc.lines ? quotedListLineAt(state, state.doc.line(below)) : null;
  if (!item?.ordered) return paste;

  const pasted = state.update({ changes: paste.changes, filter: false }).state;
  const pastedTo = pasted.doc.lineAt(from + list.length + suffix.length).number;
  const moved = pasted.doc.line(suffix ? pastedTo : pastedTo + 1);
  if (quotedListLineAt(pasted, moved, documentTree(pasted))) return paste;
  const mark = item.line.from + item.prefix.length + item.indent.length;
  const restart = { from: mark, to: mark + item.marker.length, insert: "1" + item.marker.slice(-1) };
  return { ...paste, changes: [{ from, to, insert: list + suffix }, restart] };
}

/** The line a paste starts on, and what it is part of. */
interface Place {
  from: number;
  to: number;
  line: Line;
  /** What new lines start with to stay in the quote around the line; "" outside of one. */
  lead: string;
  /** What the line has in front of the cursor, behind its quote marks. */
  before: string;
  /** What is left of the last selected line behind the paste. */
  after: string;
  /** Whether the selection ends with a line break, so that `after` is a line of its own. */
  wholeLines: boolean;
  item: ItemStart | null;
  prefix: string;
}

function placeOf(state: EditorState): Place {
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  const lastLine = state.doc.lineAt(to);
  const quote = quotePrefix(state, line);
  // In front of the quote marks the paste is not part of the quote.
  const prefix = from >= line.from + quote.trimEnd().length ? quote : "";
  return {
    from,
    to,
    line,
    prefix,
    lead: openPrefix(prefix),
    before: state.sliceDoc(Math.min(from, line.from + prefix.length), from),
    after: state.sliceDoc(to, lastLine.to),
    wholeLines: from < to && to === lastLine.from,
    item: itemStartingAt(state, line, prefix),
  };
}

/** Pastes several lines as they are, each one behind the quote marks and `indent`; null when there are neither. */
function pasteAligned(state: EditorState, place: Place, text: string, indent: string): TransactionSpec | null {
  const { lead } = place;
  if (!text.includes("\n") || lead + indent === "") return null;
  // In front of a tab the spaces change nothing, so leave them out.
  const tabs = indent.replace(/ +$/, "");
  const beforeTab = columnAfter(lead + tabs + "\t") === columnAfter(lead + indent + "\t") ? tabs : indent;
  const lines = text.split("\n");
  const aligned = lines.map((line, i) => {
    if (i === 0) return line;
    if (line.trim() !== "") return lead + (line.startsWith("\t") ? beforeTab : indent) + line;
    if (i < lines.length - 1) return lead.trimEnd();
    if (place.wholeLines) return "";
    return place.after.trim() === "" ? lead : lead + indent;
  });
  return pasteOver(place.from, place.to, aligned.join(state.lineBreak));
}

function unified(pasted: string, prefix: string): string {
  const text = pasted.replace(/\r\n?/g, "\n");
  return prefix ? withoutOwnQuote(text, quoteDepth(prefix)) : text;
}

/**
 * Pastes `pasted` where a plain insertion would break the list or the quote
 * around the cursor; null when a plain insertion is fine.
 *
 * A list is rewritten with tabs (Chirami's indent unit) and moved to the level
 * of the item at the cursor:
 * - an empty item (`- ` only) is replaced by the pasted list;
 * - at the end of a non-empty item the list goes on the following lines;
 * - on an empty line the list is inserted at that line's indentation.
 *
 * Other text with several lines stays in the item it is pasted into. In a quote
 * every line gets the quote marks of the line at the cursor.
 */
export function listPasteTransaction(state: EditorState, pasted: string): TransactionSpec | null {
  if (state.selection.ranges.length > 1) return null;
  const place = placeOf(state);
  const { from, to, line, prefix, lead, before, after, wholeLines, item } = place;
  const text = unified(pasted, prefix);
  const lineEnd = after.trim() === "" ? to + after.length : to;

  const list = parsePastedList(text);
  if (!list) {
    const inFront = item && from < item.contentStart;
    return pasteAligned(state, place, text, inFront ? "" : continuationIndent(state, line, prefix, item));
  }

  const render = (indent: string) => renderPastedList(list, lead, indent, state.lineBreak);
  const renderBelow = (above: Line | null, indent: string) =>
    (needsSpaceAbove(state, above, lead, indent, list) ? lead.trimEnd() + state.lineBreak : "") + render(indent);
  const lineAbove = line.number > 1 ? state.doc.line(line.number - 1) : null;
  if (item && from >= item.contentStart) {
    const atStart = state.sliceDoc(item.contentStart, from).trim() === "";
    if (atStart) return pasteListOver(state, line.from, lineEnd, renderBelow(lineAbove, item.indent));
    if (after.trim() === "") return pasteListOver(state, from, lineEnd, state.lineBreak + renderBelow(line, item.indent));
    return pasteListOver(state, from, to, render(item.indent).slice(lead.length + item.indent.length));
  }
  if (item && item.contentStart >= line.to && from === to) {
    return pasteListOver(state, line.from, line.to, renderBelow(lineAbove, item.indent));
  }
  if (before.trim() !== "") return pasteAligned(state, place, text, "");
  // Whole lines: keep the line that follows on a line of its own.
  if (item && (wholeLines || (from === to && after !== ""))) {
    return pasteListOver(state, line.from, to, renderBelow(lineAbove, item.indent), state.lineBreak + (wholeLines ? "" : lead + before));
  }
  const suffix = after.trim() !== "" && text.endsWith("\n") ? state.lineBreak + (wholeLines ? "" : lead) : "";
  return pasteListOver(state, line.from, lineEnd, renderBelow(lineAbove, item ? item.indent : before), suffix);
}

/** `lines` without `indent`, if they were copied together with it. */
function withoutOwnIndent(state: EditorState, lines: string[], indent: string): string[] {
  const has = (line: string) => line.trim() === "" || line.startsWith(indent);
  if (indent === "" || !lines.slice(1).every(has)) return lines;
  // Without it on the first line, only text from this note tells for sure:
  // "env:" and "  A: 1" can also be code that is indented like that.
  if (!has(lines[0]) && !state.doc.toString().includes(lines.join("\n"))) return lines;
  return lines.map(line => line.startsWith(indent) ? line.slice(indent.length) : line);
}

/**
 * Pastes several lines of text into `code`. A code block inside a list item or
 * a quote ends at the first line without the indentation and the quote marks of
 * the block, so every line gets them. Null when a plain insertion is fine.
 */
export function codePasteTransaction(state: EditorState, pasted: string, code: SyntaxNode): TransactionSpec | null {
  if (state.selection.ranges.length > 1 || !/[\r\n]/.test(pasted)) return null;
  const place = placeOf(state);
  const { from, to, line } = place;
  if (code.name === "InlineCode") {
    return pasteAligned(state, place, unified(pasted, place.prefix), continuationIndent(state, line, place.prefix, place.item));
  }

  const prefix = quotePrefix(state, line);
  const lead = openPrefix(prefix);
  const text = line.text.slice(prefix.length);
  const firstLine = state.doc.lineAt(code.from);
  const blockStart = firstLine.text.slice(0, code.from - firstLine.from);
  const column = columnAfter(blockStart);
  // Take the indentation from the line at the cursor, which may write it differently.
  let indent = "";
  for (const ch of indentOf(text)) {
    if (columnAfter(lead + indent) < column) indent += ch;
  }
  let textFrom = line.from + prefix.length + indent.length;
  if (text.trim() === "" && columnAfter(lead + indent) < column) {
    const ownIndent = blockStart.slice(quotePrefix(state, firstLine).length);
    indent = ownIndent.trim() === "" ? ownIndent : " ".repeat(column - columnAfter(lead));
    textFrom = line.to + 1;
  }
  if (lead + indent === "") return null;

  const lines = withoutOwnIndent(state, unified(pasted, prefix).split("\n"), indent);
  const inFront = from < textFrom;
  const aligned = lines.map((content, i) => {
    if (i === 0) return inFront ? lead + indent + content : content;
    if (i < lines.length - 1 && content.trim() === "") return lead.trimEnd();
    return place.wholeLines && content === "" ? "" : lead + indent + content;
  });
  return pasteOver(inFront ? line.from : from, Math.max(to, Math.min(textFrom, line.to)), aligned.join(state.lineBreak));
}
