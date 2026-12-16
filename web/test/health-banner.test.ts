// @vitest-environment happy-dom
// Verifies the Web Admin System Health Banner: 24h error window, blank CEO routes, failed crons, and drawer actions.
import { describe, expect, it } from "vitest";
import type { AuditLogEntry, AutomationState, WhatsappAdminState } from "../src/client";
import { buildAdminHealthBanner, type AdminDrawerKey } from "../src/health-banner";

const NOW = new Date("2026-12-16T10:00:00Z");

const EMPTY_COMPLIANCE: AutomationState["compliance"] = {
  as_on: "2026-12-16",
  total_sites: 1,
  updated_today_count: 1,
  pending_today_count: 0,
  total_open: 0,
  total_high: 0,
  total_aged_14: 0,
  total_stale: 0,
  sites: [],
};

function baseAutomation(runs: AutomationState["recent_runs"] = []): AutomationState {
  return {
    schedule: { site_nudge_ist: "09:00", leadership_digest_ist: "09:30", daily_client_brief_ist: "10:00" },
    whatsapp_transport: "meta",
    email_transport: "off",
    gm_planning_name: "Mr. Rakesh More",
    gm_planning_configured: true,
    compliance: EMPTY_COMPLIANCE,
    recent_runs: runs,
    recent_dispatches: [],
  };
}

function baseWa(channels: WhatsappAdminState["channels"], events: WhatsappAdminState["recent_events"] = []): WhatsappAdminState {
  return { transport: "meta", channels, recent_events: events };
}

describe("buildAdminHealthBanner", () => {
  it("returns null when everything is healthy or failures are older than 24h", () => {
    const oldAudit: AuditLogEntry[] = [
      { audit_id: 1, occurred_at: "2026-12-14T08:00:00Z", actor: "meta", action: "whatsapp_delivery_failed", entry_id: "1", detail: "{}" },
    ];
    const wa = baseWa([
      { channel_key: "c1", ceo_name: "Mr. CEO", ceo_target: "+919800000001", cc_targets: [], allowed_sites: ["SLB"], active: 1, updated_at: "", updated_by: "" },
    ]);
    const auto = baseAutomation([
      { run_id: "R1", run_type: "site_nudge", as_on: "2026-12-16", trigger_source: "cron", status: "completed", summary_json: "{}", created_at: "2026-12-16T03:30:00Z" },
    ]);
    expect(buildAdminHealthBanner({ auditLogs: oldAudit, whatsappState: wa, automationState: auto, now: NOW })).toBeNull();
  });

  it("renders all 3 alert types and routes button clicks to the right admin drawers", () => {
    const audits: AuditLogEntry[] = [
      { audit_id: 2, occurred_at: "2026-12-16T08:00:00Z", actor: "meta", action: "whatsapp_delivery_failed", entry_id: "w1", detail: "{}" },
      { audit_id: 3, occurred_at: "2026-12-16T09:00:00Z", actor: "+9198", action: "whatsapp_webhook_error", entry_id: "w2", detail: "{}" },
    ];
    const wa = baseWa([
      { channel_key: "ceo_blank", ceo_name: "Mr. Missing Target", ceo_target: "", cc_targets: [], allowed_sites: ["DBK", "VRK 11"], active: 1, updated_at: "", updated_by: "" },
    ]);
    const auto = baseAutomation([
      { run_id: "R2", run_type: "daily_client_brief", as_on: "2026-12-16", trigger_source: "cron", status: "failed", summary_json: "{}", created_at: "2026-12-16T04:30:00Z" },
    ]);
    const opened: AdminDrawerKey[] = [];
    const node = buildAdminHealthBanner({
      auditLogs: audits,
      whatsappState: wa,
      automationState: auto,
      now: NOW,
      onOpenDrawer: (d) => opened.push(d),
    });
    expect(node).not.toBeNull();
    const txt = node!.textContent ?? "";
    expect(txt).toContain("2 WhatsApp delivery or webhook errors");
    expect(txt).toContain("Mr. Missing Target (DBK, VRK 11)");
    expect(txt).toContain("1 scheduled automation run");
    for (const btn of Array.from(node!.querySelectorAll<HTMLButtonElement>("button[data-health-drawer]"))) {
      btn.click();
    }
    expect(opened).toEqual(["audit", "whatsapp", "automation"]);
  });
});
