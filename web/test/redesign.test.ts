// @vitest-environment happy-dom
// Role-based redesign: site-team check-in grouping, owner pre-fill, admin Overview -> Issues switching.
import { beforeEach, describe, expect, it } from "vitest";
import { createSiteIssuesApi } from "../src/client";
import { isCheckedToday, siteIssuesCard } from "../src/forms-site-issues";
import { mountSiteIssuesApp } from "../src/main";
import type { SiteIssueList, SiteIssueRow } from "../src/site-issues-schema";
import { istDayOf, longDay, shortDay } from "../src/ui-format";
import { attachSheetDrag } from "../src/sheet-gesture";
import { siteLedger, resetLedgerFilters } from "../src/site-ledger";
import { byUrgency } from "../src/triage";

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
  action_required: "Approve drawing by 5 pm",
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
  resetLedgerFilters();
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
    expect(card.querySelector('[data-checkin] button[data-action="open-composer"]')).not.toBeNull();
    expect(card.querySelector(".composer-launcher")).toBeNull();
    const firstCardHtml = card.querySelector('[data-entry="E_OLD"]')?.innerHTML ?? "";
    expect(firstCardHtml.indexOf("issue-action-required")).toBeGreaterThan(-1);
    expect(firstCardHtml.indexOf("issue-action-required")).toBeLessThan(firstCardHtml.indexOf("issue-status"));
  });

  it("shows all issue fields directly on new issue without (optional) labels and hides details only in quick update", () => {
    const card = siteIssuesCard(LIST, true, { save: async () => BASE, reload: () => {} }, ["SLB"]);
    (card.querySelector('button[data-action="open-composer"]') as HTMLButtonElement).click();
    const form = card.querySelector('form[data-form="site-issues"]') as HTMLFormElement;
    expect(form.noValidate).toBe(true);
    expect(card.querySelector('[data-drawer="more-fields"]')).toBeNull();
    expect(card.querySelector(".timeline-expander")).toBeNull();
    expect(form.querySelector(".quick-chips")).toBeNull();
    expect(form.querySelector('datalist#variqo-impact-options')).not.toBeNull();
    expect((form.querySelector('input[name="site_name"]') as HTMLInputElement).classList.contains("site-input-collapsed")).toBe(true);

    const detailsBlock = card.querySelector('[data-section="issue-details"]') as HTMLElement;
    expect(detailsBlock).not.toBeNull();
    expect(detailsBlock.hidden).toBe(false);

    for (const sel of [
      'textarea[name="action_required"]',
      'textarea[name="current_status"]',
      'input[name="impact"]',
      'input[name="responsibility"]',
      'input[name="timeline"]',
      '[data-photo-input="true"]',
    ]) {
      const node = form.querySelector(sel);
      expect(node, `missing ${sel}`).not.toBeNull();
      expect(node?.closest("details"), `${sel} should not be inside a collapsed drawer`).toBeNull();
    }

    expect(form.textContent?.toLowerCase()).not.toContain("(optional)");
    for (const inp of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input[placeholder], textarea[placeholder]")) {
      expect(inp.placeholder.toLowerCase()).not.toContain("(optional)");
    }

    const owner = card.querySelector('input[name="responsibility"]') as HTMLInputElement;
    expect(owner.value).toBe("");
    owner.value = "R. Verma";
    owner.dispatchEvent(new Event("input"));
    const site = card.querySelector('input[name="site_name"]') as HTMLInputElement;
    site.value = "SLB";
    site.dispatchEvent(new Event("input"));
    expect(owner.value).toBe("R. Verma");

    // Quick update hides extra details block to keep 5s focus; Full Edit shows it again
    (card.querySelector('[data-entry="E_OLD"] button[data-action="update-issue"]') as HTMLButtonElement).click();
    expect(detailsBlock.hidden).toBe(true);
    (card.querySelector('[data-entry="E_OLD"] button[data-action="edit-issue"]') as HTMLButtonElement).click();
    expect(detailsBlock.hidden).toBe(false);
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
    const hero = overview.querySelector('[data-card="overview-hero"]') as HTMLElement;
    expect(hero.querySelector("[data-kpi-strip]")).not.toBeNull();
    expect(overview.querySelector('[data-card="crux-spotlight"]')).toBeNull();
    const ledger = overview.querySelector('[data-card="site-ledger"]') as HTMLElement;
    expect(ledger).not.toBeNull();
    expect(ledger.querySelector('.lbadge[data-tone="high"]')?.textContent).toBe("1 high");
    const headTexts = [...ledger.querySelectorAll(".lhead-col")].map((n) => n.textContent);
    expect(headTexts).toContain("Aging");
    expect(headTexts).not.toContain("Open");
    expect(ledger.querySelector('[data-ledger-toggle="aged"]')?.textContent).toContain("Aging 14+ days");
    expect(ledger.querySelector('button[data-ledger-chip="SLB"]')?.getAttribute("data-tone")).toBe("high");
    const firstRowHtml = ledger.querySelector('.lrow[data-entry-row="E_OLD"]')?.innerHTML ?? "";
    expect(firstRowHtml.indexOf("lcol-action")).toBeLessThan(firstRowHtml.indexOf("lcol-status"));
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
    expect(issues.querySelector('.issues-title-row button[data-action="new-issue"]')?.textContent).toBe("+ Log issue");
    expect(issues.querySelector('[data-entry="E_OLD"] .issue-actions-primary')).not.toBeNull();
    expect(issues.querySelector('[data-entry="E_OLD"] .issue-actions-secondary')).not.toBeNull();
    expect(issues.querySelector('[data-entry="E_OLD"] .issue-more-menu .issue-more-popover button[data-action="delete-issue"]')).not.toBeNull();
    expect(issues.querySelector('[data-entry="E_OLD"] .issue-tags-state')?.textContent ?? "").not.toContain("In 10:00 brief");
    (root.querySelector('button[data-mode-tab="overview"]') as HTMLButtonElement).click();
    (ledger.querySelector('button[data-action="ledger-log-issue"]') as HTMLButtonElement).click();
    expect(issues.hidden).toBe(false);
    expect(root.querySelector('button[data-mnav="issues"]')?.classList.contains("is-active")).toBe(true);
    (root.querySelector('button[data-mode-tab="admin"]') as HTMLButtonElement).click();
    expect((root.querySelector('[data-panel="admin"]') as HTMLElement).hidden).toBe(false);
  });
  it("labels the follow-up person as Responsibility and sorts by urgency", () => {
    const card = siteIssuesCard(LIST, true, { save: async () => BASE, reload: () => {} }, ["SLB"]);
    const terms = [...card.querySelectorAll('[data-entry="E_OLD"] dt')].map((n) => n.textContent);
    expect(terms).toContain("Responsibility");
    expect(terms).not.toContain("Owner");
    const sorted = [{ ...BASE, entry_id: "A", criticality: "Medium" as const, aging_days: 90 }, { ...BASE, entry_id: "B", aging_days: 3 }, { ...BASE, entry_id: "C", aging_days: 30 }].sort(byUrgency);
    expect(sorted.map((r) => r.entry_id)).toEqual(["C", "B", "A"]);
  });

  it("shows open issues in the site ledger, filters it from the route line, and resets stale CEO filters", async () => {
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
    const ledger = overview.querySelector('[data-card="site-ledger"]') as HTMLElement;
    const values = [...ledger.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(".lcell")].map((n) => n.value);
    expect(values).toContain("Pond Ash Approval Pending");
    expect(values).toContain("WMM & HM Plant Setup Pending");
    expect(values).toContain("Awaiting approval");
    expect(values).toContain("Approve drawing by 5 pm");
    expect(values).toContain("Mr. Ramakant Sagar");
    const bands = [...ledger.querySelectorAll("[data-ledger-site]")].map((n) => n.getAttribute("data-ledger-site"));
    expect(bands).toEqual(["MP Ujjain", "SLB"]);

    // Route line: checked-in sites come first along the line.
    const stations = [...overview.querySelectorAll("button[data-compliance-site]")].map((n) => [n.getAttribute("data-compliance-site"), n.getAttribute("data-state")]);
    expect(stations).toEqual([["MP Ujjain", "checked"], ["SLB", "waiting"]]);
    expect(overview.querySelector(".route-lead")?.textContent).toBe("1 of 2 sites checked in today");

    // Select a CEO scope (Veerendra Singh has 0 issues here), then switch back and click MP Ujjain chip.
    (overview.querySelector('button[data-ceo-queue="ceo_veerendra_singh"]') as HTMLButtonElement).click();
    expect(issues.hidden).toBe(false);
    expect(issues.querySelectorAll("[data-entry]").length).toBe(0);

    // A station on the route filters the ledger in place.
    (root.querySelector('button[data-mode-tab="overview"]') as HTMLButtonElement).click();
    (overview.querySelector('button[data-compliance-site="SLB"]') as HTMLButtonElement).click();
    expect(overview.hidden).toBe(false);
    expect([...ledger.querySelectorAll("[data-ledger-site]")].map((n) => n.getAttribute("data-ledger-site"))).toEqual(["SLB"]);

    // The open icon jumps to the full card in Issues, filtered to its site.
    (ledger.querySelector('[data-entry-row="S_OLD"] button[data-action="ledger-open"]') as HTMLButtonElement).click();
    expect(issues.hidden).toBe(false);
    expect(issues.querySelectorAll("[data-entry]").length).toBe(1);
    expect((issues.querySelector('select[name="site_filter"]') as HTMLSelectElement).value).toBe("SLB");
  });

  it("edits a cell in place, adds an issue, and keeps only the open arrow in the overview ledger", async () => {
    const saved: unknown[] = [];
    const opened: string[] = [];
    const notices: string[] = [];
    const ledger = siteLedger(LIST, ["SLB", "DBK"], {
      save: async (entry) => {
        saved.push(entry);
        return { ...BASE, ...entry, entry_id: "E_SAVED", supersedes: entry.supersedes ?? null } as SiteIssueRow;
      },
      reload: (n) => notices.push(n ?? ""),
      onOpen: (row) => { opened.push(row.entry_id); },
    });
    document.body.append(ledger.node);
    const row = ledger.node.querySelector('[data-entry-row="E_OLD"]') as HTMLElement;
    const status = row.querySelector('textarea[data-field="current_status"]') as HTMLTextAreaElement;
    status.value = "  RFI   sent to IE ";
    status.dispatchEvent(new Event("change"));
    await Promise.resolve();
    await Promise.resolve();
    expect(saved[0]).toMatchObject({ current_status: "RFI sent to IE", supersedes: "E_OLD", resolved: 0, site_name: "SLB" });
    expect(row.dataset["entryRow"]).toBe("E_SAVED");

    const actionBox = row.querySelector('textarea[data-field="action_required"]') as HTMLTextAreaElement;
    actionBox.value = "  Issue IFC drawings by Friday ";
    actionBox.dispatchEvent(new Event("change"));
    await Promise.resolve();
    await Promise.resolve();
    expect(saved[1]).toMatchObject({ action_required: "Issue IFC drawings by Friday", supersedes: "E_SAVED", site_name: "SLB" });

    // A blank issue title is refused rather than saved.
    const title = row.querySelector('textarea[data-field="issue"]') as HTMLTextAreaElement;
    title.value = "  ";
    title.dispatchEvent(new Event("change"));
    expect(saved.length).toBe(2);
    expect(title.value).toBe(BASE.issue);

    // Quick add on a tracked site with no open issues.
    (ledger.node.querySelector('button[data-ledger-chip="DBK"]') as HTMLButtonElement).click();
    const add = ledger.node.querySelector('form[data-ledger-add="DBK"]') as HTMLFormElement;
    (add.querySelector('input[name="ledger_new_issue"]') as HTMLInputElement).value = "Launcher idle";
    add.dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(saved[2]).toMatchObject({ site_name: "DBK", issue: "Launcher idle", criticality: "High", opened_on: "2026-12-08", resolved: 0 });
    expect(notices).toContain("Added: new issue at DBK");

    // Overview ledger keeps only the open arrow (no resolve/approve tick or delete bin).
    (ledger.node.querySelector('button[data-ledger-chip=""]') as HTMLButtonElement).click();
    expect(ledger.node.querySelector('button[data-action="ledger-resolve"]')).toBeNull();
    expect(ledger.node.querySelector('button[data-action="ledger-delete"]')).toBeNull();
    (ledger.node.querySelector('[data-entry-row="E_NEW"] button[data-action="ledger-open"]') as HTMLButtonElement).click();
    expect(opened).toEqual(["E_NEW"]);
  });

  it("separates admin issues site-wise with High+oldest first then Medium, and filters work across site, priority, aging, and search", () => {
    const rows: SiteIssueRow[] = [
      { ...BASE, entry_id: "M_1", site_name: "Alpha Site", criticality: "Medium", aging_days: 40, issue: "Alpha medium old" },
      { ...BASE, entry_id: "H_2", site_name: "Alpha Site", criticality: "High", aging_days: 5, issue: "Alpha high recent" },
      { ...BASE, entry_id: "H_1", site_name: "Alpha Site", criticality: "High", aging_days: 22, issue: "Alpha high oldest" },
      { ...BASE, entry_id: "B_1", site_name: "Beta Site", criticality: "High", aging_days: 35, issue: "Beta high single" },
      { ...BASE, entry_id: "B_2", site_name: "Beta Site", criticality: "Medium", aging_days: 12, issue: "Beta medium" },
    ];
    const card = siteIssuesCard({ as_on: "2026-12-08", site_filter: null, rows }, true, { save: async () => BASE, reload: () => {} }, null);
    const siteSections = [...card.querySelectorAll<HTMLElement>(".issue-site-section")];
    // Alpha Site has 2 High issues so it ranks above Beta Site (1 High)
    expect(siteSections.map((s) => s.dataset["issueSite"])).toEqual(["Alpha Site", "Beta Site"]);
    // Within Alpha Site: High oldest (22d) -> High recent (5d) -> Medium (40d)
    const alphaIds = [...siteSections[0]!.querySelectorAll<HTMLElement>("[data-entry]")].map((n) => n.dataset["entry"]);
    expect(alphaIds).toEqual(["H_1", "H_2", "M_1"]);

    // Aging 14+ filter chip works directly in Issues tab
    (card.querySelector('button[data-aged-filter="true"]') as HTMLButtonElement).click();
    const agedIds = [...card.querySelectorAll<HTMLElement>("[data-entry]")].map((n) => n.dataset["entry"]);
    expect(agedIds).toEqual(["H_1", "M_1", "B_1"]);

    // Combine with High priority filter: both sites have 1 High aged issue, so Beta (35d) ranks above Alpha (22d)
    (card.querySelector('button[data-crit-filter="High"]') as HTMLButtonElement).click();
    const highAgedIds = [...card.querySelectorAll<HTMLElement>("[data-entry]")].map((n) => n.dataset["entry"]);
    expect(highAgedIds).toEqual(["B_1", "H_1"]);

    // Combine with Site chip filter
    (card.querySelector('button[data-issue-site-chip="Beta Site"]') as HTMLButtonElement).click();
    const betaHighAged = [...card.querySelectorAll<HTMLElement>("[data-entry]")].map((n) => n.dataset["entry"]);
    expect(betaHighAged).toEqual(["B_1"]);

    // Direct 1-tap per-site PDF download button exists right inside each site section header (no accordion needed)
    expect(card.querySelector("details.list-tools")).toBeNull();
    expect(card.querySelector('.issue-site-section[data-issue-site="Beta Site"] button[data-action="site-export-pdf"]')).not.toBeNull();
  });

  it("resizes issue form textareas cleanly without scroll jumps, syncs on full edit, and keeps sheet scroll unobstructed", () => {
    const longText = "Line 1: Structural drawings pending review.\nLine 2: Crew standing by at pier P14.\nLine 3: Urgent escalation needed.";
    const longRow: SiteIssueRow = {
      ...BASE,
      issue: longText,
      action_required: longText,
      current_status: longText,
    };
    const card = siteIssuesCard({ as_on: "2026-12-08", site_filter: null, rows: [longRow] }, true, { save: async () => longRow, reload: () => {} }, ["SLB"]);
    (card.querySelector('button[data-action="open-composer"]') as HTMLButtonElement).click();

    const form = card.querySelector('form[data-form="site-issues"]') as HTMLFormElement;
    const composerBody = form.querySelector(".composer-body") as HTMLElement;
    const scrolledTo: Element[] = [];

    for (const name of ["issue", "action_required", "current_status"] as const) {
      const ta = form.querySelector(`textarea[name="${name}"]`) as HTMLTextAreaElement;
      Object.defineProperty(ta, "scrollHeight", { value: 140, configurable: true });
      Object.defineProperty(ta, "offsetHeight", { value: 52, configurable: true });
      Object.defineProperty(ta, "clientHeight", { value: 50, configurable: true });
      ta.scrollIntoView = () => { scrolledTo.push(ta); };
      composerBody.scrollTop = 120;
      ta.value = "Multi-line entry that must stay visible while typing";
      ta.dispatchEvent(new Event("input"));
      // 140 + 2 (border) + 2 = 144px; scrollTop preserved on composer-body
      expect(ta.style.height).toBe("144px");
      expect(composerBody.scrollTop).toBe(120);

      // Over 320px caps cleanly at 320px
      Object.defineProperty(ta, "scrollHeight", { value: 500, configurable: true });
      ta.dispatchEvent(new Event("input"));
      expect(ta.style.height).toBe("320px");
    }

    // Focusin brings control into view
    const statusTa = form.querySelector('textarea[name="current_status"]') as HTMLTextAreaElement;
    statusTa.scrollIntoView = () => { scrolledTo.push(statusTa); };
    statusTa.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(scrolledTo).toContain(statusTa);

    // Edit existing long issue syncs heights when switching to full edit mode
    (card.querySelector('[data-entry="E_OLD"] button[data-action="edit-issue"]') as HTMLButtonElement).click();
    const issueTa = form.querySelector('textarea[name="issue"]') as HTMLTextAreaElement;
    expect(issueTa.style.height).toBe("320px");

    // Sheet drag respects scrolled .composer-body so scrolling up doesn't drag the sheet down
    const sheet = card.querySelector(".composer-sheet") as HTMLElement;
    const backdrop = card.querySelector(".composer-backdrop") as HTMLElement;
    let dismissed = false;
    attachSheetDrag(sheet, backdrop, () => { dismissed = true; });
    composerBody.scrollTop = 80;
    const touchMove = new Event("touchmove", { cancelable: true }) as unknown as TouchEvent;
    Object.defineProperty(touchMove, "touches", { value: [{ clientY: 200 }] });
    Object.defineProperty(touchMove, "target", { value: composerBody });
    sheet.dispatchEvent(touchMove);
    expect(touchMove.defaultPrevented).toBe(false);
    expect(dismissed).toBe(false);
  });

  it("preserves the selected site across edits, updates, ledger saves, progress saves, and rerenders until the user changes it", async () => {
    const sabIssue: SiteIssueRow = { ...BASE, entry_id: "E_SAB_1", issue_key: "IK_SAB_1", site_name: "SAB", issue: "SAB kerb work delayed" };
    const nabIssue: SiteIssueRow = { ...BASE, entry_id: "E_NAB_1", issue_key: "IK_NAB_1", site_name: "NAB", issue: "NAB culvert approval" };
    const slbIssue: SiteIssueRow = { ...BASE, entry_id: "E_SLB_1", issue_key: "IK_SLB_1", site_name: "SLB", issue: "SLB girder stressing" };
    let issueRows: SiteIssueRow[] = [slbIssue, sabIssue, nabIssue];
    let progressRows = [
      {
        report_id: "PR_NAB_1",
        site_name: "NAB",
        report_date: "2026-12-07",
        greeting: "",
        plan_month_cr: 10,
        plan_till_date_cr: 3,
        achieved_till_date_cr: 2,
        achieved_day_cr: 0.2,
        financial_pct: 20,
        activities: [{ name: "GSB", unit: "MT", plan_ftm: 100, ach_ftm: 20, ach_day: 5 }],
        remarks: "",
        whatsapp_text: "",
        card_url: "",
        entered_by: "ed@variqo.in",
        entered_utc: "2026-12-07T10:00:00Z",
        approval_status: "pending",
      },
    ];

    const api = createSiteIssuesApi(async (url, init) => {
      if (url.endsWith("/auth/me")) return json({ authenticated: true, auth_mode: "access", member: { email: "ed@variqo.in", name: "Ed Admin", role: "admin", allowed_sites: null, is_final_approver: true } });
      if (url.endsWith("/admin/members") || url.endsWith("/admin/audit")) return json({ rows: [] });
      if (url.endsWith("/admin/whatsapp/routes")) return json({ transport: "queue", channels: [], recent_events: [] });
      if (url.endsWith("/admin/automation")) {
        return json({
          schedule: { site_nudge_ist: "09:00", leadership_digest_ist: "09:30", daily_client_brief_ist: "10:00" },
          compliance: {
            as_on: "2026-12-08",
            total_sites: 3,
            updated_today_count: 1,
            pending_today_count: 2,
            total_open: issueRows.length,
            total_high: issueRows.length,
            total_aged_14: issueRows.length,
            total_stale: 0,
            sites: ["NAB", "SAB", "SLB"].map((s) => ({
              site_name: s,
              open_count: issueRows.filter((r) => r.site_name === s && r.resolved === 0).length,
              high_count: 1,
              aged_14_count: 1,
              stale_count: 0,
              updated_today: s === "SAB",
              site_team_emails: [],
            })),
          },
          recent_runs: [],
          recent_dispatches: [],
        });
      }
      if (url.endsWith("/forms/site_issues") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as Partial<SiteIssueRow>;
        const updated: SiteIssueRow = { ...sabIssue, ...body, entry_id: `E_UPD_${Date.now()}`, entered_utc: "2026-12-08T11:00:00Z" };
        issueRows = [...issueRows.filter((r) => r.entry_id !== body.supersedes), updated];
        return json({ status: "saved", entry: updated });
      }
      if (url.endsWith("/progress") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as {
          site_name: string;
          report_date: string;
          plan_month_cr: number;
          plan_till_date_cr: number;
          achieved_till_date_cr: number;
          achieved_day_cr: number;
          activities: Array<{ name: string; unit: string; plan_ftm: number; ach_ftm: number; ach_day: number }>;
          remarks: string;
        };
        const saved = { ...progressRows[0]!, ...body, report_id: "PR_SAB_SAVED", financial_pct: 40 };
        progressRows = [saved];
        return json({ status: "saved", report: saved });
      }
      if (url.endsWith("/progress")) return json({ as_on: "2026-12-08", rows: progressRows });
      return json({ as_on: "2026-12-08", site_filter: null, rows: issueRows });
    });

    await mountSiteIssuesApp(root, api);
    // 1. Overview ledger: select SAB, edit a cell, and verify SAB stays filtered + station pill stays highlighted after reload
    (root.querySelector('[data-panel="overview"] button[data-compliance-site="SAB"]') as HTMLButtonElement).click();
    const sabBox = root.querySelector('[data-panel="overview"] [data-entry-row="E_SAB_1"] textarea[data-field="current_status"]') as HTMLTextAreaElement;
    sabBox.value = "Site work resumed";
    sabBox.dispatchEvent(new Event("change"));
    sabBox.blur();
    (root.querySelector('[data-panel="overview"] .ledger') as HTMLElement).dispatchEvent(new FocusEvent("focusout", { relatedTarget: root }));
    await new Promise((r) => setTimeout(r, 20));
    expect([...root.querySelectorAll('[data-panel="overview"] [data-ledger-site]')].map((n) => n.getAttribute("data-ledger-site"))).toEqual(["SAB"]);
    expect(root.querySelector('[data-panel="overview"] button[data-compliance-site="SAB"]')?.classList.contains("is-selected")).toBe(true);

    // 2. Issues tab: select SAB, update & toggle resolved filter, verify SAB remains selected across rerenders until user clears it
    (root.querySelector('button[data-mode-tab="issues"]') as HTMLButtonElement).click();
    (root.querySelector('[data-panel="issues"] button[data-issue-site-chip="SAB"]') as HTMLButtonElement).click();
    expect((root.querySelector('[data-panel="issues"] select[name="site_filter"]') as HTMLSelectElement).value).toBe("SAB");
    (root.querySelector('[data-panel="issues"] button[data-action="confirm-no-change"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect((root.querySelector('[data-panel="issues"] select[name="site_filter"]') as HTMLSelectElement).value).toBe("SAB");
    expect((root.querySelector('[data-panel="issues"] select[name="dispatch_site"]') as HTMLSelectElement).value).toBe("SAB");
    expect([...root.querySelectorAll('[data-panel="issues"] .issue-site-section')].map((n) => n.getAttribute("data-issue-site"))).toEqual(["SAB"]);
    expect(root.querySelector('[data-panel="issues"] button[data-issue-site-chip][aria-pressed="true"]')?.textContent).toContain("SAB");

    (root.querySelector('[data-panel="issues"] button[data-action="toggle-resolved"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect((root.querySelector('[data-panel="issues"] select[name="site_filter"]') as HTMLSelectElement).value).toBe("SAB");

    // User clears filter explicitly -> resets to All sites
    (root.querySelector('[data-panel="issues"] button[data-issue-site-chip=""]') as HTMLButtonElement).click();
    expect((root.querySelector('[data-panel="issues"] select[name="site_filter"]') as HTMLSelectElement).value).toBe("");

    // 3. Progress tab: pick SAB, save progress, verify form remains on SAB after reload
    (root.querySelector('button[data-mode-tab="progress"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    const progInput = root.querySelector('[data-panel="progress"] form[data-form="site-progress"] input[name="site_name"]') as HTMLInputElement;
    progInput.value = "SAB";
    progInput.dispatchEvent(new Event("change"));
    (root.querySelector('[data-panel="progress"] form[data-form="site-progress"]') as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect((root.querySelector('[data-panel="progress"] form[data-form="site-progress"] input[name="site_name"]') as HTMLInputElement).value).toBe("SAB");
  });

  it("preserves a multi-site editor's selected site across edits and reloads", async () => {
    const sabIssue: SiteIssueRow = { ...BASE, entry_id: "E_SAB_ED", issue_key: "IK_SAB_ED", site_name: "SAB" };
    const nabIssue: SiteIssueRow = { ...BASE, entry_id: "E_NAB_ED", issue_key: "IK_NAB_ED", site_name: "NAB" };
    let rows: SiteIssueRow[] = [nabIssue, sabIssue];
    const api = createSiteIssuesApi(async (url, init) => {
      if (url.endsWith("/auth/me")) return json({ authenticated: true, auth_mode: "access", member: { email: "editor@variqo.in", name: "Editor", role: "editor", allowed_sites: ["NAB", "SAB"] } });
      if (url.endsWith("/forms/site_issues") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as Partial<SiteIssueRow>;
        const updated: SiteIssueRow = { ...sabIssue, ...body, entry_id: "E_SAB_ED_2", entered_utc: "2026-12-08T12:00:00Z" };
        rows = [nabIssue, updated];
        return json({ status: "saved", entry: updated });
      }
      return json({ as_on: "2026-12-08", site_filter: null, rows });
    });

    await mountSiteIssuesApp(root, api);
    (root.querySelector('[data-panel="issues"] button[data-issue-site-chip="SAB"]') as HTMLButtonElement).click();
    expect((root.querySelector('[data-panel="issues"] select[name="site_filter"]') as HTMLSelectElement).value).toBe("SAB");
    (root.querySelector('[data-panel="issues"] button[data-action="confirm-no-change"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect((root.querySelector('[data-panel="issues"] select[name="site_filter"]') as HTMLSelectElement).value).toBe("SAB");
    expect((root.querySelector('[data-panel="issues"] select[name="submit_site"]') as HTMLSelectElement).value).toBe("SAB");
  });
});
