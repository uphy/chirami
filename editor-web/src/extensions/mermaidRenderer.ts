import { handDrawn } from "@mermaid-js/plugin-hand-drawn";
import { math } from "@mermaid-js/plugin-math";
import mermaid, { type InitializeConfig } from "mermaid";
import { subgraphLayout } from "./mermaidSubgraphLayout";

/** The colors and the font of a note, as concrete values. */
export interface ResolvedTheme {
  isDark: boolean;
  bg: string;
  text: string;
  accent: string;
  muted: string;
  surface: string;
  surfaceStrong: string;
  fontFamily: string;
}

// Names of the layouts registered below.
const SUBGRAPH_LAYOUT = "chirami-subgraphs";
const MINDMAP_LAYOUT = "chirami-mindmap";

/** The settings every diagram starts from. A diagram's own config wins over them. */
export function mermaidConfig(theme: ResolvedTheme): InitializeConfig {
  // Mermaid 13 widens every node to 180px and draws right-angled lines. Notes are
  // narrow, so a diagram would be scaled down until its text is hard to read.
  const compact = { minNodeWidth: 0, wrappingWidth: 200, curve: "basis" } as const;
  return {
    startOnLoad: false,
    theme: "base",
    // Write plain colors into the SVG. By default Mermaid leaves them to CSS that
    // the WebKit of the oldest supported macOS may not know.
    output: { cssVariables: false },
    flowchart: { ...compact, layout: SUBGRAPH_LAYOUT },
    state: compact,
    class: { layout: SUBGRAPH_LAYOUT, curve: compact.curve },
    mindmap: { layout: MINDMAP_LAYOUT },
    themeVariables: {
      darkMode: theme.isDark,
      background: theme.bg,
      fontFamily: theme.fontFamily,
      // Nodes
      primaryColor: theme.surface,
      primaryTextColor: theme.text,
      primaryBorderColor: theme.muted,
      secondaryColor: theme.surfaceStrong,
      secondaryTextColor: theme.text,
      tertiaryColor: theme.bg,
      tertiaryTextColor: theme.text,
      // Text and lines
      textColor: theme.text,
      lineColor: theme.muted,
      // Edge labels / notes / clusters
      edgeLabelBackground: theme.bg,
      noteBkgColor: theme.surfaceStrong,
      noteTextColor: theme.text,
      noteBorderColor: theme.muted,
      clusterBkg: theme.surfaceStrong,
      clusterBorder: theme.muted,
      titleColor: theme.accent,
    },
  };
}

/** The settings that depend on where the diagram is drawn. */
export function renderConfig(availableWidth: number): InitializeConfig {
  // A gantt chart is 1200px wide unless it is told how much room there is.
  return availableWidth > 0 ? { gantt: { useWidth: availableWidth } } : {};
}

/**
 * Removes Font Awesome icons. The editor does not have that font, and Mermaid
 * shows an icon it cannot draw as the text the user typed, such as "fa:fa-car".
 */
export function withoutIcons(code: string): string {
  if (!/^\s*(?:flowchart|graph|mindmap)\b/m.test(code)) return code;
  // The lines stay, so that an error still names the right one. A label of
  // nothing but an icon turns into a space, because it must not be empty.
  return code
    .replace(/^[ \t]*::icon\([^)\n]*\)[ \t]*$/gm, "")
    .replace(/\bfa[bklrs]?:fa-[\w-]+[ \t]*(?=[\])}"|/\\]|$)/gm, "\u00a0")
    .replace(/\bfa[bklrs]?:fa-[\w-]+[ \t]*/g, "");
}

void mermaid.registerPlugins([
  math,
  handDrawn,
  [
    { kind: "layout", name: SUBGRAPH_LAYOUT, loader: async () => subgraphLayout },
    { kind: "layout", name: MINDMAP_LAYOUT, loader: async () => (await import("./mermaidMindmapLayout")).mindmapLayout },
  ],
]);

// Used while the theme of the note is not known.
mermaid.initialize({ startOnLoad: false, theme: "neutral" });

let appliedTheme: ResolvedTheme | null = null;

/** Draws a diagram that is shown where `availableWidth` pixels are free. */
export function drawDiagram(
  id: string,
  code: string,
  theme: ResolvedTheme | null,
  availableWidth: number,
): Promise<{ svg: string }> {
  if (theme && theme !== appliedTheme) {
    mermaid.initialize(mermaidConfig(theme));
    appliedTheme = theme;
  }
  return mermaid.render(id, withoutIcons(code), { config: renderConfig(availableWidth) });
}
