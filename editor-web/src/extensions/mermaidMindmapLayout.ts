import type { LayoutEngine, LayoutGraph, LayoutModel, LayoutModelEdge } from "@mermaid-js/core/layout";
import cytoscape from "cytoscape";
import coseBilkent from "cytoscape-cose-bilkent";

cytoscape.use(coseBilkent);

/**
 * Spreads a mindmap around its root, as Mermaid 11 did. The built-in engine puts
 * all branches to the left and right, which is too wide for a note.
 */
export const mindmapLayout: LayoutEngine = (graph): LayoutModel => {
  const cy = cytoscape({
    headless: true,
    elements: [
      ...graph.nodes.map(({ id }) => ({ group: "nodes" as const, data: { id } })),
      ...graph.edges.map(({ id, source, target }) => ({ group: "edges" as const, data: { id, source, target } })),
    ],
  });
  try {
    const sizes = new Map(graph.nodes.map((node) => [node.id, node]));
    cy.nodes().forEach((node) => {
      const { width, height } = sizes.get(node.id())!;
      // A headless graph has no styles to take the size from.
      node.layoutDimensions = () => ({ w: width, h: height });
    });
    // `animate: false` places the nodes before `run` returns.
    cy.layout({ name: "cose-bilkent", quality: "proof", animate: false } as cytoscape.LayoutOptions).run();

    const centers = new Map(cy.nodes().map((node) => [node.id(), { ...node.position() }]));
    return placedAt(graph, centers);
  } finally {
    cy.destroy();
  }
};

/** Moves the drawing to its top left corner, and joins the nodes by straight lines. */
function placedAt(graph: LayoutGraph, centers: Map<string, { x: number; y: number }>): LayoutModel {
  const padding = graph.diagramPadding ?? 0;
  const at = (id: string) => centers.get(id) ?? { x: 0, y: 0 };
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { id, width, height } of graph.nodes) {
    const { x, y } = at(id);
    left = Math.min(left, x - width / 2);
    right = Math.max(right, x + width / 2);
    top = Math.min(top, y - height / 2);
    bottom = Math.max(bottom, y + height / 2);
  }
  if (graph.nodes.length === 0) [left, top, right, bottom] = [0, 0, 0, 0];
  const moved = (id: string) => ({ x: at(id).x - left + padding, y: at(id).y - top + padding });

  return {
    width: right - left + 2 * padding,
    height: bottom - top + 2 * padding,
    nodes: new Map(graph.nodes.map(({ id, width, height }) => [id, { ...moved(id), width, height }])),
    // The nodes are drawn over the lines, so a line may run from center to center.
    edges: new Map(
      graph.edges.map((edge): [string, LayoutModelEdge] => [
        edge.id,
        {
          points: [
            { ...moved(edge.source), axis: "v" },
            { ...moved(edge.target), axis: "v" },
          ],
          ports: { source: "bottom", target: "top" },
          curve: "linear",
        },
      ]),
    ),
    groups: new Map(),
    direction: graph.direction,
  };
}
