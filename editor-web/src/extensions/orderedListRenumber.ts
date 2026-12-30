// Keeps ordered list numbers sequential after edits inside the editor.
//
// Chirami shows list numbers as written, so deleting, moving, cutting or
// pasting items leaves visible gaps ("2. 3. 5."). CodeMirror only renumbers
// on Enter. This filter appends the renumbering to the same transaction, so
// one undo reverts both.
//
// Text from an input method is the exception: changing the document during a
// composition breaks it. Those edits are collected, and main.ts asks for the
// numbers once the composition is over (renumberAfterComposition).
//
// Scope (deliberately narrow):
// - only lists touched by the edit;
// - not for external file updates or undo/redo;
// - lists written with one repeated number ("1. 1. 1.") are left alone;
// - after Tab / Shift-Tab, numbers that no longer continue a list restart at 1:
//   only "1." can start a list right below a line of text;
// - the first number is kept: if the user edited the first marker, its new
//   value wins; otherwise the list keeps the start it had before the edit
//   (deleting "1. a" turns "2. b / 3. c" into "1. b / 2. c").

import { ChangeSet, ChangeSpec, EditorState, Extension, StateField, Transaction, TransactionSpec } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { documentTree } from "./listContext";

interface Marker {
  from: number;
  to: number;
  number: number;
  delimiter: string;
}

function markersOf(state: EditorState, list: SyntaxNode): Marker[] {
  const out: Marker[] = [];
  for (let item = list.firstChild; item; item = item.nextSibling) {
    if (item.name !== "ListItem") continue;
    const mark = item.getChild("ListMark");
    if (!mark) continue;
    const text = state.sliceDoc(mark.from, mark.to);
    const number = parseInt(text, 10);
    if (Number.isNaN(number)) continue;
    out.push({ from: mark.from, to: mark.to, number, delimiter: text.slice(-1) });
  }
  return out;
}

function orderedListAt(tree: Tree, pos: number): SyntaxNode | null {
  for (const side of [1, -1] as const) {
    for (let n: SyntaxNode | null = tree.resolveInner(pos, side); n; n = n.parent) {
      if (n.name === "OrderedList") return n;
    }
  }
  return null;
}

/** Ordered lists that touch one of the ranges (positions in the tree's document). */
function orderedListsAt(tree: Tree, ranges: readonly { from: number; to: number }[]): SyntaxNode[] {
  const lists = new Map<number, SyntaxNode>();
  for (const r of ranges) {
    tree.iterate({
      from: Math.max(0, r.from - 1),
      to: Math.min(tree.length, r.to + 1),
      enter: (n) => {
        if (n.name === "OrderedList") lists.set(n.from, n.node);
      },
    });
  }
  return [...lists.values()];
}

/** End of the lists around `pos`, including lists that follow without anything in between. */
function listBlockEnd(tree: Tree, pos: number): number {
  let end = pos;
  for (let n: SyntaxNode | null = tree.resolveInner(pos, 1); n; n = n.parent) {
    let list: SyntaxNode | null = n;
    for (; list?.name === "BulletList" || list?.name === "OrderedList"; list = list.nextSibling) end = Math.max(end, list.to);
  }
  return end;
}

/**
 * New numbers for items that stopped being list items because the item above
 * them moved to another level: "2. c" below "- b" is read as more text of b.
 * Returns marker position (in tr.state.doc) to replacement.
 */
function restartedNumbers(tr: Transaction, oldTree: Tree, tree: Tree): Map<number, { to: number; insert: string }> {
  const out = new Map<number, { to: number; insert: string }>();
  let from = tr.startState.doc.length;
  let to = 0;
  tr.changes.iterChangedRanges((fromA, toA) => {
    from = Math.min(from, fromA);
    to = Math.max(to, toA);
  });
  for (const list of orderedListsAt(oldTree, [{ from, to: listBlockEnd(oldTree, to) }])) {
    let number = 0;
    for (const m of markersOf(tr.startState, list)) {
      const markFrom = tr.changes.mapPos(m.from, 1);
      const markTo = tr.changes.mapPos(m.to, -1);
      const lineFrom = tr.startState.doc.lineAt(m.from).from;
      if (tr.changes.touchesRange(lineFrom, m.to)) {
        // This item moved itself; the ones below it start over.
        number = 0;
        continue;
      }
      if (number === 0 && tree.resolveInner(markFrom, 1).name === "ListMark") continue;
      number++;
      out.set(markFrom, { to: markTo, insert: `${number}${m.delimiter}` });
    }
  }
  return out;
}

/** Edits that keep the numbers they come with. */
function keepsNumbers(tr: Transaction): boolean {
  return tr.isUserEvent("external") || tr.isUserEvent("undo") || tr.isUserEvent("redo");
}

/** Renumbering changes for `tr` (positions in tr.state.doc), or null. */
export function renumberChanges(tr: Transaction): ChangeSpec[] | null {
  if (!tr.docChanged || keepsNumbers(tr) || tr.isUserEvent("input.type.compose")) return null;
  const restarted = tr.isUserEvent("input.indent")
    ? restartedNumbers(tr, documentTree(tr.startState), documentTree(tr.state))
    : null;
  return renumberEdit(tr.startState, tr.changes, tr.state, restarted);
}

/** Renumbering changes (positions in state.doc) after `edit` turned `startState` into `state`, or null. */
function renumberEdit(
  startState: EditorState,
  edit: ChangeSet,
  state: EditorState,
  restarted: ReturnType<typeof restartedNumbers> | null,
): ChangeSpec[] | null {
  const tree = documentTree(state);
  const oldTree = documentTree(startState);
  const ranges: { from: number; to: number }[] = [];
  edit.iterChangedRanges((_fromA, _toA, fromB, toB) => ranges.push({ from: fromB, to: toB }));

  const lists = orderedListsAt(tree, ranges);
  if (lists.length === 0 && !restarted?.size) return null;

  const changes: ChangeSpec[] = [];
  restarted?.forEach(({ to, insert }, from) => {
    if (state.sliceDoc(from, to) !== insert) changes.push({ from, to, insert });
  });
  for (const list of lists) {
    const marks = markersOf(state, list);
    if (marks.length < 2) continue;
    if (marks.every((m) => m.number === marks[0].number)) continue;

    const first = marks[0];
    const editedFirst = ranges.some((r) =>
      r.to > r.from ? r.from < first.to && r.to > first.from : r.from > first.from && r.from < first.to,
    );
    let start = first.number;
    if (!editedFirst) {
      const oldList = orderedListAt(oldTree, edit.invertedDesc.mapPos(list.from, 1));
      const oldMarks = oldList ? markersOf(startState, oldList) : [];
      if (oldMarks.length > 0) start = oldMarks[0].number;
    }

    marks.forEach((m, i) => {
      const expected = start + i;
      if (m.number !== expected && !restarted?.has(m.from)) {
        changes.push({ from: m.from, to: m.to, insert: `${expected}${m.delimiter}` });
      }
    });
  }
  return changes.length > 0 ? changes : null;
}

/** What changed since a composition started, until the numbers are up to date again. */
const composedEdit = StateField.define<{ startState: EditorState; changes: ChangeSet } | null>({
  create: () => null,
  update: (edit, tr) => {
    if (tr.isUserEvent("input.compose.flush")) return null;
    if (!tr.docChanged) return edit;
    if (keepsNumbers(tr)) return null;
    if (edit) return { startState: edit.startState, changes: edit.changes.compose(tr.changes) };
    return tr.isUserEvent("input.type.compose") ? { startState: tr.startState, changes: tr.changes } : null;
  },
});

/**
 * The renumbering that text from an input method still needs, or null. Only
 * for use when no composition is active, followed by "input.compose.flush".
 */
export function renumberAfterComposition(state: EditorState): TransactionSpec | null {
  const edit = state.field(composedEdit);
  // A cancelled composition can leave the text as it was.
  if (!edit || state.readOnly || edit.startState.doc.eq(state.doc)) return null;
  const changes = renumberEdit(edit.startState, edit.changes, state, null);
  // The history adds this user event to the previous one no matter how long ago
  // that was, so that one undo reverts the text and the numbers.
  return changes && { changes, userEvent: "input.type.compose" };
}

const renumberFilter = EditorState.transactionFilter.of((tr): Transaction | readonly (Transaction | TransactionSpec)[] => {
  const changes = renumberChanges(tr);
  if (!changes) return tr;
  return [tr, { changes, sequential: true }];
});

export const orderedListRenumber: Extension = [composedEdit, renumberFilter];
