import { openLink } from "./keymap";

const XLINK_NS = "http://www.w3.org/1999/xlink";
const OPENABLE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * The URL to open for a link in a rendered diagram, or null when it must not be
 * opened. Relative links have nothing to be relative to, so they are null too.
 */
export function diagramLinkUrl(href: string | null): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  // Same rule as openLink: "www.example.com" carries no scheme.
  const absolute = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed;
  let url: URL;
  try {
    url = new URL(absolute);
  } catch {
    return null;
  }
  // Return the parsed form, not the input, so that what was checked is what is opened.
  return OPENABLE_PROTOCOLS.has(url.protocol) ? url.href : null;
}

/**
 * Click handler for an element that holds a rendered diagram. Links in the
 * diagram are plain <a> elements, and following one would replace the editor
 * page with the link's target. Clicks outside a link are left alone.
 */
export function handleDiagramClick(event: MouseEvent): void {
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest("a");
  if (!link) return;
  event.preventDefault();
  // An SVG link may carry either attribute, depending on the version of Mermaid.
  openLink(diagramLinkUrl(link.getAttribute("href") ?? link.getAttributeNS(XLINK_NS, "href")));
}
