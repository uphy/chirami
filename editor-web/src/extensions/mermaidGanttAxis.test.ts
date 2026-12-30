import { describe, expect, it } from "vitest";
import { withoutOverlaps } from "./mermaidGanttAxis";
import { drawDiagram } from "./mermaidRenderer";

const theme = {
  isDark: false,
  bg: "#fff5b8",
  text: "#302c17",
  accent: "#8c5e1a",
  muted: "#73611a",
  surface: "#f1e6b1",
  surfaceStrong: "#e2d7a5",
  fontFamily: "sans-serif",
};

let count = 0;
/** The ticks of a chart that lasts so many days, as drawn. */
async function ticks(days: number, width: number, settings = "") {
  const code = `gantt\n dateFormat YYYY-MM-DD\n${settings} section S\n Task :a, 2026-01-04, ${days}d`;
  const { svg } = await drawDiagram(`gantt-${count++}`, code, theme, width);
  const all = Array.from(svg.matchAll(/<g class="tick"[^>]*><line x1="([\d.]+)"[^>]*\/><text[^>]*?(?:\/>|>([^<]*)<\/text>)/g));
  return all.map(([, x, label]) => ({ x: Number(x), label: label ?? "" }));
}

/** The narrowest a character of a date can be, at 10px. */
const CHARACTER = 5;

function expectReadable(drawn: { x: number; label: string }[]) {
  const dates = drawn.filter(({ label }) => label);
  expect(dates.length).toBeGreaterThan(1);
  for (const [i, { x, label }] of dates.slice(1).entries()) {
    expect(x - dates[i].x).toBeGreaterThan(label.length * CHARACTER);
  }
}

describe("dates of a gantt chart", () => {
  it.each([3, 11, 35, 120, 365].flatMap((days) => [300, 340, 600, 900].map((width) => [days, width])))(
    "do not overlap: %i days, %ipx",
    async (days, width) => {
      expectReadable(await ticks(days, width));
    },
  );

  it("keep the line of each tick, the interval, and the format that a chart names", async () => {
    const drawn = await ticks(11, 340, " tickInterval 1day\n axisFormat %m/%d\n");
    expect(drawn).toHaveLength(12);
    expectReadable(drawn);
    // The date is that of its line: the day after the start for the second one, and so on.
    for (const [i, { label }] of drawn.entries()) expect(["", `01/${String(4 + i).padStart(2, "0")}`]).toContain(label);
  });

  it("are all there when they fit", async () => {
    expect((await ticks(11, 900)).every(({ label }) => label)).toBe(true);
    expect((await ticks(35, 340, " tickInterval 1week\n axisFormat %m/%d\n")).every(({ label }) => label)).toBe(true);
  });

  it("are also thinned out at the top", async () => {
    const drawn = await ticks(11, 340, " topAxis\n");
    expect(drawn).toHaveLength(24);
    expectReadable(drawn.slice(0, 12));
    expectReadable(drawn.slice(12));
  });
});

describe("withoutOverlaps", () => {
  const at = (...xs: number[]) => xs.map((x) => ({ x, label: String(x), width: 20 }));
  const shown = (...xs: number[]) => withoutOverlaps(at(...xs)).flatMap(({ label }) => (label ? [Number(label)] : []));

  it("keeps dates that touch but do not overlap", () => {
    expect(shown(0, 20, 40, 60)).toEqual([0, 20, 40, 60]);
  });

  it("keeps dates of unequal width that do not overlap", () => {
    // The wide ones have narrow ones next to them, as Wednesday has.
    const ticks = [0, 25, 50, 75].map((x, i) => ({ x, label: String(x), width: i % 2 ? 30 : 18 }));
    expect(withoutOverlaps(ticks)).toEqual(ticks);
  });

  it("keeps every second or third date", () => {
    expect(shown(0, 15, 30, 45, 60)).toEqual([0, 30, 60]);
    expect(shown(0, 9, 18, 27, 36, 45, 54)).toEqual([0, 27, 54]);
  });

  it("drops only the date that is too close when the others fit", () => {
    expect(shown(0, 30, 60, 65, 95, 125)).toEqual([0, 30, 60, 95, 125]);
  });

  it("takes any number of ticks, and ticks on one spot", () => {
    expect(shown()).toEqual([]);
    expect(shown(5)).toEqual([5]);
    expect(shown(5, 5, 5)).toEqual([5]);
  });
});
