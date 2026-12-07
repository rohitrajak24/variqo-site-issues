// Pure executive WhatsApp & Email message formatters for 09:30 AM, 10:00 AM, and 11:11 AM IST briefs.
import { ESCALATION_AGING_DAYS, type SiteComplianceItem, type SiteComplianceSummary } from "./compliance";
import type { SiteIssueRow } from "./site-issues";
import { sanitizeParam } from "./whatsapp-dispatch";

export interface BriefAttachmentRef {
  readonly photoKey: string;
  readonly filename: string;
  readonly siteName: string;
  readonly signedUrl: string;
}

const CRIT_RANK: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2, "": 3 };

function sortUrgentFirst(rows: readonly SiteIssueRow[]): SiteIssueRow[] {
  return [...rows].sort((a, b) => {
    const ra = CRIT_RANK[a.criticality] ?? 3;
    const rb = CRIT_RANK[b.criticality] ?? 3;
    if (ra !== rb) return ra - rb;
    return b.aging_days - a.aging_days;
  });
}

function buildTopHighlight(openRows: readonly SiteIssueRow[], closedRows: readonly SiteIssueRow[]): string {
  const top = openRows[0];
  if (top !== undefined) {
    const crit = top.criticality ? `${top.criticality.toUpperCase()} PRIORITY` : "OPEN";
    return `[${top.site_name}] ${top.issue} (${crit}, ${top.aging_days}d)`;
  }
  const closed = closedRows[0];
  if (closed !== undefined) return `All clear! Closed recently: [${closed.site_name}] ${closed.issue}`;
  return "All clear - 0 active escalations today.";
}

export function formatExecutiveClientBrief(opts: {
  readonly recipientName: string;
  readonly scopeTitle: string;
  readonly rows: readonly SiteIssueRow[];
  readonly closedRows?: readonly SiteIssueRow[];
  readonly asOn: string;
  readonly pdfUrl: string;
  readonly gmName: string;
  readonly attachments: readonly BriefAttachmentRef[];
}): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const sorted = sortUrgentFirst(opts.rows);
  const closed = opts.closedRows ?? [];
  const highCount = sorted.filter((r) => r.criticality === "High").length;
  const medCount = sorted.filter((r) => r.criticality === "Medium").length;
  const aged14 = sorted.filter((r) => r.aging_days >= ESCALATION_AGING_DAYS).length;
  const siteCount = new Set(sorted.map((r) => r.site_name)).size;

  const lines: string[] = [
    `*VARIQO CONSULTING LLP — DAILY SITE ESCALATION BRIEF*`,
    `*Date:* ${opts.asOn} (11:11 AM IST) | *Scope:* ${opts.scopeTitle}`,
    `Dear ${opts.recipientName},`,
    ``,
    sorted.length === 0
      ? `All assigned sites are clear today — *0 active escalations*.`
      : `Please find attached today's mobile-friendly Executive PDF across *${siteCount} site(s)*:`,
    `*Summary:* 🔴 *${highCount}* High | 🟡 *${medCount}* Med | ⏱️ *${aged14}* Aged 14d+ | 🟢 *${closed.length}* Closed (48h)`,
    `*Planning GM:* ${opts.gmName}`,
  ];

  if (sorted.length > 0) {
    lines.push(``, `*Top Priority Highlights:*`);
    sorted.slice(0, 3).forEach((r, idx) => {
      const icon = r.criticality === "High" ? "🔴" : r.criticality === "Medium" ? "🟡" : "⚪";
      lines.push(`${idx + 1}. ${icon} *[${r.site_name}]* ${r.issue} _(${r.aging_days}d · ${r.responsibility || "Unassigned"})_`);
    });
    if (sorted.length > 3) {
      lines.push(`_+ ${sorted.length - 3} more item(s) inside the attached Portrait Variqo PDF._`);
    }
  }
  if (closed.length > 0) {
    lines.push(``, `🟢 *Closed Recently (48h):* ${closed.slice(0, 2).map((c) => `[${c.site_name}] ${c.issue}`).join(" | ")}`);
  }
  if (opts.attachments.length > 0) {
    lines.push(``, `*Site Attachments (${opts.attachments.length}):* ${opts.attachments.slice(0, 4).map((a) => `${a.siteName}: ${a.filename}`).join(", ")}`);
  }
  if (opts.pdfUrl !== "") lines.push(``, `*Variqo Executive PDF:* ${opts.pdfUrl}`);
  lines.push(``, `_Reply anytime or tap a button below for Variqo Leadership._`);

  const templateParams = [
    sanitizeParam(`${opts.recipientName} — ${opts.scopeTitle} (${opts.asOn})`, 140),
    sanitizeParam(`Active: ${sorted.length} | High: ${highCount} | Med: ${medCount} | 14d+: ${aged14} | Closed (48h): ${closed.length}`, 220),
    sanitizeParam(buildTopHighlight(sorted, closed), 220),
    sanitizeParam(opts.pdfUrl || "Open the attached mobile-friendly Variqo PDF for full cards & green closed tickets.", 220),
  ];
  return { messageText: lines.join("\n"), templateParams };
}

export function formatSiteNudgeText(
  site: SiteComplianceItem,
  asOn: string,
  portalUrl: string,
): { readonly messageText: string; readonly templateParams: readonly string[]; readonly reason: string } {
  const reasons: string[] = [];
  if (!site.updated_today) reasons.push("No update submitted today");
  if (site.incomplete_count > 0) reasons.push(`${site.incomplete_count} incomplete issue(s) missing Priority/Owner/Status/Impact`);
  if (site.stale_count > 0) reasons.push(`${site.stale_count} stale issue(s) >=3d`);
  const reason = reasons.join("; ") || "Update required";

  const messageText = [
    `*VARIQO 09:30 AM SITE UPDATE REMINDER* (${asOn})`,
    `*Site:* ${site.site_name}`,
    `*Action Needed:* ${reason}.`,
    `*Open Issues:* ${site.open_count} (High: ${site.high_count} | Aged 14d+: ${site.aged_14_count})`,
    `Please update properly on your phone before the 10:00 AM Leadership Review & 11:11 AM Client Brief:`,
    `${portalUrl}/`,
  ].join("\n");

  const templateParams = [
    sanitizeParam(`${site.site_name} (${asOn})`, 100),
    sanitizeParam(reason, 200),
    sanitizeParam(`Open: ${site.open_count} | High: ${site.high_count} | Link: ${portalUrl}/`, 200),
  ];
  return { messageText, templateParams, reason };
}

export function formatLeadershipNudgeText(
  flagged: readonly { readonly site: SiteComplianceItem; readonly reason: string }[],
  asOn: string,
  portalUrl: string,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const lines = [
    `*VARIQO 09:30 AM LEADERSHIP COMPLIANCE ALERT* (${asOn})`,
    `*${flagged.length} site(s)* have not updated today or have incomplete entries:`,
    ...flagged.slice(0, 10).map((f) => `• *${f.site.site_name}:* ${f.reason}`),
    `Live tracker: ${portalUrl}/`,
  ];
  const siteCsv = flagged.map((f) => f.site.site_name).join(", ");
  const templateParams = [
    sanitizeParam(`Leadership Compliance Alert (${asOn})`, 100),
    sanitizeParam(`${flagged.length} site(s) pending/incomplete: ${siteCsv}`, 200),
    sanitizeParam(`Review before 10:00 AM preview: ${portalUrl}/`, 200),
  ];
  return { messageText: lines.join("\n"), templateParams };
}

export function formatLeadershipPreviewText(opts: {
  readonly asOn: string;
  readonly compliance: SiteComplianceSummary;
  readonly readyRows: readonly SiteIssueRow[];
  readonly heldRows: readonly SiteIssueRow[];
  readonly ceoCounts: readonly string[];
  readonly pdfUrl: string;
  readonly portalUrl: string;
}): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const missing = opts.compliance.sites.filter((s) => !s.updated_today).map((s) => s.site_name);
  const incomplete = opts.compliance.sites.filter((s) => s.incomplete_count > 0).map((s) => `${s.site_name}(${s.incomplete_count})`);
  const lines = [
    `*VARIQO 10:00 AM PRE-SEND REVIEW (BEFORE 11:11 AM CLIENT BRIEF)* (${opts.asOn})`,
    `Ready to send at *11:11 AM IST*: *${opts.readyRows.length}* open (${opts.readyRows.filter((r) => r.criticality === "High").length} High) | *Held Back:* ${opts.heldRows.length}`,
    `Updated today: *${opts.compliance.updated_today_count}/${opts.compliance.total_sites}* sites`,
    `Per-CEO Queue: ${opts.ceoCounts.join(" | ") || "None"}`,
    `Not updated today: ${missing.join(", ") || "None"}`,
    `Incomplete fields: ${incomplete.join(", ") || "None"}`,
    `Review, edit, or tap *Hold* before 11:11 AM IST: ${opts.portalUrl}/`,
    ...(opts.pdfUrl !== "" ? [`Preview PDF: ${opts.pdfUrl}`] : []),
  ];
  const templateParams = [
    sanitizeParam(`10:00 AM Review Queue (${opts.asOn})`, 140),
    sanitizeParam(`Ready 11:11 AM: ${opts.readyRows.length} | Held: ${opts.heldRows.length} | Updated: ${opts.compliance.updated_today_count}/${opts.compliance.total_sites}`, 220),
    sanitizeParam(`Missing: ${missing.join(", ") || "None"} | CEOs: ${opts.ceoCounts.join(" | ")}`, 220),
    sanitizeParam(opts.pdfUrl || `${opts.portalUrl}/`, 220),
  ];
  return { messageText: lines.join("\n"), templateParams };
}
