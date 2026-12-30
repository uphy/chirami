import type { SyntaxNode } from "@lezer/common";

/** Nodes whose URL is a link destination, which has a syntax of its own. */
const DESTINATION_PARENTS = new Set(["Link", "Image", "LinkReference"]);

// A backslash escapes ASCII punctuation only. In one pass with the references:
// "\&amp;" is an escaped "&", not a reference.
const ESCAPE_OR_REFERENCE_RE = /\\([!-/:-@[-`{-~])|&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]*));/gi;
const REFERENCE_RE = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]*));/gi;

const SCHEME_AND_HOST_RE = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i;

/**
 * The URL that a "URL" node of the Markdown syntax tree stands for, ready to be
 * opened: read the way CommonMark reads it, then percent-encoded.
 */
export function urlOfNode(node: SyntaxNode, source: string): string {
  const parent = node.parent?.name ?? "";
  if (DESTINATION_PARENTS.has(parent)) {
    const destination = source.startsWith("<") && source.endsWith(">") ? source.slice(1, -1) : source;
    return encodeUrl(destination.replace(ESCAPE_OR_REFERENCE_RE, (match, escaped, decimal, hex, name) =>
      escaped ?? characterReference(match, decimal, hex, name)));
  }
  // Backslashes are ordinary characters in "<https://…>".
  if (parent === "Autolink") return encodeUrl(source.replace(REFERENCE_RE, characterReference));
  // A bare URL is what was pasted.
  return encodeUrl(source);
}

/** GFM autolinks like "www.example.com" carry no scheme. */
export function withScheme(url: string): string {
  return /^www\./i.test(url) ? `https://${url}` : url;
}

function characterReference(match: string, decimal?: string, hex?: string, name?: string): string {
  if (name === undefined) {
    const code = decimal === undefined ? parseInt(hex!, 16) : parseInt(decimal, 10);
    const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return valid ? String.fromCodePoint(code) : "\ufffd";
  }
  const element = document.createElement("textarea");
  element.innerHTML = match;
  const text = element.value;
  // HTML also takes "&notit;" for "&not" and "it;". CommonMark does not.
  return text.endsWith(";") && name !== "semi" ? match : text;
}

/**
 * Percent-encodes what a URL cannot hold and keeps the escapes it has. Swift's
 * URL(string:) must not find anything left to encode: it would encode the
 * whole URL again and turn "%20" into "%2520".
 */
function encodeUrl(text: string): string {
  const url = withScheme(text);
  // Swift encodes the host by itself, in the way that hosts need.
  const start = SCHEME_AND_HOST_RE.exec(url)?.[0] ?? "";
  const [beforeHash, ...fragment] = url.slice(start.length).split("#");
  const encoded = encodeCharacters(beforeHash);
  // Only the first "#" starts the fragment.
  return start + (fragment.length > 0 ? `${encoded}#${encodeCharacters(fragment.join("%23"))}` : encoded);
}

function encodeCharacters(text: string): string {
  return text.replace(/%(?![\dA-Fa-f]{2})|[^\dA-Za-z_%!$&'()*+,\-./:;=?@~]/gu, (char) =>
    // Half of a surrogate pair has no encoding.
    encodeURIComponent(/^[\ud800-\udfff]$/u.test(char) ? "\ufffd" : char));
}
