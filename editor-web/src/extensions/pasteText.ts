// Reading the plain text on the clipboard.

import { GFM, parser } from "@lezer/markdown";
import { closesFence, openingFence } from "./listPaste";

const SPACE = "[ \\t\\u00a0\\u2000-\\u200a\\u202f\\u205f\\u3000]";
const TEXT_BULLETS = "•◦▪";
const LIST_LINE_RE = new RegExp(
  `^(${SPACE}*)([-*+${TEXT_BULLETS}]|\\d{1,9}[.)])(${SPACE}+)(?:\\[([ \\u00a0xX])\\](${SPACE}+|$))?`,
);

/** Ordinary spaces of about the same width: a full-width space is as wide as two. */
function ordinarySpaces(text: string): string {
  return text.replace(/\u3000/g, "  ").replace(/[^ \t]/g, " ");
}

/** The start of a list line, up to its text, as Markdown needs it. */
function listLineStart([, indent, marker, gap, box, boxGap]: RegExpExecArray): string {
  const isTextBullet = TEXT_BULLETS.includes(marker);
  const start = ordinarySpaces(indent) + (isTextBullet ? "-" : marker);
  const space = isTextBullet || ordinarySpaces(gap) !== gap ? " " : gap;
  return start + space + (box === undefined ? "" : `[${box === "\u00a0" ? " " : box}]${ordinarySpaces(boxGap)}`);
}

/**
 * Rewrites list lines that Markdown does not read as such: indented with
 * non-breaking or full-width spaces, as copied from web pages and chats, or
 * with "•" as the marker. Other lines, and code, stay as they are.
 */
export function normalizeListLines(text: string): string {
  let fence: string | null = null;
  return text.split("\n").map((line) => {
    if (fence !== null) {
      if (closesFence(line.trim(), fence)) fence = null;
      return line;
    }
    const match = LIST_LINE_RE.exec(line);
    const rest = line.slice(match?.[0].length ?? 0);
    fence = openingFence(rest.trim());
    return match ? listLineStart(match) + rest : line;
  }).join("\n");
}

const markdownParser = parser.configure(GFM);
const MARKDOWN_NODES = new Set(["ListItem", "FencedCode", "Table", "StrongEmphasis", "InlineCode"]);

/** Whether plain text is written in Markdown. Goes by syntax that hardly occurs in other text. */
export function isMarkdownText(text: string): boolean {
  let found = false;
  markdownParser.parse(text.replace(/[\u00a0\u3000]/g, " ")).iterate({
    enter: ({ name }) => {
      found ||= MARKDOWN_NODES.has(name) || name.startsWith("ATXHeading");
      return !found;
    },
  });
  return found;
}
