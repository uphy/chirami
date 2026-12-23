import { syntaxTree } from "@codemirror/language";
import { EditorState, TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { codePasteTransaction, listPasteTransaction } from "./listPaste";
import {
  htmlFormatting,
  isPreformattedHtml,
  isSingleImageHtml,
  joinLineElements,
  normalizedHtml,
  TABBED_TEXT_ATTRIBUTE,
} from "./pasteHtml";
import { isMarkdownText, normalizeListLines } from "./pasteText";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { postToSwift } from "../bridge";
import { hasCapability } from "../capabilities";

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
});
turndown.use(gfm);

// Turndown's built-in listItem rule hardcodes space-based indentation:
// "*" + 3 spaces for the marker, and 4 spaces per nesting level. Chirami
// indents with tabs (see `indentUnit.of("\t")` in editor.ts), so pasting HTML
// from Notion or a browser would mix tabs and spaces in the same list — Tab /
// Shift+Tab and the Live Preview depth calculation both misbehave on such
// lines. Emit the house style instead: "- " / "N. " markers, one tab per level.
//
// Tab width is safe for CommonMark nesting: a tab advances to the next multiple
// of 4, which always lands at or past the parent item's content column and
// short of the next one (2 -> 4, 6 -> 8, 10 -> 12, ...).
turndown.addRule("listItem", {
  filter: "li",
  replacement(content, node) {
    // Trailing newlines are dropped before indenting: a <p> inside <li> (Google
    // Docs, Notion) ends with "\n\n", and indenting that left a tab-only line
    // between items, turning a tight list loose.
    const body = content
      .replace(/^\n+/, "")
      .replace(/\n+$/, "")
      // The same <p> would put an empty line above a nested list.
      .replace(/^([^\n]+)\n\n(?=- |1\. )/, "$1\n")
      // A checkbox that arrives as text, as from Notion.
      .replace(/^\\\[([ \u00a0xX])\\\](?=\s|$)/, "[$1]")
      .replace(/\n/gm, "\n\t");

    const parent = node.parentNode as HTMLElement | null;
    let prefix = "- ";
    if (parent && parent.nodeName === "OL") {
      const start = parent.getAttribute("start");
      const index = Array.prototype.indexOf.call(parent.children, node);
      prefix = `${start ? Number(start) + index : index + 1}. `;
    }

    return prefix + body + (node.nextSibling ? "\n" : "");
  },
});

function styleOf(node: HTMLElement): string {
  return (node.getAttribute("style") ?? "").replace(/\s+/g, "").toLowerCase();
}

// Google Docs wraps the whole clipboard in
// `<b style="font-weight:normal" id="docs-internal-guid-…">`, which Turndown
// would turn into "**" lines around everything. Unwrap it.
turndown.addRule("googleDocsWrapper", {
  filter: (node) =>
    node.nodeName === "B" && (node.getAttribute("id") ?? "").startsWith("docs-internal-guid"),
  replacement: (content) => content,
});

// Google Docs expresses bold/italic as inline styles on <span>.
turndown.addRule("styledSpan", {
  filter: (node) => {
    if (node.nodeName !== "SPAN") return false;
    const style = styleOf(node as HTMLElement);
    return /font-weight:(700|bold)/.test(style) || style.includes("font-style:italic");
  },
  replacement: (content, node) => {
    if (!content.trim()) return content;
    const style = styleOf(node as HTMLElement);
    let out = content;
    if (style.includes("font-style:italic")) out = `*${out}*`;
    if (/font-weight:(700|bold)/.test(style)) out = `**${out}**`;
    return out;
  },
});

// A <br> becomes a plain newline: Chirami shows the source, so CommonMark's
// trailing-two-spaces hard break is only invisible junk at the end of the line.
// Inside a table cell a newline would end the row, so keep the tag there.
turndown.addRule("lineBreak", {
  filter: "br",
  replacement: (_content, node) => {
    for (let p = node.parentNode; p; p = p.parentNode) {
      if (p.nodeName === "TD" || p.nodeName === "TH") return "<br>";
    }
    return "\n";
  },
});

// Slack / GitHub emoji are <img alt=":name:">; keep the shortcode instead of a
// remote image link.
turndown.addRule("emojiImage", {
  filter: (node) => {
    if (node.nodeName !== "IMG") return false;
    const alt = node.getAttribute("alt") ?? "";
    return alt.length > 2 && alt.startsWith(":") && alt.endsWith(":") && !alt.includes(" ");
  },
  replacement: (_content, node) => (node as HTMLElement).getAttribute("alt") ?? "",
});

// A table row is a single line, and "|" would start another cell.
turndown.addRule("tableCell", {
  filter: ["th", "td"],
  replacement: (content, node) => {
    const text = content.trim().replace(/\s*\n\s*/g, "<br>").replace(/\\?\|/g, "\\|");
    return (node.previousSibling ? " " : "| ") + text + " |";
  },
});

// Tables that Markdown cannot express, already laid out by normalizedHtml().
turndown.addRule("tabbedText", {
  filter: (node) => node.hasAttribute(TABBED_TEXT_ATTRIBUTE),
  replacement: (_content, node) => `\n\n${turndown.escape(node.textContent ?? "")}\n\n`,
});

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

// Turndown escapes every "_" it finds in a text node, so `user_name` lands
// in the note as `user\_name` and the backslash stays visible in Live
// Preview. CommonMark never reads an intraword "_" run as emphasis: such a run
// is both left- and right-flanking and is preceded by a non-punctuation
// character, so it can neither open nor close. The backslash buys nothing and
// costs a wrong character in every identifier pasted from a doc.
//
// Drop the escape only for runs with a letter or digit on both sides. A run at
// either edge of the text node has no known neighbour there — an adjacent
// inline element could supply one — so it stays escaped.
function unescapeIntrawordUnderscores(escaped: string): string {
  let out = "";
  let i = 0;
  while (i < escaped.length) {
    if (escaped[i] !== "\\" || i + 1 >= escaped.length) {
      out += escaped[i];
      i += 1;
      continue;
    }
    if (escaped[i + 1] !== "_") {
      // Copy any other escape pair verbatim, "\\\\" included: consuming both
      // characters keeps a literal backslash from being read as the opener of
      // the escape that follows it.
      out += escaped.slice(i, i + 2);
      i += 2;
      continue;
    }

    let end = i;
    let run = "";
    while (escaped[end] === "\\" && escaped[end + 1] === "_") {
      run += "_";
      end += 2;
    }
    const before = out[out.length - 1];
    const after = escaped[end];
    const intraword =
      before !== undefined &&
      after !== undefined &&
      WORD_CHAR_RE.test(before) &&
      WORD_CHAR_RE.test(after);
    out += intraword ? run : escaped.slice(i, end);
    i = end;
  }
  return out;
}

const escapeMarkdown = turndown.escape.bind(turndown);
turndown.escape = (text: string) => unescapeIntrawordUnderscores(escapeMarkdown(text));

/** The same conversion for text that is Markdown already. */
const literalTurndown: TurndownService = Object.create(turndown, { escape: { value: (text: string) => text } });

function bodyToMarkdown(body: HTMLElement, service = turndown): string {
  // Browsers copy the spaces around bold text, links and code as non-breaking
  // ones. They look the same, but searching and running a command then fail.
  return normalizeListLines(service.turndown(body).replace(/\u00a0/g, " "));
}

/** Converts pasted HTML into Chirami-flavored Markdown (tab-indented lists). */
export function htmlToMarkdown(html: string): string {
  return bodyToMarkdown(normalizedHtml(html));
}

/** What to paste for the HTML on the clipboard and the plain text next to it. */
export function clipboardToMarkdown(html: string, plain: string): string {
  // Code copied from an editor (VS Code, JetBrains) arrives as `white-space:
  // pre` HTML; converting it would escape `*`/`#`, split every line into a
  // paragraph and drop indentation, so use the plain text.
  if (!html || isPreformattedHtml(html)) return normalizeListLines(plain);
  const body = normalizedHtml(html);
  // Markdown typed into a chat or a mail. Escaped like other text it would end
  // up as "\- a", which is neither a list nor what was copied.
  const formatting = htmlFormatting(body);
  if (formatting !== "structure" && isMarkdownText(plain)) {
    if (formatting === "none") return normalizeListLines(plain);
    joinLineElements(body);
    return bodyToMarkdown(body, literalTurndown);
  }
  return bodyToMarkdown(body) || normalizeListLines(plain);
}

function isUrl(text: string): boolean {
  if (text.includes("\n")) return false;
  try {
    const url = new URL(text);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "";
  } catch {
    return false;
  }
}

/** Inserts `text` at the selection as one paste: its own undo step, scrolled into view. */
export function pasteTransaction(state: EditorState, text: string): TransactionSpec {
  return { ...state.replaceSelection(text), scrollIntoView: true, userEvent: "input.paste" };
}

/** Spreadsheets put a picture next to the text; copying an image puts its address there. */
function isImageOnly(html: string, plain: string): boolean {
  return html ? isSingleImageHtml(html) : plain === "" || isUrl(plain);
}

export const smartPaste = EditorView.domEventHandlers({
  paste(event, view) {
    const data = event.clipboardData;
    if (!data) return false;

    const { state } = view;
    const html = data.getData("text/html");
    const rawPlain = data.getData("text/plain");
    const plainText = rawPlain.trim();

    // 1. Image (only when the host can persist pasted images)
    const imageItem = hasCapability("pasteImage") && isImageOnly(html, plainText)
      ? Array.from(data.items).find((it) => it.type.startsWith("image/"))
      : undefined;
    if (imageItem) {
      const file = imageItem.getAsFile();
      if (file) {
        event.preventDefault();
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = reader.result as string;
          postToSwift({ type: "pasteImage", dataUrl });
        };
        reader.readAsDataURL(file);
        return true;
      }
    }

    const paste = (transaction: TransactionSpec) => {
      event.preventDefault();
      view.dispatch(transaction);
      return true;
    };

    // Inside code, the text is literal: no link wrapping, no HTML conversion.
    const code = codeAt(state, state.selection.main.from);
    if (code) {
      const transaction = codePasteTransaction(state, rawPlain, code);
      return transaction !== null && paste(transaction);
    }

    // 2. URL (takes priority over HTML per spec)
    if (isUrl(plainText)) {
      return paste({
        ...pasteTransaction(state, `[](${plainText})`),
        selection: { anchor: state.selection.main.from + 1 },
      });
    }

    // 3. HTML and Markdown
    const text = clipboardToMarkdown(html, rawPlain);
    if (!text) return false;

    // 4. Lists, and text with several lines pasted into a list item or a quote,
    // are fitted to the line at the cursor.
    const transaction = listPasteTransaction(state, text);
    if (transaction) return paste(transaction);

    // 5. Plain text → default handling
    if (text === rawPlain) return false;
    // In the middle of a line, "• x" is no list item.
    const line = state.doc.lineAt(state.selection.main.from);
    const inLine = state.sliceDoc(line.from, state.selection.main.from).trim() !== "";
    if (inLine && text === normalizeListLines(rawPlain) && !rawPlain.includes("\n")) return false;
    return paste(pasteTransaction(state, text));
  },
});

const CODE_NODES = new Set(["FencedCode", "CodeBlock", "InlineCode"]);

/** The code that the text at `pos` is part of, or null. */
function codeAt(state: EditorState, pos: number): SyntaxNode | null {
  let code: SyntaxNode | null = null;
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (!CODE_NODES.has(node.name)) continue;
    // Right behind the closing backtick the code is over.
    if (node.name === "InlineCode" && node.to === pos) continue;
    // The opening fence line itself is not "inside" the code.
    if (node.name === "FencedCode" && state.doc.lineAt(node.from).number === state.doc.lineAt(pos).number) continue;
    // Code in a Markdown code block has a syntax tree of its own; the block around it counts.
    code = node;
  }
  return code;
}

// Cmd+Shift+V: force plain text paste via Swift (navigator.clipboard is blocked in WKWebView)
export const plainPasteKeymap = [
  {
    key: "Mod-Shift-v",
    run: (_view: EditorView) => {
      postToSwift({ type: "plainPaste" });
      return true;
    },
  },
];
