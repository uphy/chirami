// Tab / Shift-Tab on list items.
//
// - An item moves together with everything nested in it. With a selection, Tab
//   moves only the selected lines. Shift-Tab also takes along what is nested in
//   them: left behind, it would be too far right to be a list and turn into text.
// - An item only goes deeper when there is an item above it on the same level
//   to nest it under. Otherwise Markdown would read the line as plain text.
// - Every moved line is shifted by the same number of columns, so the structure
//   inside survives lists that mix tabs and spaces.

import { Annotation, ChangeSet, ChangeSpec, EditorSelection, EditorState, SelectionRange, StateField, TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import {
  columnAfter,
  contentOffset,
  documentTree,
  lastChildItem,
  leadingWhitespace,
  ListLine,
  listLineAt,
  neighborItem,
  parentItem,
} from "./listContext";

/** Indentation of an item's child items: how many columns deeper, and written with what. */
interface Nesting {
  step: number;
  tabs: boolean;
}

function nestingOf(parent: ListLine, child: ListLine): Nesting {
  return {
    step: columnAfter(child.indent) - columnAfter(parent.indent),
    tabs: !child.indent.includes(" "),
  };
}

/** How the list around `item` indents its nested items. */
function listNesting(state: EditorState, tree: Tree, item: ListLine): Nesting {
  const parent = parentItem(state, item, tree);
  if (parent) return nestingOf(parent, item);

  let found: Nesting | null = null;
  const visit = (node: SyntaxNode) => {
    for (let child = node.firstChild; child && !found; child = child.nextSibling) {
      if (child.name === "ListItem") {
        const nested = listLineAt(state, state.doc.lineAt(child.from), tree);
        const outer = nested && parentItem(state, nested, tree);
        if (nested && outer) {
          found = nestingOf(outer, nested);
          return;
        }
      }
      visit(child);
    }
  };
  if (item.item.parent) visit(item.item.parent);
  return found ?? { step: 0, tabs: true };
}

function offsetOf(item: ListLine): number {
  return contentOffset(item.indent, item.line.text.slice(item.indent.length));
}

/** `offsetOf` once the marker is replaced. */
function offsetAfterMove(item: ListLine, marker: string): number {
  return offsetOf(item) + marker.length - item.marker.length;
}

/** Indentation for a new last child of `parent`, taken over from the children already there. */
function childIndent(state: EditorState, tree: Tree, parent: ListLine, item: ListLine): string {
  const last = lastChildItem(state, parent, tree);
  if (last) return last.indent;
  const { step, tabs } = listNesting(state, tree, item);
  const offset = offsetOf(parent);
  if (!tabs) return parent.indent + " ".repeat(Math.max(offset, Math.min(step, offset + 3)));
  let indent = parent.indent + "\t";
  while (columnAfter(indent) < columnAfter(parent.indent) + offset) indent += "\t";
  return indent;
}

/** Marker of an ordered item that lands right after an item with the marker `before`. */
function markerAfter(item: ListLine, before: string | null): string {
  if (!item.ordered) return item.marker;
  const delimiter = item.marker.slice(-1);
  const number = before?.endsWith(delimiter) ? parseInt(before, 10) + 1 : 1;
  return `${Number.isNaN(number) ? 1 : number}${delimiter}`;
}

/** `ws` moved by `columns`, keeping its text where possible. */
function shiftWhitespace(ws: string, oldIndent: string, newIndent: string, columns: number): string {
  const target = Math.max(0, columnAfter(ws) + columns);
  if (ws.startsWith(oldIndent)) {
    const moved = newIndent + ws.slice(oldIndent.length);
    if (columnAfter(moved) === target) return moved;
  }
  if (!(ws || newIndent).includes("\t")) return " ".repeat(target);
  return "\t".repeat(Math.floor(target / 4)) + " ".repeat(target % 4);
}

/** Where an item goes. */
interface Target {
  indent: string;
  marker: string;
  /** The item it gets nested in, or the one it leaves; null for a top-level item. */
  parent: ListLine | null;
}

/** Collects the edits of one command; every line is changed at most once. */
class ListMove {
  readonly changes: ChangeSpec[] = [];

  constructor(readonly state: EditorState, readonly tree: Tree) {}

  itemAt(lineNumber: number): ListLine | null {
    return listLineAt(this.state, this.state.doc.line(lineNumber), this.tree);
  }

  /** Last line of the item, including everything nested in it. */
  lastLine(item: ListLine): number {
    return this.state.doc.lineAt(item.item.to).number;
  }

  /** Moves the lines `item.line.number`..`last` so that the item gets `indent` and `marker`. */
  move(item: ListLine, last: number, indent: string, marker: string): void {
    const first = item.line.number;
    const columns = columnAfter(indent) - columnAfter(item.indent);
    this.setIndent(first, indent);
    if (marker !== item.marker) {
      const from = item.line.from + item.indent.length;
      this.changes.push({ from, to: from + item.marker.length, insert: marker });
    }

    // A wider marker ("9." to "10.") needs its children further right.
    const oldOffset = offsetOf(item);
    const newOffset = offsetAfterMove(item, marker);
    let extra = 0;
    for (let n = first + 1; n <= last; n++) {
      const text = this.state.doc.line(n).text;
      const offset = columnAfter(leadingWhitespace(text)) - columnAfter(item.indent);
      if (text.trim() !== "" && offset >= oldOffset) extra = Math.max(extra, newOffset - offset);
    }
    for (let n = first + 1; n <= last; n++) this.shift(n, item.indent, indent, columns + extra);
  }

  /** Shifts a line that is not part of a list by one indent unit. */
  movePlainLine(lineNumber: number, deeper: boolean): void {
    const line = this.state.doc.line(lineNumber);
    const ws = leadingWhitespace(line.text);
    if (deeper) this.setIndent(lineNumber, "\t" + ws);
    else this.setIndent(lineNumber, ws.slice(ws.startsWith("\t") ? 1 : Math.min(ws.length, this.state.tabSize)));
  }

  /** After `item` moved out, keeps the items below it on the level they are on. */
  keepFollowersOnLevel(item: ListLine, target: Target): void {
    this.keepFollowersNested(item, target);
    if (target.parent) this.keepFollowersOutside(target.parent, target.indent, offsetAfterMove(item, target.marker));
  }

  /**
   * After `item` moved out, the items that followed it are nested in it.
   * Realigns the ones that would land on another level than its children.
   */
  private keepFollowersNested(item: ListLine, target: Target): void {
    const base = columnAfter(target.indent);
    const min = offsetAfterMove(item, target.marker);
    let max = min + 3;
    // Where an item has to start to be a sibling of the one before it.
    let align = min;
    const child = lastChildItem(this.state, item, this.tree);
    if (child) {
      align = Math.max(min, columnAfter(child.indent) - columnAfter(item.indent));
      max = Math.min(max, align + offsetOf(child) - 1);
    }
    for (let next = this.neighbor(item); next; next = this.neighbor(next)) {
      const offset = columnAfter(next.indent) - base;
      if (offset < min || offset > max) {
        this.move(next, this.lastLine(next), target.indent + " ".repeat(align), next.marker);
      } else {
        align = offset;
      }
      max = Math.min(min + 3, align + offsetOf(next) - 1);
    }
  }

  /**
   * Realigns the items below `item` that are indented so far that they would
   * end up inside the item now above them, which starts at `indent` and has its
   * text `offset` columns further right.
   */
  keepFollowersOutside(item: ListLine, indent: string, offset: number): void {
    const inside = columnAfter(indent) + offset;
    for (let next = this.neighbor(item); next && columnAfter(next.indent) >= inside; next = this.neighbor(next)) {
      this.move(next, this.lastLine(next), indent, next.marker);
    }
  }

  private neighbor(item: ListLine): ListLine | null {
    return neighborItem(this.state, item, true, this.tree);
  }

  private shift(lineNumber: number, oldIndent: string, newIndent: string, columns: number): void {
    const text = this.state.doc.line(lineNumber).text;
    if (text.trim() === "") return;
    this.setIndent(lineNumber, shiftWhitespace(leadingWhitespace(text), oldIndent, newIndent, columns));
  }

  private setIndent(lineNumber: number, indent: string): void {
    const line = this.state.doc.line(lineNumber);
    const ws = leadingWhitespace(line.text);
    if (ws === indent) return;
    this.changes.push({ from: line.from, to: line.from + ws.length, insert: indent });
  }
}

/**
 * Where `item` goes, or null when it has to stay. `above` is the item directly
 * above on the same level if it is part of the same command.
 */
function targetOf(
  move: ListMove,
  item: ListLine,
  deeper: boolean,
  above: { target: Target | null } | null,
): Target | null {
  const { state, tree } = move;
  if (above) return above.target && { ...above.target, marker: markerAfter(item, above.target.marker) };
  if (deeper) {
    const parent = neighborItem(state, item, false, tree);
    if (!parent) return null;
    const last = lastChildItem(state, parent, tree);
    return { indent: childIndent(state, tree, parent, item), marker: markerAfter(item, last?.marker ?? null), parent };
  }
  const parent = parentItem(state, item, tree);
  if (parent) return { indent: parent.indent, marker: markerAfter(item, parent.marker), parent };
  return item.indent === "" ? null : { indent: "", marker: item.marker, parent: null };
}

/** Selected line numbers; a selection ending at column 0 excludes that line. */
function selectedLineRange(state: EditorState, range: SelectionRange): [number, number] {
  const first = state.doc.lineAt(range.from).number;
  let last = state.doc.lineAt(range.to).number;
  if (last > first && state.doc.line(last).from === range.to) last--;
  return [first, last];
}

function moveItemAtCaret(state: EditorState, deeper: boolean): TransactionSpec | null | false {
  const head = state.selection.main.head;
  const move = new ListMove(state, documentTree(state));
  const item = move.itemAt(state.doc.lineAt(head).number);
  if (!item) return false;
  const target = targetOf(move, item, deeper, null);
  // Shift-Tab at the top level falls through to the generic binding.
  if (!target) return deeper ? null : false;
  move.move(item, move.lastLine(item), target.indent, target.marker);
  if (deeper) {
    const parent = target.parent ?? item;
    move.keepFollowersOutside(item, parent.indent, offsetOf(parent));
  } else {
    move.keepFollowersOnLevel(item, target);
  }

  const changes = state.changes(move.changes);
  const keepAtContent = head < item.contentStart || item.contentStart >= item.line.to;
  return { changes, selection: EditorSelection.cursor(changes.mapPos(keepAtContent ? item.contentStart : head, 1)) };
}

function moveSelectedLines(state: EditorState, deeper: boolean): TransactionSpec | null {
  const range = state.selection.main;
  const [first, last] = selectedLineRange(state, range);
  const move = new ListMove(state, documentTree(state));
  // Items already handled, by line number, so that their siblings follow them.
  const handled = new Map<number, { target: Target | null }>();
  let stayingUntil = 0;
  let lastMoved: { item: ListLine; target: Target } | null = null;

  for (let n = first; n <= last; n++) {
    if (state.doc.line(n).text.trim() === "") continue;
    const item = move.itemAt(n);
    if (!item) {
      if (n > stayingUntil) move.movePlainLine(n, deeper);
      continue;
    }
    const above = neighborItem(state, item, false, move.tree);
    const target = targetOf(move, item, deeper, (above && handled.get(above.line.number)) ?? null);
    handled.set(n, { target });
    const end = deeper ? Math.min(move.lastLine(item), last) : move.lastLine(item);
    if (target) {
      move.move(item, end, target.indent, target.marker);
      lastMoved = { item, target };
      n = end;
    } else if (deeper) {
      n = end;
    } else {
      // A top-level item stays, but the items nested in it still move out.
      stayingUntil = end;
    }
  }
  if (!deeper && lastMoved) move.keepFollowersOnLevel(lastMoved.item, lastMoved.target);
  if (move.changes.length === 0) return null;

  const changes = state.changes(move.changes);
  // A selection edge at column 0 stays at column 0 (whole-line selections stay whole).
  const map = (pos: number) => changes.mapPos(pos, state.doc.lineAt(pos).from === pos ? -1 : 1);
  return { changes, selection: EditorSelection.range(map(range.anchor), map(range.head)) };
}

// ---------------------------------------------------------------------------
// Going straight back

// Shift-Tab nests the items below under the moved one, because lines never
// change their order. Pressing Tab right after it would take them along and
// leave a different list, so going back restores the lines as they were.

interface IndentStep {
  deeper: boolean;
  /** Restores the document from before the step. */
  inverse: ChangeSet;
  selection: EditorSelection;
}

const indentStep = Annotation.define<"deeper" | "shallower" | "back">();

/** The indent commands since the last other edit or selection change. */
export const listIndentSteps = StateField.define<readonly IndentStep[]>({
  create: () => [],
  update: (steps, tr) => {
    const step = tr.annotation(indentStep);
    if (step === "back") return steps.slice(0, -1);
    if (step) {
      return [...steps, {
        deeper: step === "deeper",
        inverse: tr.changes.invert(tr.startState.doc),
        selection: tr.startState.selection,
      }];
    }
    if (steps.length > 0 && (tr.docChanged || !tr.newSelection.eq(tr.startState.selection))) return [];
    return steps;
  },
});

function moveListItems(view: EditorView, deeper: boolean): boolean {
  const { state } = view;
  const steps = state.field(listIndentSteps, false) ?? [];
  const previous = steps[steps.length - 1];
  if (previous && previous.deeper !== deeper) {
    view.dispatch({
      changes: previous.inverse,
      selection: previous.selection,
      annotations: indentStep.of("back"),
      scrollIntoView: true,
      userEvent: "input.indent",
      // Restore the numbers as they were instead of renumbering again.
      filter: false,
    });
    return true;
  }

  const spec = state.selection.main.empty ? moveItemAtCaret(state, deeper) : moveSelectedLines(state, deeper);
  if (spec === false) return false;
  if (spec) {
    view.dispatch({
      ...spec,
      annotations: indentStep.of(deeper ? "deeper" : "shallower"),
      scrollIntoView: true,
      userEvent: "input.indent",
    });
  }
  return true;
}

export const indentListItem = (view: EditorView) => moveListItems(view, true);
export const dedentListItem = (view: EditorView) => moveListItems(view, false);
