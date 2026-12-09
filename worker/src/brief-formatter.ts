// Pure short 1-sentence site-wise WhatsApp & Email message formatters for 09:00, 09:30, and 10:00 AM IST briefs.
import type { SiteComplianceItem, SiteComplianceSummary } from "./compliance";
import { formatShortDate } from "./pdf-card-draw";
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
  readonly closedRows?: readonly SiteIssueRow[];
  readonly asOn: string;
  readonly pdfUrl: string;
  readonly gmName: string;
  readonly attachments: readonly BriefAttachmentRef[];
  readonly isWeeklySummary?: boolean;
}): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const closed = opts.closedRows ?? [];
  const open = opts.rows.length;
  const highCount = opts.rows.filter((r) => r.criticality === "High").length;
  const headingTag = opts.isWeeklySummary ? "Weekly Site Issue Sheet" : "Site Issue Sheet";
  const dateLbl = formatShortDate(opts.asOn);
  let summarySentence = "No open site issues reported today.";
  if (open === 0 && closed.length > 0) {
    summarySentence = `No open issues today, and ${closed.length} ${closed.length === 1 ? "issue was" : "issues were"} closed in the last 48 hours.`;
  } else if (open > 0) {
    const highNote = highCount > 0 ? ` (${highCount} high priority)` : "";
    const closedNote = closed.length > 0 ? `, with ${closed.length} recently closed (48h)` : "";
    summarySentence = `${open} open ${open === 1 ? "issue" : "issues"}${highNote}${closedNote}.`;
  }

  const messageText = `Hi sir, please find the attached PDF for ${opts.scopeTitle}'s ${headingTag} (${dateLbl}). ${summarySentence}`;

  const templateParams = [
    sanitizeParam(`${opts.scopeTitle} — ${headingTag} (${dateLbl})`, 140),
    sanitizeParam(`Please find the attached PDF above for ${opts.scopeTitle}.`, 220),
    sanitizeParam(summarySentence, 220),
    sanitizeParam("Please reply here if you have any questions or would like to discuss.", 220),
  ];
  return { messageText, templateParams };
}

export function formatDailyProgressClientBrief(
  siteName: string,
  reportDate: string,
  pct: number,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const dateLbl = formatShortDate(reportDate);
  const messageText = `Hi sir, please find the attached PDF for ${siteName}'s Daily Progress (${dateLbl}) — ${pct}% achieved so far.`;
  const templateParams = [
    sanitizeParam(`${siteName} — Daily Progress (${dateLbl})`, 140),
    sanitizeParam(`Please find the attached PDF above for ${siteName} (${pct}% achieved).`, 220),
    sanitizeParam("All site activities and numbers are included in the attached PDF.", 220),
    sanitizeParam("Please reply here if you have any questions or need any details.", 220),
  ];
  return { messageText, templateParams };
}

export function formatSiteLeadershipReviewBrief(
  siteName: string,
  asOn: string,
  readyCount: number,
  heldCount: number,
  portalUrl: string,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const dateLbl = formatShortDate(asOn);
  const heldPart = heldCount > 0 ? `, ${heldCount} on hold` : "";
  const messageText = `Good morning sir, please find the attached ${siteName} Site Issue Sheet PDF (${dateLbl}) for your review — ${readyCount} open${heldPart}.`;
  const templateParams = [
    sanitizeParam(`${siteName} — Site Issue Sheet for Review (${dateLbl})`, 140),
    sanitizeParam(`Please find the attached PDF above (${readyCount} open${heldPart}).`, 220),
    sanitizeParam("Once approved, this PDF will be sent straight to the CEO and GM.", 220),
    sanitizeParam(`Review & approve here: ${portalUrl}`, 220),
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

  const messageText = `Good morning, gentle reminder to share today's ${site.site_name} update before 9:30 AM so we can prepare the sheet on time.`;

  const templateParams = [
    sanitizeParam(`Good morning — ${site.site_name} update due (${dateLbl})`, 100),
    sanitizeParam(`Pending: ${reason}. Please update before 9:30 AM.`, 200),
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
  const messageText = `Good morning sir, quick update — ${siteCsv} haven't shared today's site update yet. Reminders have been sent to their teams.`;
  const templateParams = [
    sanitizeParam(`Good morning sir — pending updates (${dateLbl})`, 100),
    sanitizeParam(`Still awaiting updates from: ${siteCsv}. Reminders have been sent.`, 200),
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
  const messageText = `Good morning sir, please find today's site issue PDFs attached for your review (${opts.readyRows.length} open, ${opts.heldRows.length} on hold).`;
  const templateParams = [
    sanitizeParam(`Site Issue PDFs Ready for Review (${dateLbl})`, 140),
    sanitizeParam(`Please find the attached PDFs (${opts.readyRows.length} open, ${opts.heldRows.length} on hold).`, 220),
    sanitizeParam(`${opts.compliance.updated_today_count} of ${opts.compliance.total_sites} sites updated today.`, 220),
    sanitizeParam(opts.portalUrl, 220),
  ];
  return { messageText, templateParams };
}
