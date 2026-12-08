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

  it("shows site-team added points on Overview and resets stale CEO filters on site drill-down", async () => {
    const ujjain1: SiteIssueRow = {
      ...BASE,
      entry_id: "U_1",
      issue_key: "IK_U1",
      site_name: "MP Ujjain",
      issue: "Pond Ash Approval Pending",
      responsibility: "Mr. Ramakant Sagar",
      impact: "Schedule delay",
      current_status: "Awaiting approval",
      ceo_name: "Mr. A. Saravanan",
      entered_by: "gopesh.kapoor@variqo.in",
      entered_utc: "2026-12-08T09:20:51Z",
    };
    const ujjain2: SiteIssueRow = {
      ...ujjain1,
      entry_id: "U_2",
      issue_key: "IK_U2",
      issue: "WMM & HM Plant Setup Pending",
      criticality: "Medium",
      entered_utc: "2026-12-08T10:12:05Z",
    };
    const slbOld: SiteIssueRow = { ...BASE, entry_id: "S_OLD", site_name: "SLB", entered_utc: "2026-12-05T04:00:00Z" };
    const list: SiteIssueList = { as_on: "2026-12-08", site_filter: null, rows: [slbOld, ujjain1, ujjain2] };

    const api = createSiteIssuesApi(async (url) => {
      if (url.endsWith("/auth/me")) return json({ authenticated: true, auth_mode: "access", member: { email: "ed@variqo.in", name: "Ed Admin", role: "admin", allowed_sites: null } });
      if (url.endsWith("/admin/members") || url.endsWith("/admin/audit")) return json({ rows: [] });
      if (url.endsWith("/admin/whatsapp/routes")) return json({ transport: "queue", channels: [], recent_events: [] });
      if (url.endsWith("/admin/automation")) {
        return json({
          schedule: { site_nudge_ist: "09:00", leadership_digest_ist: "09:30", daily_client_brief_ist: "10:00" },
          compliance: {
            as_on: "2026-12-08",
            total_sites: 2,
            updated_today_count: 1,
            pending_today_count: 1,
            total_open: 3,
            total_high: 2,
            total_aged_14: 3,
            total_stale: 0,
            sites: [
              { site_name: "MP Ujjain", open_count: 2, high_count: 1, aged_14_count: 2, stale_count: 0, updated_today: true, site_team_emails: [] },
              { site_name: "SLB", open_count: 1, high_count: 1, aged_14_count: 1, stale_count: 0, updated_today: false, site_team_emails: [] },
            ],
          },
          recent_runs: [],
          recent_dispatches: [],
        });
      }
      return json(list);
    });

    await mountSiteIssuesApp(root, api);
    const overview = root.querySelector('[data-panel="overview"]') as HTMLElement;
    const issues = root.querySelector('[data-panel="issues"]') as HTMLElement;
    const pointsCard = overview.querySelector('[data-card="overview-issues"]') as HTMLElement;
    expect(pointsCard).not.toBeNull();
    expect(pointsCard.textContent).toContain("Pond Ash Approval Pending");
    expect(pointsCard.textContent).toContain("WMM & HM Plant Setup Pending");
    expect(pointsCard.textContent).toContain("Schedule delay");
    expect(pointsCard.textContent).toContain("Awaiting approval");
    expect(pointsCard.textContent).toContain("Mr. Ramakant Sagar");
    expect(pointsCard.textContent).toContain("gopesh.kapoor");

    const siteGroups = [...pointsCard.querySelectorAll("[data-overview-site]")].map((n) => n.getAttribute("data-overview-site"));
    expect(siteGroups).toEqual(["MP Ujjain", "SLB"]);

    // Select a CEO scope (Veerendra Singh has 0 issues here), then switch back and click MP Ujjain chip.
    (overview.querySelector('button[data-ceo-queue="ceo_veerendra_singh"]') as HTMLButtonElement).click();
    expect(issues.hidden).toBe(false);
    expect(issues.querySelectorAll("[data-entry]").length).toBe(0);

    (root.querySelector('button[data-mode-tab="overview"]') as HTMLButtonElement).click();
    (overview.querySelector('button[data-compliance-site="MP Ujjain"]') as HTMLButtonElement).click();
    expect(issues.hidden).toBe(false);
    expect(issues.querySelectorAll("[data-entry]").length).toBe(2);
    expect(issues.textContent).not.toContain("No issues match");

    // Also verify clicking "Manage in Issues" from the overview site group filters to that site.
    (root.querySelector('button[data-mode-tab="overview"]') as HTMLButtonElement).click();
    (pointsCard.querySelector('[data-overview-site="SLB"] button[data-action="overview-manage-site"]') as HTMLButtonElement).click();
    expect(issues.hidden).toBe(false);
    expect(issues.querySelectorAll("[data-entry]").length).toBe(1);
    expect((issues.querySelector('select[name="site_filter"]') as HTMLSelectElement).value).toBe("SLB");
  });
});
