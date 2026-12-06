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

export function formatExecutiveClientBrief(opts: {
  readonly recipientName: string;
  readonly scopeTitle: string;
  readonly rows: readonly SiteIssueRow[];
  readonly asOn: string;
  readonly pdfUrl: string;
  readonly gmName: string;
  readonly attachments: readonly BriefAttachmentRef[];
}): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const highCount = opts.rows.filter((r) => r.criticality === "High").length;
  const medCount = opts.rows.filter((r) => r.criticality === "Medium").length;
  const aged14 = opts.rows.filter((r) => r.aging_days >= ESCALATION_AGING_DAYS).length;
  const siteCount = new Set(opts.rows.map((r) => r.site_name)).size;

  const lines: string[] = [
    `*VARIQO CONSULTING LLP — DAILY SITE ESCALATION BRIEF*`,
    `*Date:* ${opts.asOn} (11:11 AM IST) | *Scope:* ${opts.scopeTitle}`,
    `Dear ${opts.recipientName},`,
    ``,
    opts.rows.length === 0
      ? `All assigned sites are clear today — *0 open escalations*.`
      : `Please find below today's consolidated site escalation summary across *${siteCount} site(s)*:`,
    `*Summary:* *${opts.rows.length}* Open | *${highCount}* High | *${medCount}* Medium | *${aged14}* Aged 14d+`,
    `*Planning GM:* ${opts.gmName}`,
  ];

  if (opts.rows.length > 0) {
    lines.push(``, `*Key Active Escalations:*`);
    opts.rows.slice(0, 8).forEach((r, idx) => {
      const crit = r.criticality || "Open";
      const status = r.current_status || "Pending update";
      const owner = r.responsibility || "Unassigned";
      const fileTag = r.photo_key !== "" ? ` | Attachment: ${r.attachment_name || "File attached"}` : "";
      lines.push(
        `${idx + 1}. *[${r.site_name}]* (${crit} · ${r.aging_days}d since ${r.opened_on}) — ${r.issue}`,
        `   _Status:_ ${status} | _Resp:_ ${owner}${fileTag}`,
      );
    });
    if (opts.rows.length > 8) {
      lines.push(`_+ ${opts.rows.length - 8} more issue(s) included in the attached Variqo Executive PDF._`);
    }
  }

  if (opts.attachments.length > 0) {
    lines.push(``, `*Site Attachments (${opts.attachments.length}):*`);
    for (const att of opts.attachments.slice(0, 6)) {
      lines.push(`• ${att.siteName}: ${att.filename}${att.signedUrl !== "" ? ` (${att.signedUrl})` : ""}`);
    }
  }
  if (opts.pdfUrl !== "") {
    lines.push(``, `*Variqo Executive PDF:* ${opts.pdfUrl}`);
  }
  lines.push(``, `_Reply to this message anytime for urgent attention by Variqo Leadership._`);

  const topSummary =
    opts.rows[0] !== undefined
      ? `[${opts.rows[0].site_name}] ${opts.rows[0].issue} (${opts.rows[0].criticality || "Open"}, ${opts.rows[0].aging_days}d)`
      : "All clear — 0 open escalations today.";
  const templateParams = [
    sanitizeParam(`${opts.scopeTitle} (${opts.asOn} · 11:11 AM IST)`, 140),
    sanitizeParam(`Open: ${opts.rows.length} | High: ${highCount} | Med: ${medCount} | 14d+: ${aged14} | GM: ${opts.gmName}`, 220),
    sanitizeParam(topSummary, 220),
    sanitizeParam(opts.pdfUrl || "Full formatted Variqo PDF & site attachments attached.", 220),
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
