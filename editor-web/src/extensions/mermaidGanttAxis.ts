import type { ExtensionPlugin } from "@mermaid-js/core";

/** The part of Mermaid's gantt layout that is used here. */
interface Tick {
  readonly x: number;
  readonly label: string;
  readonly width: number;
}
interface Axis {
  readonly ticks: readonly Tick[];
}
interface GanttLayout {
  readonly bottomAxis: Axis;
  readonly topAxis?: Axis;
}

/** The space to leave between two dates where others go. Dates that merely fit stay as they are. */
const GAP = 4;

function median(values: number[]): number {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

/**
 * Takes the text off ticks until no two dates overlap: keeps every second one, every
 * third one, and so on. Ticks are not all equally far apart, as after the end of a
 * month, so a date that is still too close to the one before it goes as well.
 */
export function withoutOverlaps<T extends Tick>(ticks: readonly T[]): T[] {
  const overlaps = (tick: Tick, i: number) => i > 0 && tick.x - ticks[i - 1].x < (tick.width + ticks[i - 1].width) / 2;
  if (!ticks.some(overlaps)) return [...ticks];
  const distance = median(ticks.slice(1).map((tick, i) => Math.abs(tick.x - ticks[i].x)));
  const width = Math.max(...ticks.map((tick) => tick.width));
  // Ticks can share a pixel when a chart has very many of them.
  const step = distance >= width ? 1 : Math.ceil((width + GAP) / Math.max(distance, 1));
  let end = -Infinity;
  return ticks.map((tick, i) => {
    const start = tick.x - tick.width / 2;
    if (i % step !== 0 || start < end) return { ...tick, label: "", width: 0 };
    end = start + tick.width;
    return tick;
  });
}

/**
 * Leaves out dates of a gantt chart that would overlap. Mermaid draws about ten
 * ticks however narrow the chart is. The line of every tick stays, so the chart
 * keeps the interval and the date format it asks for.
 */
export const readableGanttAxis: ExtensionPlugin = {
  kind: "extension",
  id: "chirami-readable-gantt-axis",
  postLayout(laidOut) {
    if (laidOut.kind !== "custom" || laidOut.diagram !== "gantt") return laidOut;
    const layout = laidOut.layout as GanttLayout;
    const readable = (axis: Axis): Axis => ({ ...axis, ticks: withoutOverlaps(axis.ticks) });
    return {
      ...laidOut,
      layout: {
        ...layout,
        bottomAxis: readable(layout.bottomAxis),
        ...(layout.topAxis && { topAxis: readable(layout.topAxis) }),
      },
    };
  },
};
