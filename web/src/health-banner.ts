// Live system health alert banner for Admins (24h WhatsApp delivery/webhook errors, blank CEO routes, failed crons).
import type { AuditLogEntry, AutomationState, WhatsappAdminState } from "./client";
import { btn, el } from "./dom";
import { plural } from "./ui-format";

export type AdminDrawerKey = "audit" | "whatsapp" | "automation";

interface HealthAlertItem {
  readonly text: string;
  readonly actionLabel: string;
  readonly drawer: AdminDrawerKey;
}

const DAY_MS = 86_400_000;

function isWithin24h(iso: string, cutoffMs: number, nowMs: number): boolean {
  const ts = Date.parse(iso);
  return Number.isFinite(ts) && ts >= cutoffMs && ts <= nowMs;
}

function collectDeliveryErrorAlert(
  auditLogs: readonly AuditLogEntry[],
  whatsappState: WhatsappAdminState | null,
  cutoffMs: number,
  nowMs: number,
): HealthAlertItem | null {
  const auditFails = auditLogs.filter(
    (a) => (a.action === "whatsapp_delivery_failed" || a.action === "whatsapp_webhook_error") && isWithin24h(a.occurred_at, cutoffMs, nowMs),
  ).length;
  const waFails = (whatsappState?.recent_events ?? []).filter(
    (e) => (e.status === "failed" || e.status === "dead_letter") && isWithin24h(e.occurred_at, cutoffMs, nowMs),
  ).length;
  const total = auditFails + waFails;
  if (total === 0) return null;
  return {
    text: `${plural(total, "WhatsApp delivery or webhook error")} in the last 24h.`,
    actionLabel: "Check Audit",
    drawer: "audit",
  };
}

function collectMissingTargetAlert(whatsappState: WhatsappAdminState | null): HealthAlertItem | null {
  const blank = (whatsappState?.channels ?? []).filter((c) => c.active === 1 && c.ceo_target.trim() === "");
  if (blank.length === 0) return null;
  const labels = blank.map((c) => `${c.ceo_name} (${c.allowed_sites.join(", ") || "no sites"})`).join("; ");
  return {
    text: `Missing CEO WhatsApp number: ${labels}`,
    actionLabel: "Fix Routing",
    drawer: "whatsapp",
  };
}

function collectFailedCronAlert(automationState: AutomationState | null, cutoffMs: number, nowMs: number): HealthAlertItem | null {
  const badRuns = (automationState?.recent_runs ?? []).filter(
    (r) => (r.status === "failed" || r.status === "partial") && isWithin24h(r.created_at, cutoffMs, nowMs),
  );
  if (badRuns.length === 0) return null;
  return {
    text: `${plural(badRuns.length, "scheduled automation run")} had delivery issues in the last 24h.`,
    actionLabel: "Check Schedule",
    drawer: "automation",
  };
}

export function buildAdminHealthBanner(opts: {
  readonly auditLogs: readonly AuditLogEntry[];
  readonly whatsappState: WhatsappAdminState | null;
  readonly automationState: AutomationState | null;
  readonly now?: Date;
  readonly onOpenDrawer?: (drawer: AdminDrawerKey) => void;
}): HTMLElement | null {
  const nowMs = (opts.now ?? new Date()).getTime();
  const cutoffMs = nowMs - DAY_MS;
  const items = [
    collectDeliveryErrorAlert(opts.auditLogs, opts.whatsappState, cutoffMs, nowMs),
    collectMissingTargetAlert(opts.whatsappState),
    collectFailedCronAlert(opts.automationState, cutoffMs, nowMs),
  ].filter((x): x is HealthAlertItem => x !== null);
  if (items.length === 0) return null;
  const rows = items.map((item) =>
    el("li", { class: "health-banner-item" }, [
      el("span", { class: "health-banner-text" }, [item.text]),
      ...(opts.onOpenDrawer === undefined
        ? []
        : [btn("btn btn-compact", [item.actionLabel], () => opts.onOpenDrawer!(item.drawer), { "data-health-drawer": item.drawer })]),
    ]),
  );
  return el("section", { class: "health-banner", role: "alert", "data-card": "admin-health-banner" }, [
    el("div", { class: "health-banner-head" }, [el("strong", {}, ["System health alerts"])]),
    el("ul", { class: "health-banner-list" }, rows),
  ]);
}
