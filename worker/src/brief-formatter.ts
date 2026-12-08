// Pure executive WhatsApp & Email message formatters for 09:00 AM, 09:30 AM, and 10:00 AM IST briefs.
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
  const highCount = opts.rows.filter((r) => r.criticality === "High").length;
  const headingTag = opts.isWeeklySummary ? "Weekly Site Issue Sheet" : "Site Issue Sheet";
  const dateLbl = formatShortDate(opts.asOn);

  const messageText = [
    `*${headingTag} — ${opts.scopeTitle} (${dateLbl})*`,
    "Attached is today's site issues update. Reply here if you have any query.",
  ].join("\n");

  const templateParams = [
    sanitizeParam(`${headingTag} (${opts.scopeTitle} · ${dateLbl})`, 140),
    sanitizeParam(`Open: ${opts.rows.length} | High: ${highCount} | Closed (48h): ${closed.length}`, 220),
    sanitizeParam("Attached is today's site issues update.", 220),
    sanitizeParam("Reply here if you have any query.", 220),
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

  const messageText = [
    `*Update Pending — ${site.site_name} (${dateLbl})*`,
    `Please submit site issues & daily progress before 09:30 AM: ${portalUrl}/`,
  ].join("\n");

  const templateParams = [
    sanitizeParam(`Update Pending — ${site.site_name} (${dateLbl})`, 100),
    sanitizeParam(reason, 200),
    sanitizeParam(`Submit before 09:30 AM: ${portalUrl}/`, 200),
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
  const messageText = [
    `*Pending Site Updates (${dateLbl})*`,
    `Not updated yet: ${siteCsv}. Portal: ${portalUrl}/`,
  ].join("\n");
  const templateParams = [
    sanitizeParam(`Pending Site Updates (${dateLbl})`, 100),
    sanitizeParam(`Not updated yet: ${siteCsv}`, 200),
    sanitizeParam(`Portal: ${portalUrl}/`, 200),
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
  const messageText = [
    `*Review Needed — Site Issue Sheet (${dateLbl})*`,
    `${opts.readyRows.length} ready for 10:00 AM (${opts.heldRows.length} held). Review attached PDF: ${opts.portalUrl}/`,
  ].join("\n");
  const templateParams = [
    sanitizeParam(`Review Needed — Site Issue Sheet (${dateLbl})`, 140),
    sanitizeParam(`Ready for 10:00 AM: ${opts.readyRows.length} | Held: ${opts.heldRows.length}`, 220),
    sanitizeParam(`Updated today: ${opts.compliance.updated_today_count}/${opts.compliance.total_sites} sites`, 220),
    sanitizeParam(`Review PDF or hold before 10:00 AM: ${opts.portalUrl}/`, 220),
  ];
  return { messageText, templateParams };
}
