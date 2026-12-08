// Site-grouped overview of all open issue points added by site teams for quick admin scanning.
import { btn, el } from "./dom";
import { noData } from "./forms-common";
import { isCheckedToday } from "./issue-cards";
import type { SiteIssueList, SiteIssueRow } from "./site-issues-schema";
import { plural, shortDay } from "./ui-format";

interface SiteGroup {
  readonly siteName: string;
  readonly rows: SiteIssueRow[];
  readonly highCount: number;
  readonly todayCount: number;
}

function shortActor(email: string | undefined): string {
  if (!email) return "-";
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at) : email;
}

function formatIstShortTime(isoUtc: string): string {
  const dt = new Date(isoUtc);
  if (Number.isNaN(dt.getTime())) return isoUtc;
  try {
    return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", timeStyle: "short" }).format(dt);
  } catch {
    return isoUtc;
  }
}

function ageTone(days: number): string {
  if (days >= 30) return "urgent";
  if (days >= 14) return "warn";
  return "ok";
}

function groupOpenBySite(rows: readonly SiteIssueRow[], asOn: string): SiteGroup[] {
  const buckets = new Map<string, { siteName: string; rows: SiteIssueRow[]; highCount: number; todayCount: number }>();
  for (const r of rows) {
    if (r.resolved !== 0) continue;
    const display = r.site_name.trim();
    const key = display.toLowerCase();
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = { siteName: display, rows: [], highCount: 0, todayCount: 0 };
      buckets.set(key, bucket);
    }
    bucket.rows.push(r);
    if (r.criticality === "High") bucket.highCount += 1;
    if (isCheckedToday(r, asOn)) bucket.todayCount += 1;
  }
  return [...buckets.values()].sort(
    (a, b) =>
      Number(b.todayCount > 0) - Number(a.todayCount > 0) ||
      b.highCount - a.highCount ||
      b.rows.length - a.rows.length ||
      a.siteName.localeCompare(b.siteName),
  );
}

function renderPointTags(row: SiteIssueRow, asOn: string): HTMLElement {
  const prio = row.criticality || "Open";
  const held = row.client_hold === 1;
  const tags: HTMLElement[] = [
    el("span", { class: "tag", "data-tone": prio.toLowerCase() }, [prio === "Open" ? "Open" : `${prio} priority`]),
    el("span", { class: "tag", "data-tone": `age-${ageTone(row.aging_days)}` }, [`${row.aging_days} days`]),
  ];
  if (isCheckedToday(row, asOn)) {
    tags.push(el("span", { class: "tag", "data-tone": "checked" }, ["Checked today"]));
  }
  tags.push(el("span", { class: "tag", "data-tone": held ? "held" : "queued" }, [held ? "Held" : "In brief"]));
  return el("div", { class: "issue-tags" }, tags);
}

function renderPointItem(row: SiteIssueRow, asOn: string): HTMLElement {
  const kids: HTMLElement[] = [
    renderPointTags(row, asOn),
    el("p", { class: "overview-point-title" }, [row.issue]),
  ];
  if (row.impact.trim() !== "") {
    kids.push(el("p", { class: "overview-point-detail" }, [el("span", { class: "k" }, ["Impact: "]), row.impact]));
  }
  if (row.current_status.trim() !== "") {
    kids.push(el("p", { class: "overview-point-detail" }, [el("span", { class: "k" }, ["Latest status: "]), row.current_status]));
  }
  const resp = row.responsibility.trim() || "Not set";
  const footer = `Responsibility: ${resp} · Since ${shortDay(row.opened_on, asOn)} · By ${shortActor(row.entered_by)} (${formatIstShortTime(row.entered_utc)})`;
  kids.push(el("p", { class: "overview-point-meta" }, [footer]));
  return el("li", { class: "overview-point-item", "data-overview-entry": row.entry_id }, kids);
}

function renderSiteGroup(group: SiteGroup, asOn: string, onPickSite: (site: string) => void): HTMLElement {
  const summary = group.todayCount > 0 ? `${plural(group.rows.length, "open issue")}, ${group.todayCount} updated today` : plural(group.rows.length, "open issue");
  return el("div", { class: "overview-site-group", "data-overview-site": group.siteName }, [
    el("div", { class: "overview-site-head" }, [
      el("div", { class: "overview-site-title" }, [
        el("span", { class: "site-pill" }, [group.siteName]),
        el("span", { class: "overview-site-summary" }, [summary]),
      ]),
      btn("btn btn-ghost btn-compact", ["Manage in Issues"], () => onPickSite(group.siteName), { "data-action": "overview-manage-site" }),
    ]),
    el("ul", { class: "overview-point-list" }, group.rows.map((r) => renderPointItem(r, asOn))),
  ]);
}

export function overviewIssuesPanel(
  list: SiteIssueList,
  onPickSite: (site: string) => void,
  onShowAll: () => void,
): HTMLElement {
  const open = list.rows.filter((r) => r.resolved === 0);
  if (open.length === 0) {
    return el("section", { class: "overview-issues", "data-card": "overview-issues" }, [
      el("div", { class: "section-head" }, [el("h3", {}, ["Open site issues"])]),
      noData("No open issues added by site teams yet."),
    ]);
  }
  const groups = groupOpenBySite(open, list.as_on);
  return el("section", { class: "overview-issues", "data-card": "overview-issues" }, [
    el("div", { class: "section-head" }, [
      el("div", { class: "overview-issues-title" }, [
        el("h3", {}, ["Points added by site teams"]),
        el("span", { class: "section-count-pill" }, [`${open.length} open`]),
      ]),
      btn("btn btn-ghost btn-compact", ["Open Issues tab"], onShowAll, { "data-action": "overview-open-issues" }),
    ]),
    ...groups.map((g) => renderSiteGroup(g, list.as_on, onPickSite)),
  ]);
}
