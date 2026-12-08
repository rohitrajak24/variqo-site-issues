// Overview charts for admins: open issues by priority (donut) and by how long they have been open (bars).
// Plain SVG/HTML, no chart library, so it fits the app's strict CSP. Colours come from CSS tokens.
import { el } from "./dom";
import type { SiteIssueRow } from "./site-issues-schema";

const SVG_NS = "http://www.w3.org/2000/svg";

function svg(tag: string, attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

interface Slice {
  readonly key: string;
  readonly label: string;
  readonly count: number;
}

export function prioritySlices(rows: readonly SiteIssueRow[]): readonly Slice[] {
  const open = rows.filter((r) => r.resolved === 0);
  const high = open.filter((r) => r.criticality === "High").length;
  const medium = open.filter((r) => r.criticality === "Medium").length;
  return [
    { key: "high", label: "High", count: high },
    { key: "medium", label: "Medium", count: medium },
    { key: "unset", label: "Not set", count: open.length - high - medium },
  ];
}

/** Donut of open issues by priority, with the total in the middle and a legend beside it. */
export function priorityDonut(rows: readonly SiteIssueRow[]): HTMLElement {
  const slices = prioritySlices(rows);
  const total = slices.reduce((n, s) => n + s.count, 0);
  // r = 15.915 gives a circumference of 100, so dash lengths are percentages.
  const chart = svg("svg", { viewBox: "0 0 42 42", class: "donut", role: "img", "aria-label": slices.map((s) => `${s.label} ${s.count}`).join(", ") });
  chart.append(svg("circle", { class: "donut-track", cx: "21", cy: "21", r: "15.915" }));
  let start = 0;
  slices.forEach((s, i) => {
    const share = total > 0 ? (s.count / total) * 100 : 0;
    if (share <= 0) return;
    const seg = svg("circle", {
      class: `donut-seg seg-${s.key}`,
      cx: "21",
      cy: "21",
      r: "15.915",
      "stroke-dasharray": `${share} ${100 - share}`,
      "stroke-dashoffset": String(25 - start),
    });
    seg.style.animationDelay = `${i * 120}ms`;
    chart.append(seg);
    start += share;
  });
  const centre = el("div", { class: "donut-centre" }, [el("strong", {}, [String(total)]), el("span", {}, ["open"])]);
  const legend = el(
    "ul",
    { class: "chart-legend" },
    slices.map((s) =>
      el("li", { "data-slice": s.key }, [
        el("span", { class: `legend-dot seg-${s.key}`, "aria-hidden": "true" }),
        el("span", { class: "legend-label" }, [s.label]),
        el("span", { class: "legend-value" }, [String(s.count)]),
        el("span", { class: "legend-pct" }, [`${pct(s.count, total)}%`]),
      ]),
    ),
  );
  return el("section", { class: "chart-card", "data-card": "priority-mix" }, [
    el("h3", { class: "chart-title" }, ["Open issues by priority"]),
    el("div", { class: "donut-wrap" }, [el("div", { class: "donut-box" }, [chart, centre]), legend]),
  ]);
}

const AGE_BUCKETS: ReadonlyArray<{ readonly key: string; readonly label: string; readonly max: number }> = [
  { key: "week", label: "Under a week", max: 7 },
  { key: "fortnight", label: "1 to 2 weeks", max: 14 },
  { key: "month", label: "2 to 4 weeks", max: 30 },
  { key: "quarter", label: "1 to 3 months", max: 90 },
  { key: "old", label: "Over 3 months", max: Number.POSITIVE_INFINITY },
];

export function ageBuckets(rows: readonly SiteIssueRow[]): ReadonlyArray<{ readonly key: string; readonly label: string; readonly count: number }> {
  const open = rows.filter((r) => r.resolved === 0);
  let floor = -1;
  return AGE_BUCKETS.map((b) => {
    const count = open.filter((r) => r.aging_days > floor && r.aging_days <= b.max).length;
    floor = b.max;
    return { key: b.key, label: b.label, count };
  });
}

/** Horizontal bars: how long open issues have been open, coloured from fresh (green) to stale (coral). */
export function ageBars(rows: readonly SiteIssueRow[]): HTMLElement {
  const buckets = ageBuckets(rows);
  const peak = Math.max(1, ...buckets.map((b) => b.count));
  const items = buckets.map((b, i) => {
    const fill = el("span", { class: `bar-fill age-${b.key}` });
    fill.style.width = `${Math.max(b.count > 0 ? 4 : 0, (b.count / peak) * 100)}%`;
    fill.style.animationDelay = `${i * 70}ms`;
    return el("li", { class: "bar-row", "data-age": b.key }, [
      el("span", { class: "bar-label" }, [b.label]),
      el("span", { class: "bar-track" }, [fill]),
      el("span", { class: "bar-value" }, [String(b.count)]),
    ]);
  });
  return el("section", { class: "chart-card", "data-card": "issue-age" }, [
    el("h3", { class: "chart-title" }, ["How long issues have been open"]),
    el("ul", { class: "bar-chart" }, items),
  ]);
}
