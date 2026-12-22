import { foldEffect, foldedRanges, foldService, unfoldEffect } from "@codemirror/language";
import { EditorState, type StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { postToSwift } from "../bridge";
import { hasCapability } from "../capabilities";

export function headingFoldRange(state: EditorState, lineStart: number): { from: number; to: number } | null {
  const line = state.doc.lineAt(lineStart);
  const headingMatch = line.text.match(/^(#{1,6})\s/);
  if (!headingMatch) return null;

  const level = headingMatch[1].length;
  let endLine = state.doc.lines;

  for (let n = line.number + 1; n <= state.doc.lines; n++) {
    const next = state.doc.line(n);
    const nextMatch = next.text.match(/^(#{1,6})\s/);
    if (nextMatch && nextMatch[1].length <= level) {
      endLine = n - 1;
      break;
    }
  }

  return endLine > line.number ? { from: line.to, to: state.doc.line(endLine).to } : null;
}

export function listFoldRange(state: EditorState, lineStart: number): { from: number; to: number } | null {
  const line = state.doc.lineAt(lineStart);
  const listMatch = line.text.match(/^(\s*)(?:[-*+]|\d+\.)\s/);
  if (!listMatch) return null;

  const indent = listMatch[1].length;
  let endLine = line.number;

  for (let n = line.number + 1; n <= state.doc.lines; n++) {
    const next = state.doc.line(n);
    if (next.text.trim() === "") continue;
    const nextIndent = next.text.match(/^(\s*)/)?.[1].length ?? 0;
    if (nextIndent <= indent) break;
    endLine = n;
  }

  return endLine > line.number ? { from: line.to, to: state.doc.line(endLine).to } : null;
}

export const markdownHeadingFold = foldService.of(headingFoldRange);
export const markdownListFold = foldService.of(listFoldRange);

// Track last folded state to avoid duplicate notifications across rapid updates
let lastFoldedKey = "";

export const foldChangeListener = EditorView.updateListener.of((update) => {
  // Skip if no fold/unfold effects were applied — covers ~99% of keystrokes/cursor moves
  const hasFoldEffect = update.transactions.some((tr) =>
    tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect))
  );
  if (!hasFoldEffect) return;

  const foldedLines: number[] = [];
  foldedRanges(update.state).between(0, update.state.doc.length, (from) => {
    foldedLines.push(update.state.doc.lineAt(from).number);
  });

  const key = foldedLines.join(",");
  if (key === lastFoldedKey) return;
  lastFoldedKey = key;

  // Folding still works locally without the capability; only persistence
  // (Swift-side state) is unavailable, so skip the message.
  if (!hasCapability("fold")) return;
  postToSwift({ type: "foldChanged", foldedLines });
});

export function computeFoldRange(
  state: EditorState,
  lineNum: number,
): { from: number; to: number } | null {
  if (lineNum < 1 || lineNum > state.doc.lines) return null;
  const lineFrom = state.doc.line(lineNum).from;
  return headingFoldRange(state, lineFrom) ?? listFoldRange(state, lineFrom);
}

/** Folds exactly the given lines and unfolds everything else. */
export function applyFoldingFromLines(view: EditorView, lines: number[]) {
  const wanted = new Map<string, { from: number; to: number }>();
  for (const lineNum of lines) {
    const range = computeFoldRange(view.state, lineNum);
    if (range) wanted.set(`${range.from}-${range.to}`, range);
  }
  const effects: StateEffect<{ from: number; to: number }>[] = [];
  foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
    if (!wanted.delete(`${from}-${to}`)) effects.push(unfoldEffect.of({ from, to }));
  });
  for (const range of wanted.values()) effects.push(foldEffect.of(range));
  if (effects.length > 0) {
    view.dispatch({ effects });
    lastFoldedKey = [...lines].sort((a, b) => a - b).join(",");
  }
}
