import type { LayoutGraph } from "@mermaid-js/core/layout";
import { describe, expect, it } from "vitest";
import { mindmapLayout } from "./mermaidMindmapLayout";
import { withSubgraphDirections } from "./mermaidSubgraphLayout";

const spacing = { node: 50, rank: 50, edge: 10 };
const padding = { top: 0, right: 0, bottom: 0, left: 0 };

/** A graph from "node" or "node in group", "group" or "group in group", and "a>b". */
function graph(nodes: string[], groups: string[], edges: string[], direction: LayoutGraph["direction"] = "TB"): LayoutGraph {
  const item = (text: string) => {
    const [id, parent] = text.split(" in ");
    return { id, ...(parent && { parent }) };
  };
  return {
    direction,
    spacing,
    nodes: nodes.map((text) => ({ ...item(text), width: 60, height: 30 })),
    groups: groups.map((text) => ({ ...item(text), padding })),
    edges: edges.map((text) => {
      const [source, target] = text.split(">");
      return { id: text, source, target, minLen: 1 };
    }),
  };
}

describe("direction of a subgraph", () => {
  const of = (g: LayoutGraph) => Object.fromEntries(withSubgraphDirections(g).groups.map(({ id, direction }) => [id, direction]));

  it("is across the chart when no edge leaves it", () => {
    expect(of(graph(["a in s", "b in s"], ["s"], ["a>b"]))).toEqual({ s: "LR" });
    expect(of(graph(["a in s", "b in s"], ["s"], ["a>b"], "LR"))).toEqual({ s: "TB" });
  });

  it("is that of the chart when an edge crosses its border", () => {
    expect(of(graph(["a in s", "b in s", "c"], ["s"], ["a>b", "b>c"]))).toEqual({ s: "TB" });
  });

  it("does not count an edge to the subgraph itself as crossing", () => {
    expect(of(graph(["a in s", "c"], ["s"], ["c>s"]))).toEqual({ s: "LR" });
    expect(of(graph(["a in s"], ["s"], ["a>s"]))).toEqual({ s: "LR" });
    expect(of(graph(["a in s"], ["s"], ["s>a"]))).toEqual({ s: "LR" });
  });

  it("turns again in a nested subgraph, also when the outer one comes later", () => {
    expect(of(graph(["a in inner"], ["inner in outer", "outer"], []))).toEqual({ outer: "LR", inner: "TB" });
  });

  it("is measured from the outermost subgraph, however deep the nesting", () => {
    const g = graph(["a in s3", "b in s3"], ["s1", "s2 in s1", "s3 in s2"], ["a>b"], "BT");
    expect(of(g)).toEqual({ s1: "TB", s2: "LR", s3: "LR" });
  });

  it("is the one the diagram names, also when an edge leaves the subgraph", () => {
    const g = graph(["a in s", "b in s", "c"], ["s"], ["a>b", "b>c", "c>a"]);
    g.groups[0].direction = "LR";
    expect(of(g)).toEqual({ s: "LR" });
    // The engine would ignore the direction if the edges went on to the nodes.
    expect(withSubgraphDirections(g).edges.map(({ source, target }) => `${source}>${target}`)).toEqual(["a>b", "s>c", "c>s"]);
  });

  it("does not hang on subgraphs that contain each other", () => {
    expect(Object.keys(of(graph(["a in s"], ["s in t", "t in s"], [])))).toEqual(["s", "t"]);
  });
});

describe("mindmap", () => {
  const branches = ["b1", "b2", "b3", "b4", "b5", "b6"];
  const map = graph(["root", ...branches], [], branches.map((b) => `root>${b}`));

  it("spreads the branches around the root", () => {
    const { nodes } = mindmapLayout(map);
    const root = nodes.get("root")!;
    const around = branches.map((id) => nodes.get(id)!);
    expect(around.some((n) => n.x < root.x) && around.some((n) => n.x > root.x)).toBe(true);
    expect(around.some((n) => n.y < root.y - 30) && around.some((n) => n.y > root.y + 30)).toBe(true);
  });

  it("keeps every node inside the drawing, and apart from the others", () => {
    const { nodes, width, height } = mindmapLayout({ ...map, diagramPadding: 10 });
    const boxes = [...nodes.values()];
    for (const n of boxes) {
      expect(n.x - n.width / 2).toBeGreaterThanOrEqual(9.99);
      expect(n.y - n.height / 2).toBeGreaterThanOrEqual(9.99);
      expect(n.x + n.width / 2).toBeLessThanOrEqual(width - 9.99);
      expect(n.y + n.height / 2).toBeLessThanOrEqual(height - 9.99);
    }
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) {
        expect(Math.abs(a.x - b.x) >= 60 || Math.abs(a.y - b.y) >= 30).toBe(true);
      }
    }
  });

  it("has the same shape every time it is drawn", () => {
    expect([...mindmapLayout(map).nodes]).toEqual([...mindmapLayout(map).nodes]);
  });

  it("can be a single node", () => {
    expect(mindmapLayout(graph(["root"], [], []))).toMatchObject({ width: 60, height: 30 });
  });
});
