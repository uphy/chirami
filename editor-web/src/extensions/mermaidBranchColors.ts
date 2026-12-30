import type { ResolvedTheme } from "./mermaidRenderer";

type RGB = [number, number, number];

const channels = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as RGB;

const toHex = (rgb: RGB) => `#${rgb.map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("")}`;

/** Relative luminance, as WCAG defines it. */
function luminance(rgb: RGB): number {
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast of two "#rrggbb" colors, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(channels(a)), luminance(channels(b))].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

function hueAndSaturation([r, g, b]: RGB): [hue: number, saturation: number] {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return [0, 0];
  const hue = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue * 60, d / (1 - Math.abs(2 * max - d - 1))];
}

function fromHsl(hue: number, s: number, l: number): RGB {
  const channel = (offset: number) => {
    const t = (((offset + hue / 30) % 12) + 12) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(t - 3, 9 - t, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

/** The hue and saturation given, as light as it takes to have this contrast with a dark background. */
function standOut(hue: number, saturation: number, background: string, target: number, lift: number): string {
  const wanted = target * (luminance(channels(background)) + 0.05) - 0.05;
  let [low, high] = [0, 1];
  for (let i = 0; i < 20; i++) {
    const middle = (low + high) / 2;
    if (luminance(fromHsl(hue, saturation, middle)) < wanted) low = middle;
    else high = middle;
  }
  return toHex(fromHsl(hue, saturation, Math.min(1, high + lift)));
}

/** Contrast of the text on a branch. The events of a timeline are a little lighter than this. */
const TEXT_CONTRAST = 5;
/** Contrast of a branch with the background, where the text leaves a choice. */
const BRANCH_CONTRAST = { min: 1.5, max: 3 };

/** How far Mermaid turns the hue for the branches after the third. */
const HUE_STEPS = [30, 60, 90, 120, 150, 210, 270, 300, 330];

/**
 * The colors of branches, sections, and columns on a dark note (Mermaid's `cScale`).
 *
 * In dark mode Mermaid takes 75 points of lightness off the color of the nodes.
 * That of a dark note has fewer than that, so every branch would be black. These
 * have the same hues, in between the background and the text. `lift` is lightness
 * to add for a diagram that takes it off again, from 0 to 1.
 */
export function darkBranchColors(theme: ResolvedTheme, lift = 0): string[] {
  const target = contrast(theme.bg, theme.text) / TEXT_CONTRAST;
  return scale(theme, Math.min(BRANCH_CONTRAST.max, Math.max(BRANCH_CONTRAST.min, target)), lift);
}

/** The same for the curves of a radar chart and the sets of a venn diagram, which are lines, so they can be lighter. */
export function darkCurveColors(theme: ResolvedTheme): string[] {
  return scale(theme, contrast(theme.bg, theme.text) / 2);
}

function scale({ bg, surface, surfaceStrong }: ResolvedTheme, target: number, lift = 0): string[] {
  const [hue, saturation] = hueAndSaturation(channels(surface));
  return [
    ...[surface, surfaceStrong, bg].map((color) => hueAndSaturation(channels(color))),
    ...HUE_STEPS.map((step) => [hue + step, saturation] as const),
  ].map(([h, s]) => standOut(h, s, bg, target, lift));
}
