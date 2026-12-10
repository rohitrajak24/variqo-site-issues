// Admin Overview: the day's check-in drawn as a route line of site stations along a road.
// Plain DOM, no chart library (strict CSP).
import type { AutomationState } from "./client";
import { btn, el } from "./dom";
import { isCheckedToday } from "./issue-cards";
import type { SiteIssueList, SiteIssueRow } from "./site-issues-schema";
import { AGED_DAYS, byUrgency } from "./triage";
import { plural } from "./ui-format";

type StationState = "checked" | "partial" | "waiting";

interface Station {
  readonly name: string;
  readonly open: number;
  readonly high: number;
  readonly blank: number;
  readonly state: StationState;
}

const STATE_RANK: Readonly<Record<StationState, number>> = { checked: 0, partial: 1, waiting: 2 };

function stationsFrom(list: SiteIssueList, automation: AutomationState | null): Station[] {
  let stations: Station[];
  if (automation !== null) {
    stations = automation.compliance.sites.map((s) => {
      const blank = s.incomplete_count ?? 0;
      return { name: s.site_name, open: s.open_count, high: s.high_count, blank, state: s.updated_today ? (blank > 0 ? "partial" : "checked") : "waiting" };
    });
  } else {
    const open = list.rows.filter((r) => r.resolved === 0);
    const names = [...new Set(open.map((r) => r.site_name))];
    stations = names.map((name) => {
      const rows = open.filter((r) => r.site_name === name);
      const checked = rows.some((r) => isCheckedToday(r, list.as_on));
      return { name, open: rows.length, high: rows.filter((r) => r.criticality === "High").length, blank: 0, state: checked ? "checked" : "waiting" };
    });
  }
  return stations.sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || b.high - a.high || b.open - a.open || a.name.localeCompare(b.name));
}

function stationTone(s: Station): string {
  if (s.open === 0) return "clear";
  return s.high > 0 ? "high" : "open";
}

function stationStateText(s: Station): string {
  if (s.state === "checked") return "Checked in";
  if (s.state === "partial") return `${plural(s.blank, "blank")} to fill`;
  return "Waiting";
}

function stationNode(s: Station, i: number, onPick: (site: string) => void): HTMLElement {
  const size = 30 + Math.min(s.open, 16);
  const dot = el("span", { class: "station-dot", "data-tone": stationTone(s), "aria-hidden": "true" }, [String(s.open)]);
  dot.style.setProperty("--size", `${size}px`);
  const meta = s.open === 0 ? "No open issues" : s.high > 0 ? `${s.open} open, ${s.high} high` : `${s.open} open`;
  const node = btn(
    "station",
    [
      el("span", { class: "station-stop" }, [dot]),
      el("span", { class: "station-name" }, [s.name]),
      el("span", { class: "station-state" }, [stationStateText(s)]),
      el("span", { class: "station-meta" }, [meta]),
    ],
    () => onPick(s.name),
    { "data-compliance-site": s.name, "data-state": s.state, "aria-label": `${s.name}: ${stationStateText(s)}, ${meta}` },
  );
  node.style.setProperty("--i", String(i));
  return el("li", {}, [node]);
}

function routeLead(stations: readonly Station[], briefTime: string): { readonly lead: string; readonly sub: string } {
  const done = stations.filter((s) => s.state !== "waiting").length;
  const waiting = stations.length - done;
  if (stations.length === 0) return { lead: "No sites are reporting yet", sub: "Sites appear here once a site team logs its first issue." };
  const lead = waiting === 0 ? "Every site has checked in today" : `${done} of ${plural(stations.length, "site")} checked in today`;
  const sub = waiting === 0 ? "The client brief has everything it needs." : `${plural(waiting, "site")} still to check in${briefTime !== "" ? ` before the ${briefTime} client brief` : ""}.`;
  return { lead, sub };
}

/** The route card: headline, tappable totals, and one station per site along a line. */
export function routeCard(list: SiteIssueList, automation: AutomationState | null, totals: HTMLElement | null, onPickSite: (site: string) => void): HTMLElement {
  const stations = stationsFrom(list, automation);
  const done = stations.filter((s) => s.state !== "waiting").length;
  const { lead, sub } = routeLead(stations, (automation?.schedule.daily_client_brief_ist ?? "").replace(/\s*\(.*\)\s*$/, "").replace(/\s*IST$/i, ""));
  const route = el("ol", { class: "route", "aria-label": "Site check-in, in order" }, stations.map((s, i) => stationNode(s, i, onPickSite)));
  route.style.setProperty("--n", String(Math.max(stations.length, 1)));
  route.style.setProperty("--done", String(done));
  return el("section", { class: "route-card", "data-card": "overview-hero" }, [
    el("div", { class: "route-head" }, [
      el("div", { class: "route-title" }, [
        el("div", { class: "route-title-top" }, [
          el("h2", { class: "route-lead" }, [lead]),
          el("span", { class: "wa-sync-pill" }, ["WhatsApp synced"]),
        ]),
        el("p", { class: "route-sub" }, [sub]),
      ]),
      ...(totals !== null ? [totals] : []),
    ]),
    el("div", { class: "route-scroll" }, [route]),
  ]);
}

function cruxMetaBadge(row: SiteIssueRow): HTMLElement {
  const tags: HTMLElement[] = [el("span", { class: "site-pill" }, [row.site_name])];
  if (row.criticality !== "") {
    tags.push(el("span", { class: "tag", "data-tone": row.criticality.toLowerCase() }, [row.criticality]));
  }
  if (row.opened_on.trim() !== "") {
    tags.push(el("span", { class: "tag", "data-tone": row.aging_days >= AGED_DAYS ? "age-urgent" : "age-ok" }, [`${row.aging_days}d`]));
  }
  return el("div", { class: "crux-eyebrow" }, tags);
}

function cruxItemNode(row: SiteIssueRow, onOpenIssue: (r: SiteIssueRow) => void): HTMLElement {
  const bodyKids: HTMLElement[] = [cruxMetaBadge(row), el("h4", { class: "crux-issue" }, [row.issue])];
  if (row.action_required !== "") {
    bodyKids.push(el("p", { class: "crux-action" }, [el("span", { class: "crux-k" }, ["Action"]), row.action_required]));
  } else if (row.current_status !== "") {
    bodyKids.push(el("p", { class: "crux-status" }, [el("span", { class: "crux-k" }, ["Status"]), row.current_status]));
  }
  return el("article", { class: "crux-item", "data-spotlight-entry": row.entry_id, "data-criticality": row.criticality || "Open" }, [
    el("div", { class: "crux-main" }, bodyKids),
    btn("btn btn-ghost btn-compact crux-open-btn", ["Open"], () => onOpenIssue(row), {
      "data-action": "spotlight-open",
      "aria-label": `Open ${row.site_name}: ${row.issue}`,
    }),
  ]);
}

/** Immediate crux card on Admin Overview highlighting top urgent issues & next actions. */
export function cruxSpotlightCard(
  list: SiteIssueList,
  onOpenIssue: (row: SiteIssueRow) => void,
  onLogIssue: () => void,
): HTMLElement {
  const open = list.rows.filter((r) => r.resolved === 0).sort(byUrgency);
  const top = open.slice(0, 4);
  const highCount = open.filter((r) => r.criticality === "High").length;
  const meta = open.length === 0 ? "All clear" : `${highCount > 0 ? `${plural(highCount, "high")} · ` : ""}${plural(open.length, "open")}`;
  const body =
    top.length === 0
      ? el("p", { class: "crux-clear" }, ["All sites are clear today. Log a blocker anytime if needed."])
      : el("div", { class: "crux-grid" }, top.map((r) => cruxItemNode(r, onOpenIssue)));
  return el("section", { class: "crux-spotlight", "data-card": "crux-spotlight" }, [
    el("header", { class: "crux-head" }, [
      el("div", { class: "crux-head-copy" }, [
        el("h3", {}, ["Needs attention now"]),
        el("span", { class: "crux-count" }, [meta]),
      ]),
      btn("btn btn-main btn-compact", ["+ Log issue"], onLogIssue, { "data-action": "spotlight-new" }),
    ]),
    body,
  ]);
}
