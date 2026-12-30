import type { ExtensionPlugin } from "@mermaid-js/core";
import { handDrawn } from "@mermaid-js/plugin-hand-drawn";
import { math } from "@mermaid-js/plugin-math";
import mermaid, { type InitializeConfig } from "mermaid";
import { darkBranchColors, darkCurveColors } from "./mermaidBranchColors";
import { readableGanttAxis } from "./mermaidGanttAxis";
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

// Names of layouts. Mermaid 11 used "dagre" for charts, also when a diagram asked for "elk".
const SUBGRAPH_LAYOUT = "dagre";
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
 * Leaves out Font Awesome icons. The editor does not have that font, and Mermaid
 * shows an icon it cannot draw as the text the user typed, such as "fa:fa-car".
 */
const withoutIcons: ExtensionPlugin = {
  kind: "extension",
  id: "chirami-without-icons",
  inline: [
    {
      pattern: /fa[bdklrs]?:fa-[\w-]+ ?/,
      box: (_source, { font }) => ({ width: 0, height: font.size, baseline: font.size, node: { tag: "g" } }),
    },
  ],
};

/** Removes the icons of a mindmap, which would leave an empty space in the item. */
function withoutMindmapIcons(code: string): string {
  // The lines stay, so that an error still names the right one.
  return /^\s*mindmap\b/m.test(code) ? code.replace(/^[ \t]*::icon\([^)\n]*\)[ \t]*$/gm, "") : code;
}

void mermaid.registerPlugins([
  math,
  handDrawn,
  withoutIcons,
  readableGanttAxis,
  [
    { kind: "layout", name: SUBGRAPH_LAYOUT, loader: async () => subgraphLayout },
    { kind: "layout", name: "elk", loader: async () => subgraphLayout },
    { kind: "layout", name: MINDMAP_LAYOUT, loader: async () => (await import("./mermaidMindmapLayout")).mindmapLayout },
  ],
]);

// Used while the theme of the note is not known.
mermaid.initialize({ startOnLoad: false, theme: "neutral" });

/**
 * The colors that Mermaid would make black on a dark note. None for a diagram that
 * names a theme of its own or turns dark mode off, as they would replace its colors.
 */
async function darkColors(code: string, theme: ResolvedTheme): Promise<InitializeConfig["themeVariables"]> {
  const parsed = await mermaid.parse(code, { suppressErrors: true });
  if (!parsed) return undefined;
  const { theme: shared, themeVariables, [parsed.diagramType]: own } = parsed.config as Record<string, unknown>;
  const named = (own as { theme?: unknown } | undefined)?.theme ?? shared ?? "base";
  const { darkMode, borderColorArray } = (themeVariables ?? {}) as Record<string, unknown>;
  if (named !== "base" || darkMode === false || darkMode === "false") return undefined;
  switch (parsed.diagramType) {
    case "radar":
      // The rings are laid over each other, and would add up to a grey as light as the curves.
      return { cScale: darkCurveColors(theme), radar: { graticuleOpacity: 0.08 } };
    case "venn":
      // Mermaid takes these for the diagram's own, which win over its list of colors.
      if (borderColorArray) return undefined;
      return Object.fromEntries(darkCurveColors(theme).slice(0, 8).map((color, i) => [`venn${i + 1}`, color]));
    case "kanban":
      // Mermaid draws the columns 10 points darker than these.
      return { cScale: darkBranchColors(theme, 0.1) };
    default:
      return { cScale: darkBranchColors(theme) };
  }
}

let appliedTheme: ResolvedTheme | null = null;

/** Draws a diagram that is shown where `availableWidth` pixels are free. */
export async function drawDiagram(
  id: string,
  code: string,
  theme: ResolvedTheme | null,
  availableWidth: number,
): Promise<{ svg: string }> {
  const source = withoutMindmapIcons(code);
  // Asked before the theme is applied: another diagram may be drawn while this one waits.
  const colors = theme?.isDark ? await darkColors(source, theme) : undefined;
  if (theme && theme !== appliedTheme) {
    mermaid.initialize(mermaidConfig(theme));
    appliedTheme = theme;
  }
  const config = renderConfig(availableWidth);
  if (colors) config.themeVariables = colors;
  return mermaid.render(id, source, { config });
}
