import { layered } from "@mermaid-js/core/layout";
import type { Dir, LayoutEngine, LayoutGraph } from "@mermaid-js/core/layout";

// Mermaid 13 turns subgraphs differently from Mermaid 11, and has no setting for
// the old way. The engine here brings it back, so that charts in existing notes
// keep their shape.

/**
 * Chooses the direction of every subgraph the way Mermaid 11 did.
 *
 * Mermaid 11 lays out a subgraph on its own if it names a direction or if no edge
 * crosses its border. Without a name, its direction is across the one around it.
 * Any other subgraph goes along with its surroundings.
 */
export function withSubgraphDirections(graph: LayoutGraph): LayoutGraph {
  const groups = new Map(graph.groups.map((group) => [group.id, group]));
  const parentOf = new Map([...graph.nodes, ...graph.groups].map((item) => [item.id, item.parent]));

  /** The subgraphs around an item, from the innermost to the outermost. */
  const around = (id: string): string[] => {
    const found = new Set<string>();
    for (let p = parentOf.get(id); p !== undefined && !found.has(p); p = parentOf.get(p)) found.add(p);
    return [...found];
  };

  const crossed = new Set<string>();
  const edges = graph.edges.map((edge) => {
    const outOfSource = around(edge.source);
    const outOfTarget = around(edge.target);
    // An edge that ends on the subgraph itself does not cross its border.
    const left = outOfSource.filter((id) => !outOfTarget.includes(id) && id !== edge.target);
    const entered = outOfTarget.filter((id) => !outOfSource.includes(id) && id !== edge.source);
    for (const id of [...left, ...entered]) crossed.add(id);
    // The engine ignores the direction of a subgraph that an edge crosses, so the
    // edge ends on the border of a subgraph that names one.
    const named = (id: string) => groups.get(id)?.direction !== undefined;
    return { ...edge, source: left.filter(named).at(-1) ?? edge.source, target: entered.filter(named).at(-1) ?? edge.target };
  });

  const alone = (id: string) => !crossed.has(id) || groups.get(id)?.direction !== undefined;
  const directions = new Map<string, Dir>();
  const directionOf = (id: string): Dir => {
    const known = directions.get(id);
    if (known) return known;
    directions.set(id, graph.direction); // Ends the search if subgraphs contain each other.
    const outer = around(id);
    let direction = groups.get(id)?.direction;
    if (!direction && alone(id)) {
      // Mermaid 11 measures from the outermost subgraph, however deep this one is.
      const outermost = outer.filter(alone).at(-1);
      direction = (outermost ? directionOf(outermost) : graph.direction) === "TB" ? "LR" : "TB";
    }
    direction ??= outer.length > 0 ? directionOf(outer[0]) : graph.direction;
    directions.set(id, direction);
    return direction;
  };

  return {
    ...graph,
    edges,
    groups: graph.groups.map((group) => ({ ...group, direction: directionOf(group.id) })),
  };
}

/** Mermaid's own engine, with the subgraphs turned as Mermaid 11 turned them. */
export const subgraphLayout: LayoutEngine = (graph, ctx) =>
  layered(graph.groups.length > 0 ? withSubgraphDirections(graph) : graph, ctx);
