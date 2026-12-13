// @vitest-environment happy-dom
// Manager role UI tests: full all-sites read-only visibility across Overview, Issues, Progress, Admin with zero write controls.
import { beforeEach, describe, expect, it } from "vitest";
import { createSiteIssuesApi } from "../src/client";
import { mountSiteIssuesApp } from "../src/main";
import { resetLedgerFilters } from "../src/site-ledger";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

let root: HTMLElement;

beforeEach(() => {
  resetLedgerFilters();
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById("root") as HTMLElement;
});

describe("manager read-only workspace UI", () => {
  it("renders all 4 executive tabs in read-only mode with zero write/edit/approve/admin mutation controls", async () => {
    const api = createSiteIssuesApi(async (input) => {
      if (input === "/api/v2/auth/me") {
        return json({
          authenticated: true,
          auth_mode: "access",
          member: {
            email: "manager@variqo.in",
            name: "Manager",
            role: "manager",
            allowed_sites: null,
            assigned_sites: [],
            is_final_approver: false,
          },
        });
      }
      if (input.startsWith("/api/v2/forms/site_issues")) {
        return json({
          as_on: "2026-12-08",
          site_filter: null,
          allowed_sites: null,
          rows: [
            {
              entry_id: "SI_1",
              issue_key: "IK_1",
              site_name: "SLB",
              issue: "Pier cap drawing awaited",
              timeline: "2026-12-10",
              responsibility: "A. Sharma",
              opened_on: "2026-12-01",
              criticality: "High",
              impact: "Delay",
              current_status: "Pending",
              action_required: "Release GFC",
              ceo_name: "Mr. Pawan Saluja",
              gm_planning: "Mr. Rakesh More",
              resolved: 0,
              supersedes: null,
              entered_by: "site@variqo.in",
              entered_utc: "2026-12-08T04:00:00Z",
              aging_days: 7,
            },
          ],
        });
      }
      if (input === "/api/v2/admin/members") {
        return json({ rows: [{ email: "manager@variqo.in", name: "Manager", role: "manager", whatsapp_phone: "+919900001234", allowed_sites: [] }] });
      }
      if (input === "/api/v2/admin/whatsapp/routes") {
        return json({
          transport: "meta",
          channels: [{ channel_key: "ceo_alpha", ceo_name: "CEO Alpha", ceo_target: "+919900009999", cc_targets: [], allowed_sites: ["SLB"], active: 1, updated_at: "2026-12-08T00:00:00Z", updated_by: "rohit" }],
          recent_events: [],
        });
      }
      if (input === "/api/v2/admin/audit") return json({ rows: [] });
      if (input === "/api/v2/admin/client-messages") return json({ rows: [] });
      if (input === "/api/v2/admin/issues/approvals") return json({ as_on: "2026-12-08", approvals: [] });
      if (input === "/api/v2/admin/automation") {
        return json({
          schedule: { site_nudge_ist: "09:00 IST", leadership_digest_ist: "09:30 IST", daily_client_brief_ist: "10:00 IST" },
          whatsapp_transport: "meta",
          email_transport: "off",
          gm_planning_name: "Mr. Rakesh More",
          gm_planning_configured: false,
          compliance: { as_on: "2026-12-08", total_sites: 1, updated_today_count: 1, pending_today_count: 0, total_open: 1, total_high: 1, total_aged_14: 0, total_stale: 0, total_incomplete: 0, total_held: 0, total_ready: 1, sites: [] },
          recent_runs: [],
          recent_dispatches: [],
        });
      }
      if (input === "/api/v2/progress") {
        return json({
          as_on: "2026-12-08",
          rows: [
            {
              report_id: "PR_1",
              site_name: "SLB",
              report_date: "2026-12-07",
              greeting: "",
              plan_month_cr: 50,
              plan_till_date_cr: 25,
              achieved_till_date_cr: 20,
              achieved_day_cr: 1,
              activities: [{ name: "Piling", unit: "Nos", plan_ftm: 10, ach_ftm: 8, ach_day: 1 }],
              remarks: "OK",
              financial_pct: 40,
              whatsapp_text: "SLB 40%",
              card_url: "/api/v2/progress/card?id=PR_1",
              pdf_url: "/api/v2/progress/pdf?id=PR_1",
              entered_by: "site@variqo.in",
              entered_utc: "2026-12-08T03:00:00Z",
              approval_status: "pending",
            },
          ],
        });
      }
      return json({});
    });

    await mountSiteIssuesApp(root, api);
    expect(root.querySelector(".header-sub")?.textContent).toContain("Read-only");
    expect(Array.from(root.querySelectorAll("[data-mode-tab]")).map((b) => b.getAttribute("data-mode-tab"))).toEqual([
      "overview",
      "issues",
      "progress",
      "admin",
    ]);

    // Overview ledger is strictly read-only
    expect(root.querySelector('button[data-action="ledger-log-issue"]')).toBeNull();
    expect(root.querySelector('button[data-action="ledger-focus-add"]')).toBeNull();
    expect(root.querySelector("form[data-ledger-add]")).toBeNull();
    const prioSel = root.querySelector("select.lcell-prio") as HTMLSelectElement | null;
    expect(prioSel?.disabled).toBe(true);
    const cellInputs = Array.from(root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(".lcell"));
    expect(cellInputs.length).toBeGreaterThan(0);
    expect(cellInputs.every((el) => el.readOnly)).toBe(true);

    // Issues tab has PDF/Excel export but zero edit/resolve/delete/hold/approve/send controls
    expect(root.querySelector('button[data-action="export-pdf"]')).not.toBeNull();
    expect(root.querySelector('button[data-action="export-xlsx"]')).not.toBeNull();
    for (const forbidden of [
      'button[data-action="new-issue"]',
      'button[data-action="open-composer"]',
      'button[data-action="update-issue"]',
      'button[data-action="resolve-issue"]',
      'button[data-action="delete-issue"]',
      'button[data-action="toggle-hold"]',
      'button[data-action="issue-approve-pdf"]',
      'button[data-action="issue-send-pdf"]',
      'button[data-action="site-submit-approval"]',
    ]) {
      expect(root.querySelector(forbidden), `unexpected control ${forbidden}`).toBeNull();
    }

    // Admin tab drawers are read-only
    expect(root.querySelector('form[data-form="admin-members"]')).toBeNull();
    expect(root.querySelector('form[data-form="admin-whatsapp"]')).toBeNull();
    expect(root.querySelector("button[data-run-job]")).toBeNull();
    expect(root.querySelector('button[data-action="test-wa-channel"]')).toBeNull();
    expect(root.querySelector('button[data-action="gm-add-all"]')).toBeNull();

    // Progress tab is read-only (PDF + Copy Text only)
    (root.querySelector('[data-mode-tab="progress"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 10));
    expect(root.querySelector('[data-progress-card="PR_1"]')).not.toBeNull();
    expect(root.querySelector('a.btn-pdf')).not.toBeNull();
    expect(root.querySelector('button[data-action="copy-progress-text"]')).not.toBeNull();
    for (const forbiddenProg of [
      'form[data-form="site-progress"]',
      'button[data-action="carry-forward"]',
      'button[data-action="review-approve"]',
      'button[data-action="review-hold"]',
      'button[data-action="review-reject"]',
      'button[data-action="send-progress-ceo"]',
      'button[data-action="delete-progress"]',
    ]) {
      expect(root.querySelector(forbiddenProg), `unexpected progress control ${forbiddenProg}`).toBeNull();
    }
  });
});
