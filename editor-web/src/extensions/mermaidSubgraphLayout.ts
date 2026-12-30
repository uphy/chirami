import { layered } from "@mermaid-js/core/layout";
import type { Dir, LayoutEngine, LayoutGraph } from "@mermaid-js/core/layout";

// Mermaid 13 turns subgraphs differently from Mermaid 11, and has no setting for
// the old way. The engine here brings it back, so that charts in existing notes
// keep their shape. A `layout` in the diagram's own config wins.

/**
 * The direction of every subgraph, the way Mermaid 11 chose it: a subgraph that
 * names none, and that no edge crosses, runs across the direction around it.
 */
export function subgraphDirections(graph: LayoutGraph): Map<string, Dir> {
  const parentOf = new Map<string, string | undefined>();
  for (const item of [...graph.nodes, ...graph.groups]) parentOf.set(item.id, item.parent);

  const enclosing = (id: string): Set<string> => {
    const found = new Set<string>();
    for (let p = parentOf.get(id); p !== undefined && !found.has(p); p = parentOf.get(p)) found.add(p);
    return found;
  };

  const crossed = new Set<string>();
  for (const { source, target } of graph.edges) {
    const a = enclosing(source);
    const b = enclosing(target);
    // An edge that ends on the subgraph itself does not cross its border.
    for (const id of a) if (!b.has(id) && id !== target) crossed.add(id);
    for (const id of b) if (!a.has(id) && id !== source) crossed.add(id);
  }

  const groups = new Map(graph.groups.map((group) => [group.id, group]));
  const directions = new Map<string, Dir>();
  const resolve = (id: string | undefined, seen: Set<string>): Dir => {
    const group = id === undefined ? undefined : groups.get(id);
    if (!group || seen.has(group.id)) return graph.direction;
    const known = directions.get(group.id);
    if (known) return known;
    const around = resolve(group.parent, new Set(seen).add(group.id));
    const own = crossed.has(group.id) ? around : (group.direction ?? (around === "TB" ? "LR" : "TB"));
    directions.set(group.id, own);
    return own;
  };
  for (const group of graph.groups) resolve(group.id, new Set());
  return directions;
}

/** Mermaid's own engine, with the subgraphs turned as Mermaid 11 turned them. */
export const subgraphLayout: LayoutEngine = (graph, ctx) => {
  if (graph.groups.length === 0) return layered(graph, ctx);
  const directions = subgraphDirections(graph);
  return layered(
    { ...graph, groups: graph.groups.map((group) => ({ ...group, direction: directions.get(group.id) })) },
    ctx,
  );
};
