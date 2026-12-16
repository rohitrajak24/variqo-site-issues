// Pure short 1-sentence site-wise WhatsApp & Email message formatters for 09:00, 09:30, and 10:00 AM IST briefs.
import type { SiteComplianceItem, SiteComplianceSummary } from "./compliance";
import { istToday } from "./dates";
import { formatShortDate } from "./pdf-card-draw";
import type { SiteIssueRow } from "./site-issues";
import { sanitizeParam } from "./whatsapp-dispatch";

export interface BriefAttachmentRef {
  readonly photoKey: string;
  readonly filename: string;
  readonly siteName: string;
  readonly signedUrl: string;
}

export function countTodayIssueChanges(rows: readonly SiteIssueRow[], asOn: string): number {
  let count = 0;
  for (const r of rows) {
    const ts = Date.parse(r.entered_utc);
    if (Number.isFinite(ts) && istToday(new Date(ts)) === asOn) {
      count += 1;
    }
  }
  return count;
}

export function formatAdminChangesSummary(changesToday: number, totalOpen: number): string {
  const chgWord = changesToday === 1 ? "change" : "changes";
  const issWord = totalOpen === 1 ? "issue" : "issues";
  return `${changesToday} ${chgWord} today · ${totalOpen} total ${issWord}`;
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
  const headingTag = opts.isWeeklySummary ? "Weekly Site Issue Sheet" : "Site Issue Sheet";
  const dateLbl = formatShortDate(opts.asOn);
  const summaryLine =
    open === 0 && closed.length > 0
      ? `All clear (${closed.length} closed recently).`
      : `Site issues update for ${opts.scopeTitle} (${open === 0 ? "all clear" : `${open} total`}).`;

  const messageText = `Site Issue Sheet for ${opts.scopeTitle} (${dateLbl}) attached.`;

  const templateParams = [
    sanitizeParam(`${opts.scopeTitle} — ${headingTag} (${dateLbl})`, 140),
    sanitizeParam(summaryLine, 220),
    sanitizeParam("PDF attached above.", 220),
    sanitizeParam("Reply or tap Call for Vinay Sir, Prasoon Sir, or Projects.", 220),
  ];
  return { messageText, templateParams };
}

export function formatDailyProgressClientBrief(
  siteName: string,
  reportDate: string,
  pct: number,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const dateLbl = formatShortDate(reportDate);
  const messageText = `${siteName} — Daily Progress (${dateLbl}) · ${pct}% achieved.`;
  const templateParams = [
    sanitizeParam(`${siteName} — Daily Progress (${dateLbl})`, 140),
    sanitizeParam(`${pct}% achieved. PDF attached above.`, 220),
    sanitizeParam("Full details in the PDF.", 220),
    sanitizeParam("Reply here anytime.", 220),
  ];
  return { messageText, templateParams };
}

export function formatSiteLeadershipReviewBrief(
  siteName: string,
  asOn: string,
  readyCount: number,
  heldCount: number,
  portalUrl: string,
  changesToday = 0,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const dateLbl = formatShortDate(asOn);
  const heldPart = heldCount > 0 ? `, ${heldCount} held` : "";
  const summary = formatAdminChangesSummary(changesToday, readyCount);
  const messageText = `${siteName} — Site Issue Sheet (${dateLbl}) · ${summary}${heldPart}.`;
  const templateParams = [
    sanitizeParam(`${siteName} — Site Issue Sheet (${dateLbl})`, 140),
    sanitizeParam(`${summary}${heldPart}.`, 220),
    sanitizeParam('Send "Hi" to Approve or Give Feedback.', 220),
    sanitizeParam(portalUrl, 220),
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
  if (progressMissing) reasons.push("Daily progress missing");
  if (site.incomplete_count > 0) reasons.push(`${site.incomplete_count} incomplete`);
  if (site.stale_count > 0) reasons.push(`${site.stale_count} stale (>=3d)`);
  const reason = reasons.join("; ") || "Update required";
  const dateLbl = formatShortDate(asOn);

  const messageText = `Morning — please share today's ${site.site_name} update before 9:30 AM.`;

  const templateParams = [
    sanitizeParam(`${site.site_name} — Daily Update (${dateLbl})`, 100),
    sanitizeParam(`${reason}. Please update before 9:30 AM.`, 200),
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
  const messageText = `Pending today's update: ${siteCsv}. Reminders sent.`;
  const templateParams = [
    sanitizeParam(`Pending updates (${dateLbl})`, 100),
    sanitizeParam(`Awaiting: ${siteCsv}. Reminders sent.`, 200),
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
  const messageText = `Site Issue Sheets (${dateLbl}) ready for review — ${opts.readyRows.length} open, ${opts.heldRows.length} held.`;
  const templateParams = [
    sanitizeParam(`Site Issue Sheets (${dateLbl})`, 140),
    sanitizeParam(`${opts.readyRows.length} open, ${opts.heldRows.length} held.`, 220),
    sanitizeParam(`${opts.compliance.updated_today_count} of ${opts.compliance.total_sites} sites updated today.`, 220),
    sanitizeParam(opts.portalUrl, 220),
  ];
  return { messageText, templateParams };
}
