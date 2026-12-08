// @vitest-environment happy-dom
// Role-based redesign: site-team check-in grouping, owner pre-fill, admin Overview -> Issues switching.
import { beforeEach, describe, expect, it } from "vitest";
import { createSiteIssuesApi } from "../src/client";
import { isCheckedToday, siteIssuesCard } from "../src/forms-site-issues";
import { mountSiteIssuesApp } from "../src/main";
import type { SiteIssueList, SiteIssueRow } from "../src/site-issues-schema";
import { istDayOf, longDay, shortDay } from "../src/ui-format";
import { ageBuckets, priorityDonut, prioritySlices } from "../src/overview-charts";

const BASE: SiteIssueRow = {
  entry_id: "E_OLD",
  issue_key: "IK_OLD",
  site_name: "SLB",
  issue: "Pier P14 drawing revision awaited",
  timeline: "2026-11-22",
  responsibility: "A. Sharma",
  opened_on: "2026-11-22",
  criticality: "High",
  impact: "Pier cap crew idle",
  current_status: "Consultant promised by 5 pm",
  ceo_name: "Mr. Pawan Saluja",
  gm_planning: "Mr. Rakesh More",
  resolved: 0,
  supersedes: null,
  entered_by: "slb@variqo.in",
  entered_utc: "2026-12-05T04:00:00Z",
  aging_days: 16,
};

// 2026-12-07T20:00Z is 8 Dec 01:30 IST, so it counts as checked on 2026-12-08.
const CHECKED: SiteIssueRow = { ...BASE, entry_id: "E_NEW", issue_key: "IK_NEW", issue: "Bitumen tanker delay", entered_utc: "2026-12-07T20:00:00Z", criticality: "Medium" };
const LIST: SiteIssueList = { as_on: "2026-12-08", site_filter: null, rows: [BASE, CHECKED] };

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

let root: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById("root") as HTMLElement;
});

describe("redesigned issues workspace", () => {
  it("formats days and uses the IST calendar day for check-in", () => {
    expect(shortDay("2026-11-22", "2026-12-08")).toBe("22 Nov");
    expect(shortDay("2025-11-22", "2026-12-08")).toBe("22 Nov 2025");
    expect(longDay("2026-12-08")).toBe("Tue 8 Dec");
    expect(istDayOf("2026-12-07T20:00:00Z")).toBe("2026-12-08");
    expect(isCheckedToday(CHECKED, "2026-12-08")).toBe(true);
    expect(isCheckedToday(BASE, "2026-12-08")).toBe(false);
  });

  it("groups a site team's issues into To check and Checked today with a lane bar", () => {
    const card = siteIssuesCard(LIST, true, { save: async () => BASE, reload: () => {} }, ["SLB"]);
    expect(card.querySelector("[data-checkin]")?.textContent).toContain("1 of 2 open issues checked today");
    expect(card.querySelector('.lane[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("1");
    expect(card.querySelector('[data-group="todo"] [data-entry="E_OLD"]')).not.toBeNull();
    expect(card.querySelector('[data-group="checked"] [data-entry="E_NEW"]')).not.toBeNull();
    expect(card.querySelector("[data-kpi]")).toBeNull();
  });

  it("pre-fills the owner from the site's latest issue when logging a new one", () => {
    const card = siteIssuesCard(LIST, true, { save: async () => BASE, reload: () => {} }, ["SLB"]);
    (card.querySelector('button[data-action="open-composer"]') as HTMLButtonElement).click();
    const owner = card.querySelector('input[name="responsibility"]') as HTMLInputElement;
    expect(owner.value).toBe("A. Sharma");
    owner.value = "R. Verma";
    owner.dispatchEvent(new Event("input"));
    const site = card.querySelector('input[name="site_name"]') as HTMLInputElement;
    site.value = "SLB";
    site.dispatchEvent(new Event("input"));
    expect(owner.value).toBe("R. Verma");
  });

  it("opens admins on Overview and jumps to Issues when a number is tapped", async () => {
    const api = createSiteIssuesApi(async (url) => {
      if (url.endsWith("/auth/me")) return json({ authenticated: true, auth_mode: "access", member: { email: "ed@variqo.in", name: "Ed Admin", role: "admin", allowed_sites: null } });
      if (url.endsWith("/admin/members") || url.endsWith("/admin/audit")) return json({ rows: [] });
      if (url.endsWith("/admin/whatsapp/routes")) return json({ transport: "queue", channels: [], recent_events: [] });
      return json(LIST);
    });
    await mountSiteIssuesApp(root, api);
    const overview = root.querySelector('[data-panel="overview"]') as HTMLElement;
    const issues = root.querySelector('[data-panel="issues"]') as HTMLElement;
    expect(overview.hidden).toBe(false);
    expect(issues.hidden).toBe(true);
    expect(overview.querySelector('[data-card="overview-hero"]')?.textContent).toContain("2 issues open");
    expect(overview.querySelector("[data-kpi-strip]")).not.toBeNull();
    (overview.querySelector('button[data-kpi="high"]') as HTMLButtonElement).click();
    expect(issues.hidden).toBe(false);
    expect(overview.hidden).toBe(true);
    expect(issues.querySelectorAll("[data-entry]").length).toBe(1);
    const note = issues.querySelector(".filter-note") as HTMLElement;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toContain("Showing High priority");
    (note.querySelector('button[data-action="clear-filters"]') as HTMLButtonElement).click();
    expect(issues.querySelectorAll("[data-entry]").length).toBe(2);
    expect(note.hidden).toBe(true);
    expect(root.querySelector('button[data-mnav="issues"]')?.classList.contains("is-active")).toBe(true);
    (root.querySelector('button[data-mode-tab="admin"]') as HTMLButtonElement).click();
    expect((root.querySelector('[data-panel="admin"]') as HTMLElement).hidden).toBe(false);
  });
  it("labels the follow-up person as Responsibility and counts the overview charts", () => {
    const card = siteIssuesCard(LIST, true, { save: async () => BASE, reload: () => {} }, ["SLB"]);
    const terms = [...card.querySelectorAll('[data-entry="E_OLD"] dt')].map((n) => n.textContent);
    expect(terms).toContain("Responsibility");
    expect(terms).not.toContain("Owner");
    expect(prioritySlices(LIST.rows).map((s) => s.count)).toEqual([1, 1, 0]);
    const age = ageBuckets([...LIST.rows, { ...BASE, entry_id: "E_FRESH", aging_days: 0 }, { ...BASE, entry_id: "E_DONE", aging_days: 3, resolved: 1 }]);
    expect(age.map((b) => b.count)).toEqual([1, 0, 2, 0, 0]);
    const donut = priorityDonut(LIST.rows);
    expect(donut.querySelector(".donut-centre strong")?.textContent).toBe("2");
    expect(donut.querySelectorAll(".donut-seg").length).toBe(2);
  });
});
