import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState, Line } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";

/** List item that starts on a given line, resolved from the Markdown syntax tree. */
export interface ListLine {
  line: Line;
  item: SyntaxNode;
  /** Quote marks in front of the indentation (see `quotePrefix`); "" outside a blockquote. */
  prefix: string;
  /** Whitespace in front of the marker (the item's indentation). */
  indent: string;
  /** Marker text without trailing space, e.g. "-" or "3." */
  marker: string;
  /** Absolute position where the item's text starts (after marker and task box). */
  contentStart: number;
  ordered: boolean;
}

/** Syntax tree of the whole document, or what is parsed so far when that takes too long. */
export function documentTree(state: EditorState): Tree {
  return ensureSyntaxTree(state, state.doc.length, 100) ?? syntaxTree(state);
}

/** Whether the ">" at `pos` in `line` is the mark of a blockquote. */
function isQuoteMark(tree: Tree, line: Line, pos: number): boolean {
  const node = tree.resolveInner(pos, 1);
  if (node.name === "QuoteMark") return true;
  // The tree leaves out the marks of a line that underlines a heading, which an
  // empty "- " below text reads as.
  const underline = node.name.startsWith("SetextHeading") ? node.lastChild : null;
  return underline !== null && underline.from > pos && underline.from <= line.to;
}

/**
 * The text up to and including the quote marks `line` starts with, each with
 * the one space or tab that belongs to it. Reads at most `depth` marks.
 */
export function quotePrefix(state: EditorState, line: Line, tree: Tree = syntaxTree(state), depth = Infinity): string {
  let end = 0;
  for (let n = 0; n < depth; n++) {
    const mark = end + leadingWhitespace(line.text.slice(end)).length;
    if (line.text[mark] !== ">" || !isQuoteMark(tree, line, line.from + mark)) break;
    end = mark + 1;
    if (line.text[end] === " " || line.text[end] === "\t") end++;
  }
  return line.text.slice(0, end);
}

/** How many quote marks a `quotePrefix` has. */
export function quoteDepth(prefix: string): number {
  return prefix.split(">").length - 1;
}

/** `prefix` as it has to be written in front of other text: whitespace right after ">" belongs to the mark. */
export function openPrefix(prefix: string): string {
  return prefix.endsWith(">") ? prefix + " " : prefix;
}

/**
 * Returns the list item whose first line is `line`, or null. An item inside a
 * blockquote is only found when `prefix`, its `quotePrefix`, is given.
 */
export function listLineAt(
  state: EditorState,
  line: Line,
  tree: Tree = syntaxTree(state),
  prefix = "",
): ListLine | null {
  const indentLen = prefix.length + leadingWhitespace(line.text.slice(prefix.length)).length;
  if (indentLen === line.length) return null;
  let node: SyntaxNode | null = tree.resolveInner(line.from + indentLen, 1);
  for (; node; node = node.parent) {
    if (node.name === "ListItem") break;
  }
  if (!node || state.doc.lineAt(node.from).number !== line.number) return null;
  const mark = node.getChild("ListMark");
  if (!mark || mark.from !== line.from + indentLen) return null;

  let contentStart = mark.to;
  const task = node.getChild("Task");
  const taskMarker = task?.getChild("TaskMarker");
  if (taskMarker && state.doc.lineAt(taskMarker.from).number === line.number) {
    contentStart = taskMarker.to;
  }
  // Skip the separating whitespace (on this line only).
  while (contentStart < line.to && (line.text[contentStart - line.from] === " " || line.text[contentStart - line.from] === "\t")) {
    contentStart++;
  }
  return {
    line,
    item: node,
    prefix,
    indent: line.text.slice(prefix.length, indentLen),
    marker: state.sliceDoc(mark.from, mark.to),
    contentStart,
    ordered: node.parent?.name === "OrderedList",
  };
}

/** `listLineAt`, also for a line inside a blockquote. */
export function quotedListLineAt(state: EditorState, line: Line, tree: Tree = syntaxTree(state)): ListLine | null {
  return listLineAt(state, line, tree, quotePrefix(state, line, tree));
}

// Siblings and parents come from the syntax tree, not from indentation:
// scanning lines by width crossed headings, paragraphs and blank lines into
// an unrelated list above (e.g. Option-Up on the first item of a TODO list
// swapped it into the previous bullet list).

function listLineOf(state: EditorState, node: SyntaxNode | null, tree?: Tree): ListLine | null {
  return node?.name === "ListItem" ? quotedListLineAt(state, state.doc.lineAt(node.from), tree) : null;
}

/** Previous / next item in the same list, or null at the list's edge. */
export function siblingItem(state: EditorState, item: ListLine, forward: boolean, tree?: Tree): ListLine | null {
  let n = forward ? item.item.nextSibling : item.item.prevSibling;
  while (n && n.name !== "ListItem") n = forward ? n.nextSibling : n.prevSibling;
  return listLineOf(state, n, tree);
}

/** The list item this item is nested in, or null for a top-level item. */
export function parentItem(state: EditorState, item: ListLine, tree?: Tree): ListLine | null {
  return listLineOf(state, item.item.parent?.parent ?? null, tree);
}

const LIST_NODES = new Set(["BulletList", "OrderedList"]);

/**
 * The item above / below on the same level. Unlike `siblingItem` it also looks
 * into the directly adjacent list: "- a" followed by "1. b" are two lists in
 * Markdown, but one to the reader.
 */
export function neighborItem(state: EditorState, item: ListLine, forward: boolean, tree?: Tree): ListLine | null {
  const sibling = siblingItem(state, item, forward, tree);
  if (sibling) return sibling;
  const next = (node?: SyntaxNode | null) => (forward ? node?.nextSibling : node?.prevSibling) ?? null;
  let list = next(item.item.parent);
  // The marks of a blockquote stand between the lists in it.
  while (list?.name === "QuoteMark") list = next(list);
  if (!list || !LIST_NODES.has(list.name)) return null;
  return listLineOf(state, forward ? list.firstChild : list.lastChild, tree);
}

/** The last item nested directly in `item`, or null. */
export function lastChildItem(state: EditorState, item: ListLine, tree?: Tree): ListLine | null {
  for (let n = item.item.lastChild; n; n = n.prevSibling) {
    if (LIST_NODES.has(n.name)) return listLineOf(state, n.lastChild, tree);
  }
  return null;
}

// Markdown measures indentation in columns with tab stops every four columns,
// however wide the editor draws a tab.
const TAB_STOP = 4;

/** Column reached after `text` when it starts at column `from`. */
export function columnAfter(text: string, from = 0): number {
  let column = from;
  for (const ch of text) column += ch === "\t" ? TAB_STOP - (column % TAB_STOP) : 1;
  return column;
}

/** Columns that `indent` takes up behind `prefix`: tab stops count from the start of the line. */
export function indentWidth(indent: string, prefix = ""): number {
  const start = columnAfter(openPrefix(prefix));
  return columnAfter(indent, start) - start;
}

export function leadingWhitespace(text: string): string {
  return text.slice(0, text.length - text.trimStart().length);
}

/**
 * How far right of its marker an item's text starts. Lines indented by at
 * least this much (and at most three columns more) can start a child item.
 */
export function contentOffset(indent: string, textFromMarker: string): number {
  const marker = /^\S+/.exec(textFromMarker)?.[0] ?? "";
  const rest = textFromMarker.slice(marker.length);
  const start = columnAfter(indent);
  const afterMarker = start + marker.length;
  const content = columnAfter(leadingWhitespace(rest), afterMarker);
  // A blank item, or one that starts with indented code, counts one space.
  const single = rest.trim() === "" || content >= afterMarker + 5;
  return (single ? afterMarker + 1 : content) - start;
}
