// Pasted HTML is brought into one plain shape here before Turndown converts it.
// Every source writes lists, code blocks and tables in its own way.

const RICH_CONTENT = "h1, h2, h3, h4, h5, h6, ul, ol, a[href], [id^='docs-internal-guid']";

/** Marks text that Turndown must take over as it is (see the "tabbedText" rule). */
export const TABBED_TEXT_ATTRIBUTE = "data-chirami-tabbed";

function parse(html: string): HTMLElement {
  return new DOMParser().parseFromString(html, "text/html").body;
}

function all(root: ParentNode, selector: string): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(selector));
}

function isBlank(text: string | null): boolean {
  return !text || text.trim() === "";
}

/** Google Docs checklists: `<li role="checkbox">` with a picture of the box. */
function convertChecklists(body: HTMLElement): void {
  for (const li of all(body, 'li[role="checkbox"]')) {
    for (const img of all(li, 'img[src^="data:"]')) {
      if (img.closest("li") === li) img.remove();
    }
    const paragraph = Array.from(li.children).find((child) => child.tagName === "P");
    paragraph?.replaceWith(...Array.from(paragraph.childNodes));
    const box = document.createElement("input");
    box.setAttribute("type", "checkbox");
    if (li.getAttribute("aria-checked") === "true") box.setAttribute("checked", "");
    li.prepend(box);
  }
}

/** One space follows a checkbox already; drop the ones in front of the text. */
function trimAfterCheckboxes(body: HTMLElement): void {
  for (const box of all(body, 'li > input[type="checkbox"]')) {
    let next = box.nextSibling;
    while (next && isBlank(next.textContent) && (next.nodeType === Node.TEXT_NODE || next.nodeName === "SPAN")) {
      const blank = next;
      next = next.nextSibling;
      blank.remove();
    }
    if (next?.nodeType === Node.TEXT_NODE) next.textContent = next.textContent!.trimStart();
  }
}

function lastItem(list: Element): Element | null {
  return list.lastElementChild?.tagName === "LI" ? list.lastElementChild : null;
}

/** Slack writes one list after the other and gives each its depth in `data-indent`. */
function nestSlackLists(body: HTMLElement): void {
  const open: { depth: number; list: Element }[] = [];
  let previous: Element | null = null;
  for (const list of all(body, "ul[data-indent], ol[data-indent]")) {
    const depth = Number(list.getAttribute("data-indent"));
    if (list.previousElementSibling !== previous || !previous || !isBlank(list.previousSibling === previous ? "" : list.previousSibling?.textContent ?? "")) {
      open.length = 0;
    }
    while (open.length > 0 && open[open.length - 1].depth > depth) open.pop();
    const top = open[open.length - 1];
    if (!top) {
      open.push({ depth, list });
      previous = list;
      continue;
    }
    // The first list of the run stays in place; the others move into it.
    if (top.depth === depth && top.list.tagName === list.tagName) {
      top.list.append(...Array.from(list.children));
      list.remove();
      continue;
    }
    if (top.depth === depth) {
      open.pop();
      if (open.length === 0) {
        open.push({ depth, list });
        previous = list;
        continue;
      }
    }
    const parent = open[open.length - 1];
    (lastItem(parent.list) ?? parent.list).append(list);
    open.push({ depth, list });
  }
}

/** Google Docs and RTF put a nested list next to its parent item, not into it. */
function nestBareLists(body: HTMLElement): void {
  for (const list of all(body, "ul > ul, ul > ol, ol > ul, ol > ol")) {
    const above = list.previousElementSibling;
    if (above?.tagName === "LI") above.append(list);
    else list.replaceWith(...Array.from(list.childNodes));
  }
}

const CODE_LINE_TAGS = new Set(["DIV", "P", "LI", "TR"]);

/** Text of a code block with its line breaks, without the buttons in its frame. */
function codeText(node: Node): string {
  let text = "";
  const endLine = () => {
    if (text !== "" && !text.endsWith("\n")) text += "\n";
  };
  const visit = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) text += n.textContent;
    else if (n.nodeName === "BR") text += "\n";
    else if (n.nodeName === "BUTTON") return;
    else {
      const isLine = CODE_LINE_TAGS.has(n.nodeName);
      if (isLine) endLine();
      n.childNodes.forEach(visit);
      if (isLine) endLine();
    }
  };
  visit(node);
  return text.replace(/^\n+/, "").replace(/\s+$/, "");
}

const LANGUAGE_RE = /(?:^|\s)(?:language|lang|highlight-source|highlight-text)-([\w+#-]+)/;

function codeLanguage(pre: HTMLElement): string {
  for (const el of [...all(pre, "code"), pre, pre.parentElement]) {
    const language = LANGUAGE_RE.exec(el?.className ?? "")?.[1] ?? el?.getAttribute("data-language") ?? el?.getAttribute("data-lang");
    if (language) return language;
  }
  return "";
}

/** `<pre>` in any form becomes `<pre><code class="language-…">`, which Turndown fences. */
function normalizeCodeBlocks(body: HTMLElement): void {
  for (const pre of all(body, "pre")) {
    if (pre.parentElement?.closest("pre")) continue;
    const codes = all(pre, "code");
    const code = document.createElement("code");
    // Labels around the <code> are not part of the code. Some pages use one <code> per line.
    code.textContent = codes.length > 0 ? codes.map(codeText).join("\n") : codeText(pre);
    const language = codeLanguage(pre);
    if (language) code.className = `language-${language}`;
    const block = document.createElement("pre");
    block.append(code);
    const frame = pre.parentElement;
    if (frame && frame !== body && /(?:^|\s)highlight-(?:source|text)-/.test(frame.className)) frame.className = "";
    pre.replaceWith(block);
  }
}

function cellText(cell: HTMLElement): string {
  return (cell.textContent ?? "").replace(/\s+/g, " ").trim();
}

function convertTable(table: HTMLTableElement): void {
  const rows = Array.from(table.rows).filter((row) => row.cells.length > 0);
  if (rows.length === 0) {
    table.remove();
    return;
  }
  const cells = rows.flatMap((row) => Array.from(row.cells));

  // Line numbers next to a code block.
  const blocks = all(table, "pre");
  const outsideCode = cells.map((cell) => {
    const copy = cell.cloneNode(true) as HTMLElement;
    all(copy, "pre").forEach((pre) => pre.remove());
    return copy.textContent;
  });
  if (blocks.length > 0 && outsideCode.every((text) => /^[\d\s]*$/.test(text ?? ""))) {
    table.replaceWith(...blocks.filter((pre) => !/^[\d\s]*$/.test(pre.textContent ?? "")));
    return;
  }
  // A table around the whole content, as in mail.
  if (cells.length === 1) {
    const content = document.createElement("div");
    content.append(...Array.from(cells[0].childNodes));
    table.replaceWith(content);
    return;
  }

  // Markdown tables have no merged cells and no tables in cells.
  if (table.querySelector("table") || cells.some((cell) => cell.colSpan > 1 || cell.rowSpan > 1)) {
    const text = document.createElement("pre");
    text.setAttribute(TABBED_TEXT_ATTRIBUTE, "");
    text.textContent = rows.map((row) => Array.from(row.cells).map(cellText).join("\t")).join("\n").trim();
    table.replaceWith(text);
    return;
  }

  // Markdown needs a header row; take the first one.
  const width = Math.max(...rows.map((row) => row.cells.length));
  const head = document.createElement("thead");
  const rest = document.createElement("tbody");
  rows.forEach((row, index) => {
    const tr = document.createElement("tr");
    for (let i = 0; i < width; i++) {
      const cell = document.createElement(index === 0 ? "th" : "td");
      const source = row.cells[i];
      const align = source?.getAttribute("align");
      if (align) cell.setAttribute("align", align);
      if (source) cell.append(...Array.from(source.childNodes));
      for (const pre of all(cell, "pre")) {
        const lines = (pre.textContent ?? "").split("\n").filter((line) => line.trim() !== "");
        pre.replaceWith(...lines.flatMap((line, n) => {
          const code = document.createElement("code");
          code.textContent = line;
          return n === 0 ? [code] : [document.createElement("br"), code];
        }));
      }
      tr.append(cell);
    }
    (index === 0 ? head : rest).append(tr);
  });
  const result = document.createElement("table");
  result.append(head, rest);
  table.replaceWith(result);
}

/** Parses pasted HTML and unifies the parts that differ between sources. */
export function normalizedHtml(html: string): HTMLElement {
  const body = parse(html);
  all(body, "style, script, meta, title").forEach((el) => el.remove());
  convertChecklists(body);
  trimAfterCheckboxes(body);
  nestSlackLists(body);
  nestBareLists(body);
  normalizeCodeBlocks(body);
  for (const table of all(body, "table") as HTMLTableElement[]) {
    if (body.contains(table)) convertTable(table);
  }
  return body;
}

const STRUCTURE = "h1, h2, h3, h4, h5, h6, li, table, pre, blockquote, hr";
const TEXT_FORMATTING = "b, strong, i, em, code, del, s, strike, img, input, [style*='bold'], [style*='font-weight:7'], [style*='font-weight: 7'], [style*='italic']";

/** Whether HTML has more to it than lines of text: "structure", or only formatted text and links. */
export function htmlFormatting(body: HTMLElement): "structure" | "text" | "none" {
  if (body.querySelector(STRUCTURE)) return "structure";
  const isDocsWrapper = (el: HTMLElement) => el.id.startsWith("docs-internal-guid");
  if (all(body, TEXT_FORMATTING).some((el) => !isDocsWrapper(el))) return "text";
  // Chats and mail turn an address into a link to itself; the text has all of that.
  const address = (url: string | null) => (url ?? "").trim().replace(/^(?:https?:\/\/|mailto:)/, "").replace(/\/$/, "");
  return all(body, "a[href]").some((a) => address(a.getAttribute("href")) !== address(a.textContent)) ? "text" : "none";
}

/**
 * Chats and mail put every line in a `<div>`. Turndown takes each one for a
 * paragraph; join the ones without an empty line between them.
 */
export function joinLineElements(body: HTMLElement): void {
  let paragraph: HTMLElement | null = null;
  for (const line of all(body, "div")) {
    if (line.querySelector("div, p")) continue;
    if (isBlank(line.textContent) && !line.querySelector("img")) {
      paragraph = null;
      line.remove();
    } else if (paragraph && line.previousSibling === paragraph) {
      paragraph.append(document.createElement("br"), ...Array.from(line.childNodes));
      line.remove();
    } else {
      paragraph = document.createElement("p");
      paragraph.append(...Array.from(line.childNodes));
      line.replaceWith(paragraph);
    }
  }
}

/** Pages with code show each line as a table row: at most a number, and the line. */
function isLineTable(table: HTMLTableElement): boolean {
  return Array.from(table.rows).every((row) =>
    Array.from(row.cells).filter((cell) => !/^[\d\s]*$/.test(cell.textContent ?? "")).length <= 1,
  );
}

/**
 * True when every visible piece of the HTML sits in preformatted text
 * (`<pre>` or `white-space: pre*`), as editors produce when copying code.
 * Headings, lists, tables and links never come from there: Google Docs sets
 * `white-space` on all of its text.
 */
export function isPreformattedHtml(html: string): boolean {
  const body = parse(html);
  const inPre = (el: Element) => el.closest("pre") !== null;
  if (all(body, RICH_CONTENT).some((el) => !inPre(el))) return false;
  if ((all(body, "table") as HTMLTableElement[]).some((table) => !inPre(table) && !isLineTable(table))) return false;

  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let sawText = false;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (isBlank(n.textContent)) continue;
    sawText = true;
    let pre = false;
    for (let el = n.parentElement; el && el !== body; el = el.parentElement) {
      if (el.tagName === "PRE" || el.style.whiteSpace.startsWith("pre")) {
        pre = true;
        break;
      }
    }
    if (!pre) return false;
  }
  return sawText;
}

/** True when the HTML shows nothing but at most one image. */
export function isSingleImageHtml(html: string): boolean {
  const body = parse(html);
  all(body, "style, script, title").forEach((el) => el.remove());
  return isBlank(body.textContent) && all(body, "img").length <= 1 && all(body, "table, input").length === 0;
}
