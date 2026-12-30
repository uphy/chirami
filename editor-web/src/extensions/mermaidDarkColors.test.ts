// Mermaid draws without a browser, so these tests look at the colors of real diagrams.
import { describe, expect, it } from "vitest";
import { contrast } from "./mermaidBranchColors";
import { type ResolvedTheme, drawDiagram } from "./mermaidRenderer";

const note = (bg: string, text: string, surface: string, surfaceStrong: string, isDark = true): ResolvedTheme =>
  ({ isDark, bg, text, accent: text, muted: text, surface, surfaceStrong, fontFamily: "sans-serif" });

const green = note("#212e23", "#dcebde", "#303d32", "#3f4c41");
const gray = note("#292a2c", "#e4e5e7", "#38393b", "#474849");
const black = note("#000000", "#ffffff", "#333333", "#474747");
const lowContrast = note("#002b36", "#93a1a1", "#14373f", "#254b54");
const light = note("#fff5b8", "#302c17", "#f1e6b1", "#e2d7a5", false);

let count = 0;
const draw = async (code: string, theme: ResolvedTheme) => (await drawDiagram(`dark-${count++}`, code, theme, 430)).svg;

/** The colors of everything but text. */
const shapeColors = (svg: string) =>
  new Set(Array.from(svg.replace(/<text[^]*?<\/text>/g, "").matchAll(/(?:fill|stroke)="(#[0-9a-f]{6})"/g), ([, color]) => color));
/** The colors of the lines of a mindmap, one for each branch. */
const branchColors = (svg: string) =>
  [...new Set(Array.from(svg.matchAll(/<path[^>]*stroke="(#[0-9a-f]{6})"/g), ([, color]) => color))];

const map = `mindmap\n root((r))\n${Array.from({ length: 12 }, (_, i) => `  branch${i}\n   leaf${i}\n`).join("")}`;

describe("on a dark note", () => {
  describe.each([
    ["mindmap", map],
    ["mindmap of all shapes", "mindmap\n r\n  a[a]\n  b(b)\n  c))c((\n  d{{d}}\n  e)e("],
    ["timeline", "timeline\n section A\n  2024 : a : b\n section B\n  2025 : c"],
    ["kanban", "kanban\n a[A]\n  t[T]\n b[B]\n  u[U]"],
    ["treemap", 'treemap-beta\n"S"\n  "a": 10\n"T"\n  "b": 20'],
    ["venn", 'venn-beta\n set A["A"]\n set B["B"]\n union A,B["C"]'],
    ["radar", 'radar-beta\n axis a["A"], b["B"], c["C"]\n curve x["X"]{1,2,3}'],
  ])("%s", (_name, code) => {
    it.each([["green", green], ["gray", gray], ["low contrast", lowContrast]])("has nothing black: %s", async (_theme, theme) => {
      const colors = shapeColors(await draw(code, theme));
      expect(colors.size).toBeGreaterThan(1);
      expect(colors).not.toContain("#000000");
    });
  });

  it.each([
    ["green", green, 2, 4.8],
    ["gray", gray, 2, 4.8],
    ["black", black, 2.9, 4.8],
    // There is less room between this background and its text.
    ["low contrast", lowContrast, 1.45, 3.4],
  ])("sets branches apart from the note and from their text: %s", async (_name, theme, fromNote, fromText) => {
    const branches = branchColors(await draw(map, theme));
    expect(branches.length).toBeGreaterThan(0);
    for (const branch of branches) {
      expect(contrast(branch, theme.bg)).toBeGreaterThan(fromNote);
      expect(contrast(branch, theme.text)).toBeGreaterThan(fromText);
    }
  });

  it("gives branches different colors", async () => {
    expect(branchColors(await draw(map, green)).length).toBeGreaterThan(8);
  });

  it("sets the columns of a kanban board apart, which Mermaid draws darker than branches", async () => {
    const svg = await draw("kanban\n a[A]\n  t[T]\n b[B]\n  u[U]", lowContrast);
    const columns = [...shapeColors(svg)].filter((color) => color !== lowContrast.bg);
    for (const column of columns) expect(contrast(column, lowContrast.bg)).toBeGreaterThan(1.4);
  });

  it("gives way to the colors a diagram names", async () => {
    const own = (vars: string) => draw(`---\nconfig:\n  themeVariables:\n    ${vars}\n---\n${map}`, green);
    expect(branchColors(await own('cScale1: "#aa3355"'))).toContain("#aa3355");
    expect(branchColors(await own('cScale: "#aa3355,#aa3355,#aa3355"'))).toEqual(["#aa3355"]);
  });

  it.each(['venn1: "#aa3355"', 'borderColorArray: ["#aa3355", "#3355aa"]'])("gives way to the colors a venn diagram names: %s", async (vars) => {
    const svg = await draw(`---\nconfig:\n  themeVariables:\n    ${vars}\n---\nvenn-beta\n set A["A"]\n set B["B"]`, green);
    expect(shapeColors(svg)).toContain("#aa3355");
  });

  it.each([
    ["---\nconfig:\n  theme: dark\n---\n"],
    ["---\nconfig:\n  mindmap:\n    theme: dark\n---\n"],
    ['%%{init: {"theme": "dark"}}%%\n'],
  ])("leaves alone a theme that a diagram names: %j", async (config) => {
    const ours = branchColors(await draw(map, green));
    const colors = shapeColors(await draw(config + map, green));
    expect(ours.filter((color) => colors.has(color))).toEqual([]);
  });

  it("leaves alone a diagram that turns dark mode off", async () => {
    const vars = 'background: "#ffffff"\n    primaryColor: "#ffdddd"\n    primaryTextColor: "#222222"';
    const code = `---\nconfig:\n  themeVariables:\n    darkMode: false\n    ${vars}\n---\nmindmap\n r\n  a\n  b\n  c`;
    // The pink of the nodes, 25 points darker and with the hue turned.
    expect(branchColors(await draw(code, green))).toContain("#ffae5d");
  });

  it("is not misled by the name of another diagram, or by the word theme", async () => {
    const plain = branchColors(await draw("mindmap\n r\n  a\n  b", green));
    expect(branchColors(await draw("mindmap\n r\n  kanban\n  theme: dark", green))).toEqual(plain);
  });
});

it("leaves the branches on a light note to Mermaid", async () => {
  expect(branchColors(await draw("mindmap\n r\n  a\n  b\n  c", light))).toMatchInlineSnapshot(`
    [
      "#c3ac45",
      "#ffe338",
      "#abde45",
    ]
  `);
});
