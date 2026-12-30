import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";

/** A rewritten stretch: [from, to) of the old text became [newFrom, newTo) of the new one. */
interface Hunk {
  from: number;
  to: number;
  newFrom: number;
  newTo: number;
}

// Past this many added and removed lines the text is treated as rewritten.
const MAX_LINE_EDITS = 1000;

/** Lines with their line break. The last line gets one too, so that it compares like the others. */
function splitLines(text: string): string[] {
  return text.split("\n").map(line => line + "\n");
}

/**
 * Line numbers [a, b] of the lines both texts have in common, in order (Myers'
 * greedy diff), or null when the texts differ too much.
 */
function commonLines(a: string[], b: string[]): [number, number][] | null {
  const max = Math.min(a.length + b.length, MAX_LINE_EDITS);
  const mid = max + 1;
  // furthest[mid + k]: how far into `a` the best path on diagonal k (a - b) gets.
  const furthest = new Int32Array(2 * mid + 1);
  const trace: Int32Array[] = [];
  for (let edits = 0; edits <= max; edits++) {
    trace.push(furthest.slice());
    for (let k = -edits; k <= edits; k += 2) {
      const down = k === -edits || (k !== edits && furthest[mid + k - 1] < furthest[mid + k + 1]);
      let x = down ? furthest[mid + k + 1] : furthest[mid + k - 1] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      furthest[mid + k] = x;
      if (x >= a.length && x - k >= b.length) return walkBack(trace, mid, a.length, b.length);
    }
  }
  return null;
}

function walkBack(trace: Int32Array[], mid: number, aLength: number, bLength: number): [number, number][] {
  const common: [number, number][] = [];
  let x = aLength;
  let y = bLength;
  for (let edits = trace.length - 1; edits >= 0; edits--) {
    const furthest = trace[edits];
    const k = x - y;
    const down = k === -edits || (k !== edits && furthest[mid + k - 1] < furthest[mid + k + 1]);
    const previousK = down ? k + 1 : k - 1;
    const previousX = edits === 0 ? 0 : furthest[mid + previousK];
    const previousY = edits === 0 ? 0 : previousX - previousK;
    while (x > previousX && y > previousY) common.push([--x, --y]);
    x = previousX;
    y = previousY;
  }
  return common.reverse();
}

/** The parts of `before` that have to change to get `after`, as small as possible. */
function changedParts(before: string, after: string): Hunk[] {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  let pos = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) pos += a[start++].length;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const hunks: Hunk[] = [];
  let x = start;
  let y = start;
  let from = pos;
  let newFrom = pos;
  const rewriteUntil = (nextX: number, nextY: number) => {
    let to = from;
    let newTo = newFrom;
    while (x < nextX) to += a[x++].length;
    while (y < nextY) newTo += b[y++].length;
    const hunk = { from, to, newFrom, newTo };
    from = to;
    newFrom = newTo;
    // Keep the text both versions of these lines start and end with.
    while (hunk.from < hunk.to && hunk.newFrom < hunk.newTo && before[hunk.from] === after[hunk.newFrom]) {
      hunk.from++;
      hunk.newFrom++;
    }
    while (hunk.to > hunk.from && hunk.newTo > hunk.newFrom && before[hunk.to - 1] === after[hunk.newTo - 1]) {
      hunk.to--;
      hunk.newTo--;
    }
    // Lines added or removed at the end: take the line break before them, not
    // the one splitLines() added after the last line.
    if (hunk.to > before.length || hunk.newTo > after.length) {
      hunk.from--;
      hunk.to--;
      hunk.newFrom--;
      hunk.newTo--;
    }
    // Emoji can share half of their code units; never cut one in two.
    if (/[\uD800-\uDBFF]/.test(before[hunk.from - 1] ?? "")) {
      hunk.from--;
      hunk.newFrom--;
    }
    if (/[\uDC00-\uDFFF]/.test(before[hunk.to] ?? "")) {
      hunk.to++;
      hunk.newTo++;
    }
    if (hunk.from < hunk.to || hunk.newFrom < hunk.newTo) hunks.push(hunk);
  };
  for (const [i, j] of commonLines(a.slice(start, endA), b.slice(start, endB)) ?? []) {
    rewriteUntil(start + i, start + j);
    from += a[x++].length;
    newFrom += b[y++].length;
  }
  rewriteUntil(endA, endB);
  return hunks;
}

/**
 * Replaces the document with `text`, changing only the parts that differ. Undo
 * and folds keep working on the rest.
 *
 * Positions in unchanged text stay attached to that text. Within rewritten
 * text, fall back to the same relative line and column, clamped to its bounds.
 */
export function externalContentTransaction(state: EditorState, text: string): TransactionSpec {
  const next = state.toText(text);
  const hunks = changedParts(state.doc.toString(), next.toString());

  const mapPosition = (pos: number) => {
    let moved = pos;
    for (const { from, to, newFrom, newTo } of hunks) {
      if (pos <= from) break;
      if (pos >= to) {
        moved = pos + newTo - to;
        continue;
      }
      const line = state.doc.lineAt(pos);
      const targetLine = Math.min(
        next.lineAt(newFrom).number + line.number - state.doc.lineAt(from).number,
        next.lineAt(newTo).number,
      );
      const target = next.line(targetLine);
      return Math.max(newFrom, Math.min(newTo, target.to, target.from + pos - line.from));
    }
    return moved;
  };

  return {
    changes: hunks.map(({ from, to, newFrom, newTo }) => ({ from, to, insert: next.slice(newFrom, newTo) })),
    selection: EditorSelection.create(state.selection.ranges.map(range =>
      EditorSelection.range(mapPosition(range.anchor), mapPosition(range.head)),
    ), state.selection.mainIndex),
    annotations: [Transaction.userEvent.of("external"), Transaction.addToHistory.of(false)],
  };
}
