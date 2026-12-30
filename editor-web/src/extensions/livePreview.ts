import { foldedRanges, syntaxTree } from "@codemirror/language";
import { Range, type EditorState } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { INLINE_FORMAT_MARK_NODES, INLINE_LINK_MARK_NODES, isStandaloneURLNode } from "./inlineMarkdown";
import { cursorInSpan, cursorLineNumber, nodeContainsCursorLine, parseCodeBlockInfo, shouldRebuild } from "./utils";

// Markdown syntax marks to hide on non-cursor lines.
// ListMark ("-", "*", "+") is handled separately below with bullet replacement.
// HeaderMark ("# ") is handled separately below to also hide the trailing space.
// Marks that go raw whenever cursor is anywhere inside the enclosing construct:
// opening+closing EmphasisMark/CodeMark/StrikethroughMark go raw together.
// The fences of a code block (CodeMark, CodeInfo) go raw one line at a time instead,
// see hiddenFenceLines.
const PARENT_SPAN_MARKS = new Set([...INLINE_FORMAT_MARK_NODES, "CodeInfo"]);

// Link/Image marks are handled as a group using the parent node span,
// so all marks within a link go raw together when cursor touches any part of it.
const LINK_MARK_NODES = INLINE_LINK_MARK_NODES;

const HIDDEN_DECORATION = Decoration.replace({ inclusive: false });

/**
 * End of a hidden "#" or ">" mark together with the space after it. The parser
 * leaves the space out of the mark. Left visible, it shifts the first line of
 * the text to the right.
 */
function endWithSpace(state: EditorState, markEnd: number): number {
  const after = state.sliceDoc(markEnd, markEnd + 1);
  return after === " " || after === "\t" ? markEnd + 1 : markEnd;
}

const CLICKABLE_LINK = Decoration.mark({ class: "cm-clickable-link" });
// Fixed-width box around an ordered list marker ("1. "). Width comes from
// --list-gutter on the line, set alongside the cm-list-item decoration.
const ORDERED_MARKER = Decoration.mark({ class: "cm-ordered-marker" });

const LIST_MARK_RE   = /^[-*+](?=[ \t])/;
// Ordered list marker: "1." / "1)" followed by whitespace.
const ORDERED_MARK_RE = /^\d{1,9}[.)](?=[ \t])/;
const TASK_MARK_RE   = /^ \[([ xX])\](?=[ \t])/;
const HEADING_NODE_RE = /^(ATXHeading|SetextHeading)[1-6]$/;
const BQ_PREFIX_RE   = /^(>\s?)+/;
// Room for the marker of a list item: a 16px checkbox and a gap. Bullets and
// numbers get the same, so that all items of a level start at the same place.
const MARKER_GUTTER = "calc(16px + 0.6em)";
// Extra indentation per nesting level.
const LEVEL_INDENT_EM = 1.5;

/** The widget each checkbox element shows at the moment, see CheckboxWidget.updateDOM. */
const shownCheckbox = new WeakMap<HTMLElement, CheckboxWidget>();

// Using an inline-block span (same as BulletWidget) ensures the widget occupies
// exactly the gutter regardless of the checkbox's pixel size, so wrapped lines
// align with text start.
class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly innerPos: number,
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.innerPos === this.innerPos;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-checkbox-gutter";
    shownCheckbox.set(span, this);

    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = this.checked;
    input.tabIndex = -1;
    span.appendChild(input);

    // Dispatch on mousedown rather than click: when clicking an unfocused window
    // with the cursor already in the task prefix, focus acquisition triggers a
    // decoration rebuild that detaches this element before `click` can fire.
    // Firing on mousedown ensures the dispatch reaches the view while the DOM
    // element is still live. preventDefault keeps the cursor from moving into
    // the prefix and keeps CodeMirror from handling the event (ignoreEvent=true
    // suppresses CM's own cursor-placement logic for this widget entirely).
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const { checked, innerPos } = shownCheckbox.get(span) ?? this;
      view.dispatch({
        changes: { from: innerPos, to: innerPos + 1, insert: checked ? " " : "x" },
      });
    });
    // The element stays in place, so the click that follows would toggle it once
    // more. Cancelled, the checkbox keeps the state from before the click event.
    span.addEventListener("click", (e) => e.preventDefault());

    return span;
  }

  // Keeps the element when the item is checked or unchecked, so that CSS can
  // animate the change. A new element would appear in its final state.
  updateDOM(dom: HTMLElement): boolean {
    const input = dom.querySelector("input");
    if (!input) return false;
    input.checked = this.checked;
    shownCheckbox.set(dom, this);
    return true;
  }

  ignoreEvent(): boolean {
    // Let the widget own its events entirely; CodeMirror should not place the
    // cursor or perform any other handling when the gutter span is clicked.
    return true;
  }
}

// Replaces the leading prefix (whitespace + "- " + trailing space) of a list
// item with an inline-block bullet widget as wide as the marker gutter, so text
// flows naturally after it, and cursor positions are natural.
class BulletWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-bullet-widget";
    span.textContent = "•";
    return span;
  }

  ignoreEvent(): boolean { return true; }
}
const HR_DECORATION = Decoration.mark({ class: "chirami-hr" });

const QUOTE_LINE    = Decoration.line({ class: "cm-quote" });

type FoldRange = { from: number; to: number };

function isInFoldedContent(pos: number, ranges: readonly FoldRange[]): boolean {
  for (const range of ranges) {
    if (pos <= range.from) return false;
    if (pos <= range.to) return true;
  }
  return false;
}

/**
 * Numbers of the lines of a code block that hold nothing but a hidden "```".
 * They are drawn as the padding of the block instead of as empty rows, and get
 * their height back when the cursor is on them. If they did so for a cursor
 * anywhere in the block, the code would move away under a click, and the
 * slightest move of the mouse before the button is released would select text.
 */
function hiddenFenceLines(
  state: EditorState,
  code: SyntaxNode,
  cursorLine: number,
  folds: readonly FoldRange[],
): Set<number> {
  const lines = new Set<number>();
  for (const mark of code.getChildren("CodeMark")) {
    const line = state.doc.lineAt(mark.from);
    // In "- ```" the line also shows the marker of the list item.
    const sharesLine = !/^[\s>]*$/.test(state.sliceDoc(line.from, mark.from));
    // The first line of a folded block shows the "…" that unfolds it.
    const folded = folds.some((fold) => fold.from === line.to);
    if (!sharesLine && !folded && line.number !== cursorLine) lines.add(line.number);
  }
  return lines;
}

// Obsidian callout: map type → color category
const CALLOUT_CATEGORY: Record<string, string> = {
  note: "note", info: "note",
  abstract: "abstract", summary: "abstract", tldr: "abstract",
  tip: "tip", hint: "tip", important: "tip",
  success: "success", check: "success", done: "success",
  question: "question", help: "question", faq: "question",
  warning: "warning", caution: "warning", attention: "warning",
  failure: "failure", fail: "failure", missing: "failure",
  danger: "danger", error: "danger", bug: "danger",
  example: "example",
  quote: "quote", cite: "quote",
};

const CALLOUT_ICONS: Record<string, string> = {
  note:     "✎",
  abstract: "≡",
  tip:      "✦",
  success:  "✓",
  question: "?",
  warning:  "⚠",
  failure:  "✗",
  danger:   "⚡",
  example:  "⊕",
  quote:    "❝",
};

const BLOCKQUOTE_CONTENT_RE = /^>\s*(.*)/;
const CALLOUT_HEADER_RE     = /^\[!([\w-]+)\][ \t]*(.*)/;

class CalloutTitleWidget extends WidgetType {
  constructor(
    private calloutType: string,
    private title: string,
  ) { super(); }

  eq(other: CalloutTitleWidget): boolean {
    return other.calloutType === this.calloutType && other.title === this.title;
  }

  toDOM(): HTMLElement {
    const category = CALLOUT_CATEGORY[this.calloutType] ?? "note";
    const el = document.createElement("span");
    el.className = "cm-callout-title";

    const icon = document.createElement("span");
    icon.className = "cm-callout-icon";
    icon.textContent = CALLOUT_ICONS[category] ?? "ℹ";

    const text = document.createElement("span");
    text.textContent = this.title || (this.calloutType.charAt(0).toUpperCase() + this.calloutType.slice(1));

    el.appendChild(icon);
    el.appendChild(text);
    return el;
  }

  ignoreEvent(): boolean { return false; }
}


class LivePreviewPlugin {
  decorations: DecorationSet;
  private pendingRebuild = false;

  constructor(view: EditorView) {
    this.decorations = this.build(view);
  }

  update(update: ViewUpdate) {
    const needsRebuild = shouldRebuild(update);
    // view.composing misses some IME events; transaction events cover the gap.
    // "input.compose.flush" (main.ts) is not one of them: it says that the
    // composition is over, and is what triggers the pending rebuild.
    const isComposing =
      update.view.composing ||
      update.transactions.some((tr) => tr.isUserEvent("input.type.compose"));
    if (isComposing) {
      // Keep the previous preview visible during IME composition. Dropping all
      // decorations forces the whole viewport back to raw Markdown, which is
      // visually disruptive for lists and can remain stuck until the next
      // cursor move if composition teardown races the rebuild signal.
      this.pendingRebuild = this.pendingRebuild || needsRebuild || update.docChanged;
      if (update.docChanged && this.decorations !== Decoration.none) {
        this.decorations = this.decorations.map(update.changes);
      }
      return;
    }
    if (this.pendingRebuild || needsRebuild) {
      this.pendingRebuild = false;
      this.decorations = this.build(update.view);
    }
  }

  private build(view: EditorView): DecorationSet {
    const cursorLine = cursorLineNumber(view);
    // Treat the cursor as absent while the window is inactive so every construct
    // falls back to rendered preview, not just line-based cases.
    const cursorPos  = cursorLine === -1 ? -1 : view.state.selection.main.head;
    const decorations: Range<Decoration>[] = [];
    const tree = syntaxTree(view.state);
    const hiddenRanges: FoldRange[] = [];
    foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
      hiddenRanges.push({ from, to });
    });
    const processedCodeLines = new Set<number>();
    const processedListLineStarts = new Set<number>();
    const calloutReplacedLineStarts = new Set<number>();

    for (const { from, to } of view.visibleRanges) {
      tree.iterate({
        from,
        to,
        enter: (node) => {
          if (isInFoldedContent(node.from, hiddenRanges)) {
            return false;
          }

          if (node.name === "Blockquote") {
            const firstLine    = view.state.doc.lineAt(node.from);
            const startLineNum = view.state.doc.lineAt(Math.max(node.from, from)).number;
            const endLineNum   = view.state.doc.lineAt(Math.min(node.to, to)).number;

            // Detect Obsidian callout: first line matches "> [!TYPE] optional title"
            const firstContent = BLOCKQUOTE_CONTENT_RE.exec(firstLine.text)?.[1] ?? "";
            const calloutMatch = CALLOUT_HEADER_RE.exec(firstContent);

            if (calloutMatch) {
              const calloutType = calloutMatch[1].toLowerCase();
              const calloutTitle = calloutMatch[2].trim();
              const category = CALLOUT_CATEGORY[calloutType] ?? "note";
              const cursorOnHeader = cursorLine === firstLine.number;

              const fullEndLineNum = view.state.doc.lineAt(node.to).number;
              for (let lineNum = startLineNum; lineNum <= endLineNum; lineNum++) {
                const line = view.state.doc.line(lineNum);
                if (isInFoldedContent(line.from, hiddenRanges)) continue;
                const isHeader = lineNum === firstLine.number;
                const isLast   = lineNum === fullEndLineNum;
                const extra    = isHeader && isLast ? " cm-callout-header cm-callout-last"
                               : isHeader           ? " cm-callout-header"
                               : isLast             ? " cm-callout-last"
                               :                      "";
                decorations.push(
                  Decoration.line({ class: `cm-callout cm-callout-${category}${extra}` })
                    .range(line.from)
                );
              }

              // Full line range avoids adjacent-decoration conflicts with QuoteMark HIDDEN_DECORATION.
              if (!cursorOnHeader && firstLine.number >= startLineNum && firstLine.number <= endLineNum) {
                calloutReplacedLineStarts.add(firstLine.from);
                decorations.push(
                  Decoration.replace({ widget: new CalloutTitleWidget(calloutType, calloutTitle) })
                    .range(firstLine.from, firstLine.to)
                );
              }
            } else {
              for (let lineNum = startLineNum; lineNum <= endLineNum; lineNum++) {
                const line = view.state.doc.line(lineNum);
                if (isInFoldedContent(line.from, hiddenRanges)) continue;
                decorations.push(QUOTE_LINE.range(line.from));
              }
            }
            return; // Continue into children for QuoteMark handling
          }

          if (node.name === "FencedCode") {
            // mermaid/tldraw/excalidraw own their rendered widgets; skip duplicate line decorations.
            const codeInfoNode = node.node.getChild("CodeInfo");
            if (codeInfoNode) {
              const { lang } = parseCodeBlockInfo(
                view.state.sliceDoc(codeInfoNode.from, codeInfoNode.to)
              );
              if (lang === "mermaid" || lang === "tldraw" || lang === "excalidraw") return false;
            }

            const fullStart = view.state.doc.lineAt(node.from).number;
            const fullEnd   = view.state.doc.lineAt(node.to).number;
            const fenceLines = hiddenFenceLines(view.state, node.node, cursorLine, hiddenRanges);
            const visStart  = view.state.doc.lineAt(Math.max(node.from, from)).number;
            const visEnd    = view.state.doc.lineAt(Math.min(node.to, to)).number;
            for (let lineNum = visStart; lineNum <= visEnd; lineNum++) {
              const line = view.state.doc.line(lineNum);
              if (isInFoldedContent(line.from, hiddenRanges)) continue;
              if (!processedCodeLines.has(line.from)) {
                processedCodeLines.add(line.from);
                const classes = ["cm-code-block-line"];
                if (lineNum === fullStart) classes.push("cm-code-block-first");
                if (lineNum === fullEnd) classes.push("cm-code-block-last");
                if (fenceLines.has(lineNum)) classes.push("cm-code-fence-hidden");
                decorations.push(Decoration.line({ class: classes.join(" ") }).range(line.from));
              }
            }
            return; // Continue into children so CodeMark is still processed
          }

          // Heading lines get a level class so CSS can add vertical breathing
          // room. Without it a heading sits flush against the surrounding text
          // and the hierarchy depends on the author leaving blank lines.
          if (HEADING_NODE_RE.test(node.name)) {
            const level = Number(node.name.slice(-1));
            const headingLine = view.state.doc.lineAt(node.from);
            decorations.push(
              Decoration.line({ class: `cm-heading cm-heading-${level}` }).range(headingLine.from)
            );
            return; // continue into children so HeaderMark is still processed
          }

          if (node.name === "HeaderMark") {
            const headingParent = node.node.parent;
            const hSpanFrom = headingParent?.from ?? node.from;
            const hSpanTo   = headingParent?.to   ?? node.to;
            if (cursorInSpan(cursorPos, hSpanFrom, hSpanTo)) return;
            decorations.push(HIDDEN_DECORATION.range(node.from, endWithSpace(view.state, node.to)));
            return;
          }

          if (node.name === "ListItem") {
            const itemLine = view.state.doc.lineAt(node.from);
            const firstVisitForLine = !processedListLineStarts.has(itemLine.from);
            if (firstVisitForLine) {
              processedListLineStarts.add(itemLine.from);
            }
            // Use the marker, not node.from: an item indented further than its
            // parent's text (e.g. four spaces under "- ") starts at the parent's
            // content column, with the rest of its indent inside the node.
            const markFrom = node.node.getChild("ListMark")?.from ?? node.from;
            const markOffset = markFrom - itemLine.from;
            const lineText = itemLine.text;
            const textFromMark = lineText.slice(markOffset);
            const match = LIST_MARK_RE.exec(textFromMark);
            const orderedMatch = match ? null : ORDERED_MARK_RE.exec(textFromMark);
            if (!match && !orderedMatch) return;

            const afterMark = textFromMark.slice(1);
            const taskMatch = match ? TASK_MARK_RE.exec(afterMark) : null;

            const onCursorLine = itemLine.number === cursorLine;

            // Indent by nesting level, not by the whitespace in the file: siblings
            // written with a tab, two spaces or four spaces must line up.
            let level = 0;
            for (let p = node.node.parent; p; p = p.parent) {
              if (p.name === "ListItem") level++;
            }

            // The indent before the marker, after any blockquote prefix
            // (">" + optional space), is hidden below.
            const bqPrefixLen = BQ_PREFIX_RE.exec(lineText.slice(0, markOffset))?.[0].length ?? 0;

            // Ordered items keep their number visible, so a long one ("10.")
            // needs more room than the other markers.
            const gutter = orderedMatch
              ? `max(${MARKER_GUTTER}, ${orderedMatch[0].length}ch + 0.25em)`
              : MARKER_GUTTER;
            const totalIndent = `calc(${level * LEVEL_INDENT_EM}em + ${gutter})`;

            // Use markFrom (not itemLine.from) as the base so positions are correct
            // both inside and outside blockquotes.
            let prefixTo: number;
            if (taskMatch) {
              prefixTo = markFrom + 1 + taskMatch[0].length + 1;
            } else if (orderedMatch) {
              prefixTo = markFrom + orderedMatch[0].length + 1;
            } else {
              prefixTo = markFrom + 2;
            }

            // Cursor lines: --list-gutter = the full indent so the raw prefix starts at 0
            // (predictable tab stops). Other positions: the marker gutter so rendered text aligns normally.
            const cursorInPrefix = onCursorLine && cursorPos >= itemLine.from && cursorPos < prefixTo;
            const cssGutter = cursorInPrefix ? totalIndent : gutter;
            if (firstVisitForLine) {
              decorations.push(
                Decoration.line({
                  class: "cm-list-item",
                  attributes: { style: `--list-indent: ${totalIndent}; --list-gutter: ${cssGutter}` },
                }).range(itemLine.from)
              );
            }

            if (firstVisitForLine && !cursorInPrefix) {
              // Hide indent spaces before the marker (after any blockquote prefix).
              // This keeps the bullet/checkbox widget visually at the correct indent
              // while padding-left controls the wrap-line alignment.
              const indentStartPos = itemLine.from + bqPrefixLen;
              if (indentStartPos < markFrom) {
                decorations.push(HIDDEN_DECORATION.range(indentStartPos, markFrom));
              }

              if (taskMatch) {
                const checked = taskMatch[1] !== " ";
                if (checked) {
                  decorations.push(Decoration.line({ class: "cm-task-checked" }).range(itemLine.from));
                }
                const innerPos = markFrom + 3; // skip '-', ' ', '[' to reach checkbox char
                // Keep the task prefix boundary at contentStart so Enter -> Tab on
                // empty task items leaves the caret after "- [ ] " rather than
                // snapping before the rendered checkbox widget.
                decorations.push(HIDDEN_DECORATION.range(markFrom, prefixTo));
                decorations.push(
                  Decoration.widget({ widget: new CheckboxWidget(checked, innerPos), side: -1 })
                    .range(prefixTo)
                );
              } else if (orderedMatch) {
                // Keep the number as text, but box it into exactly one gutter
                // width so wrapped lines line up with the item text.
                decorations.push(
                  ORDERED_MARKER.range(markFrom, prefixTo)
                );
              } else {
                decorations.push(
                  Decoration.replace({ widget: new BulletWidget() })
                    .range(markFrom, prefixTo)
                );
              }
            }
            return;
          }

          if (node.name === "WikiLink") {
            // Cursor inside: leave the raw `[[..]]` visible for editing.
            if (cursorInSpan(cursorPos, node.from, node.to)) return false;
            decorations.push(CLICKABLE_LINK.range(node.from, node.to));
            // Hide the opening/closing brackets.
            decorations.push(HIDDEN_DECORATION.range(node.from, node.from + 2));
            decorations.push(HIDDEN_DECORATION.range(node.to - 2, node.to));
            // `[[target|alias]]` shows only the alias: hide "target|".
            const inner = view.state.sliceDoc(node.from + 2, node.to - 2);
            const pipe = inner.indexOf("|");
            if (pipe >= 0) {
              decorations.push(
                HIDDEN_DECORATION.range(node.from + 2, node.from + 2 + pipe + 1)
              );
            }
            return false;
          }

          if (LINK_MARK_NODES.has(node.name)) {
            if (isStandaloneURLNode(node.node)) {
              if (cursorInSpan(cursorPos, node.from, node.to)) return;
              decorations.push(CLICKABLE_LINK.range(node.from, node.to));
              return;
            }

            const parent = node.node.parent;
            const spanFrom = parent?.from ?? node.from;
            const spanTo   = parent?.to   ?? node.to;
            if (cursorInSpan(cursorPos, spanFrom, spanTo)) return;
            if (node.name === "URL") {
              decorations.push(CLICKABLE_LINK.range(spanFrom, spanTo));
            }
            decorations.push(HIDDEN_DECORATION.range(node.from, node.to));
            return;
          }

          if (PARENT_SPAN_MARKS.has(node.name)) {
            const parent = node.node.parent;
            if (parent?.name === "FencedCode") {
              if (view.state.doc.lineAt(node.from).number === cursorLine) return;
              decorations.push(HIDDEN_DECORATION.range(node.from, node.to));
              return;
            }
            const spanFrom = parent?.from ?? node.from;
            const spanTo   = parent?.to   ?? node.to;
            if (cursorInSpan(cursorPos, spanFrom, spanTo)) return;
            decorations.push(HIDDEN_DECORATION.range(node.from, node.to));
            return;
          }

          if (node.name === "HorizontalRule") {
            if (view.state.doc.lineAt(node.from).number === cursorLine) return;
            decorations.push(HR_DECORATION.range(node.from, node.to));
            return;
          }

          // QuoteMark (">") goes raw when cursor is on the same blockquote line.
          // Skip if the line is fully replaced by a callout widget to avoid overlap.
          if (node.name === "QuoteMark") {
            const lineStart = view.state.doc.lineAt(node.from).from;
            if (calloutReplacedLineStarts.has(lineStart)) return;
            if (nodeContainsCursorLine(view, node.from, node.to, cursorLine)) return;
            decorations.push(HIDDEN_DECORATION.range(node.from, endWithSpace(view.state, node.to)));
          }
        },
      });
    }

    return Decoration.set(decorations, true);
  }
}

export const livePreview = ViewPlugin.fromClass(LivePreviewPlugin, {
  decorations: (v) => v.decorations,
});
