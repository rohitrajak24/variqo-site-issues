// Pure human-sounding 1-sentence WhatsApp & Email message formatters for 09:00, 09:30, and 10:00 AM IST briefs.
import type { SiteComplianceItem, SiteComplianceSummary } from "./compliance";
import { formatShortDate } from "./pdf-card-draw";
import type { SiteIssueRow } from "./site-issues";
import { sanitizeParam } from "./whatsapp-dispatch";
import { firstName } from "./whatsapp-interactive-ui";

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
  readonly closedRows?: readonly SiteIssueRow[];
  readonly asOn: string;
  readonly pdfUrl: string;
  readonly gmName: string;
  readonly attachments: readonly BriefAttachmentRef[];
  readonly isWeeklySummary?: boolean;
}): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const closed = opts.closedRows ?? [];
  const highCount = opts.rows.filter((r) => r.criticality === "High").length;
  const headingTag = opts.isWeeklySummary ? "Weekly Site Update" : "Daily Site Update";
  const dateLbl = formatShortDate(opts.asOn);
  const name = firstName(opts.recipientName);
  const periodWord = opts.isWeeklySummary ? "this week's" : "today's";

  const messageText = `Good morning ${name} sir, attached is ${periodWord} ${opts.scopeTitle} update (${dateLbl}).`;

  const templateParams = [
    sanitizeParam(`${headingTag} — ${opts.scopeTitle} (${dateLbl})`, 140),
    sanitizeParam(`Open: ${opts.rows.length} | High: ${highCount} | Closed (48h): ${closed.length}`, 220),
    sanitizeParam(`Good morning ${name} sir, attached is ${periodWord} ${opts.scopeTitle} update.`, 220),
    sanitizeParam("Tap a button below or reply directly if you have any question.", 220),
  ];
  return { messageText, templateParams };
}

export function formatSiteNudgeText(
  site: SiteComplianceItem,
  asOn: string,
  portalUrl: string,
  progressMissing = false,
): { readonly messageText: string; readonly templateParams: readonly string[]; readonly reason: string } {
  const reasons: string[] = [];
  if (!site.updated_today) reasons.push("Issues not updated");
  if (progressMissing) reasons.push("Daily progress not submitted");
  if (site.incomplete_count > 0) reasons.push(`${site.incomplete_count} incomplete`);
  if (site.stale_count > 0) reasons.push(`${site.stale_count} stale (>=3d)`);
  const reason = reasons.join("; ") || "Update required";
  const dateLbl = formatShortDate(asOn);

  const messageText = `Good morning, please share today's ${site.site_name} update before 9:30 AM.`;

  const templateParams = [
    sanitizeParam(`${site.site_name} update due (${dateLbl})`, 100),
    sanitizeParam(reason, 200),
    sanitizeParam(portalUrl, 200),
  ];
  return { messageText, templateParams, reason };
}

export function formatLeadershipNudgeText(
  flagged: readonly { readonly site: SiteComplianceItem; readonly reason: string }[],
  asOn: string,
  portalUrl: string,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const dateLbl = formatShortDate(asOn);
  const siteCsv = flagged.map((f) => f.site.site_name).join(", ");
  const messageText = `Good morning sir, ${siteCsv} haven't shared today's update yet.`;
  const templateParams = [
    sanitizeParam(`Sites pending update (${dateLbl})`, 100),
    sanitizeParam(siteCsv, 200),
    sanitizeParam(portalUrl, 200),
  ];
  return { messageText, templateParams };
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
  const dateLbl = formatShortDate(opts.asOn);
  const messageText = `Good morning sir, today's issue sheet is ready (${opts.readyRows.length} open, ${opts.heldRows.length} held) before the 10:00 AM send.`;
  const templateParams = [
    sanitizeParam(`Pre-send review (${dateLbl})`, 140),
    sanitizeParam(`Ready for 10:00 AM: ${opts.readyRows.length} | Held: ${opts.heldRows.length}`, 220),
    sanitizeParam(`Updated today: ${opts.compliance.updated_today_count}/${opts.compliance.total_sites} sites`, 220),
    sanitizeParam(opts.portalUrl, 220),
  ];
  return { messageText, templateParams };
}
